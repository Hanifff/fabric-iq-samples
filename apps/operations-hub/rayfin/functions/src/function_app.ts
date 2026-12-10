import {
  AudienceType,
  UserDataFunctions,
  type RayfinContext,
} from '@microsoft/fabric-user-data-functions';

const udf = new UserDataFunctions();

// Configuration: fill in before you deploy (see README.md). The functions run as the
// owner of the app item, so that account needs access to every agent and the KQL
// database named here.

/** The workspace that holds the data agents (the GUID in its Fabric URL). */
const WORKSPACE_ID = 'YOUR-WORKSPACE-GUID';

/**
 * Published data agents the app may call. The browser sends only the key, so
 * it can never point the function at another item. Each id is in the agent's URL.
 */
const AGENTS: Record<string, { id: string; name: string }> = {
  planning: { id: 'YOUR-PLANNING-AGENT-GUID', name: 'da_contoso_dev_swc_planning_01' },
  maintenance: { id: 'YOUR-MAINTENANCE-AGENT-GUID', name: 'da_contoso_dev_swc_maintenance_01' },
  procurement: { id: 'YOUR-PROCUREMENT-AGENT-GUID', name: 'da_contoso_dev_swc_procurement_01' },
};

/**
 * Optional: a Foundry prompt agent that has the data agents above as tools and routes
 * each question (instructions and tools live in your Foundry project, not here).
 * Leave both empty to turn it off.
 */
const FOUNDRY_PROJECT = ''; // https://<account>.services.ai.azure.com/api/projects/<project>
const FOUNDRY_AGENT = '';

/**
 * The KQL database with the live equipment telemetry, for the Live page. Copy the
 * Query URI from the database's Database details card in Fabric
 * (https://<id>.<zone>.kusto.fabric.microsoft.com). The owner of the app item needs
 * read access to the database.
 */
const TELEMETRY_QUERY_URI = 'YOUR-EVENTHOUSE-QUERY-URI';
const TELEMETRY_DATABASE = 'kdb_contoso_dev_swc_telemetry_01';

const FABRIC_API = 'https://api.fabric.microsoft.com/v1';
const TIMEOUT_MS = 230_000;

const configured = (value: string) => value !== '' && !value.startsWith('YOUR-');

interface JsonRpcResponse {
  result?: {
    tools?: { name: string; inputSchema?: { properties?: Record<string, unknown> } }[];
    content?: { type: string; text?: string; resource?: { uri?: string; text?: string; _meta?: { title?: string } } }[];
    isError?: boolean;
  };
  error?: { code: number; message: string };
}

/**
 * One audit line per agent call in the function logs: which signed-in user asked
 * (`ctx.user.id`, the pseudonymous Rayfin subject, not an email) and how it went.
 * Never the question or the answer.
 */
function audit(fn: string, caller: string, detail: Record<string, string | number | boolean>): void {
  console.log(JSON.stringify({ audit: fn, caller, ...detail }));
}

/** Sends one JSON-RPC request to the data agent MCP endpoint (streamable HTTP, stateless). */
async function rpc(
  token: string,
  agentId: string,
  method: string,
  params: Record<string, unknown>,
  signal: AbortSignal,
): Promise<JsonRpcResponse> {
  const url = `${FABRIC_API}/mcp/workspaces/${WORKSPACE_ID}/dataagents/${agentId}/agent`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }),
    signal,
  });
  const body = await res.text();
  if (!res.ok) {
    throw new Error(`Data agent endpoint returned HTTP ${res.status}: ${body.slice(0, 400)}`);
  }
  if ((res.headers.get('content-type') ?? '').includes('text/event-stream')) {
    const events = body
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .filter(Boolean);
    return JSON.parse(events[events.length - 1] ?? '{}') as JsonRpcResponse;
  }
  return JSON.parse(body) as JsonRpcResponse;
}

/**
 * Asks one published Fabric data agent a question through its MCP endpoint and
 * returns the answer text plus any result tables (CSV) the agent attached.
 * Runs as the app identity (the owner of the Fabric app item) on behalf of the
 * signed-in caller, whose id comes back as `caller`.
 */
udf.func(
  'askDataAgent',
  async (
    ctx: RayfinContext<Record<string, any>, AudienceType.Fabric>,
    agent: string,
    question: string,
  ): Promise<{ agent: string; answer: string; tables: { title: string; csv: string }[]; elapsedMs: number; caller: string }> => {
    const caller = ctx.user.id;
    const target = AGENTS[agent];
    if (!target) {
      throw new Error(`Unknown data agent "${agent}". Use one of: ${Object.keys(AGENTS).join(', ')}.`);
    }
    if (!configured(WORKSPACE_ID) || !configured(target.id)) {
      throw new Error(
        `The ${agent} data agent is not configured. Set WORKSPACE_ID and its id in rayfin/functions/src/function_app.ts, then deploy again.`,
      );
    }
    const text = (question ?? '').trim();
    if (text.length < 3 || text.length > 1000) {
      throw new Error('The question must be between 3 and 1000 characters.');
    }

    const started = Date.now();
    const token = ctx.Tokens.Fabric;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    let ok = false;
    try {
      const listed = await rpc(token, target.id, 'tools/list', {}, controller.signal);
      const tool = listed.result?.tools?.[0];
      if (!tool) {
        throw new Error(listed.error?.message ?? 'The data agent exposes no tool. Is it published?');
      }
      const argName = Object.keys(tool.inputSchema?.properties ?? {})[0] ?? 'userQuestion';
      const called = await rpc(
        token,
        target.id,
        'tools/call',
        { name: tool.name, arguments: { [argName]: text } },
        controller.signal,
      );
      if (called.error) {
        throw new Error(`Data agent error ${called.error.code}: ${called.error.message}`);
      }
      const content = called.result?.content ?? [];
      const answer = content
        .filter((c) => c.type === 'text' && c.text)
        .map((c) => c.text as string)
        .join('\n\n');
      const tables = content
        .filter((c) => c.type === 'resource' && c.resource?.text)
        .map((c) => ({
          title: c.resource?._meta?.title ?? c.resource?.uri ?? 'Result',
          csv: c.resource?.text ?? '',
        }));
      if (called.result?.isError) {
        throw new Error(answer || 'The data agent reported an error.');
      }
      ok = true;
      return { agent: target.name, answer, tables, elapsedMs: Date.now() - started, caller };
    } catch (err) {
      if (controller.signal.aborted) {
        throw new Error(`The data agent did not answer within ${TIMEOUT_MS / 1000} seconds.`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
      audit('askDataAgent', caller, { agent, ok, elapsedMs: Date.now() - started });
    }
  },
  [],
);

interface FoundryResponse {
  status?: string;
  error?: { code?: string; message?: string } | null;
  incomplete_details?: { reason?: string } | null;
  output?: { type: string; name?: string; server_label?: string; content?: { type: string; text?: string }[] }[];
}

/**
 * Asks the Foundry agent, which picks the data agent(s) and phrases the answer.
 * Returns the tools it used so the app can show where the answer came from.
 * Runs as the app identity, which needs access to the Foundry project, on
 * behalf of the signed-in caller, whose id comes back as `caller`.
 */
udf.func(
  'askFoundryAgent',
  async (
    ctx: RayfinContext<Record<string, any>, AudienceType.AzureAI>,
    question: string,
  ): Promise<{ agent: string; answer: string; usedTools: string[]; elapsedMs: number; caller: string }> => {
    const caller = ctx.user.id;
    if (!configured(FOUNDRY_PROJECT) || !configured(FOUNDRY_AGENT)) {
      throw new Error(
        'The Foundry agent is not configured. Set FOUNDRY_PROJECT and FOUNDRY_AGENT in rayfin/functions/src/function_app.ts, then deploy again.',
      );
    }
    const text = (question ?? '').trim();
    if (text.length < 3 || text.length > 1000) {
      throw new Error('The question must be between 3 and 1000 characters.');
    }

    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    let ok = false;
    try {
      const res = await fetch(`${FOUNDRY_PROJECT}/openai/v1/responses`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${ctx.Tokens.AzureAI}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ input: text, agent_reference: { type: 'agent_reference', name: FOUNDRY_AGENT } }),
        signal: controller.signal,
      });
      const body = await res.text();
      if (!res.ok) {
        throw new Error(`The Foundry agent returned HTTP ${res.status}: ${body.slice(0, 400)}`);
      }
      const response = JSON.parse(body) as FoundryResponse;
      if (response.error) {
        throw new Error(`Foundry agent error: ${response.error.message ?? response.error.code}`);
      }
      const output = response.output ?? [];
      const answer = output
        .filter((o) => o.type === 'message')
        .flatMap((o) => o.content ?? [])
        .filter((c) => c.type === 'output_text' && c.text)
        .map((c) => c.text as string)
        .join('\n\n');
      if (response.status && response.status !== 'completed') {
        throw new Error(answer || `The Foundry agent stopped: ${response.incomplete_details?.reason ?? response.status}.`);
      }
      const usedTools = [
        ...new Set(
          output.flatMap((o) => {
            if (o.type === 'mcp_call') return [(o.name ?? o.server_label ?? '').replace(/^DataAgent_/, '')];
            if (o.type === 'web_search_call') return ['web search'];
            return [];
          }),
        ),
      ].filter(Boolean);
      ok = true;
      return { agent: FOUNDRY_AGENT, answer, usedTools, elapsedMs: Date.now() - started, caller };
    } catch (err) {
      if (controller.signal.aborted) {
        throw new Error(`The Foundry agent did not answer within ${TIMEOUT_MS / 1000} seconds.`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
      audit('askFoundryAgent', caller, { ok, elapsedMs: Date.now() - started });
    }
  },
  [],
);

/**
 * Eventhouse with the live equipment telemetry (notebook -> Eventstream -> KQL table),
 * configured at the top of this file. Both live functions below query it as the app
 * identity (the owner of the app item), which needs read access to the KQL database:
 * liveTelemetryKusto with a Kusto token, the Eventhouse's own audience (a Rayfin 2.0
 * custom audience), and liveTelemetry with the SQL-audience token, which the query
 * endpoint also accepts. The app calls the Kusto one first and falls back to the
 * other, so a token the host cannot issue does not stop the Live page.
 */
const TELEMETRY_TIMEOUT_MS = 30_000;
/** Allowed window sizes in minutes, with the chart bin size in seconds for each. */
const LIVE_WINDOWS: Record<number, number> = { 5: 10, 10: 15, 15: 20, 30: 45 };
/** Illustrative vibration alarm limit (mm/s), not an engineering limit; the same as LIMITS in src/live/telemetry.ts. */
const ALARM_VIBRATION = 5;

/**
 * Four result sets: window status, latest reading per tag, chart series and alarm
 * episodes. When nothing arrived in the last two minutes the window ends at the
 * last reading instead ("replay"), so the page still shows the latest run.
 * Only the two whitelisted numbers are interpolated; nothing from the caller.
 */
function liveQuery(minutes: number, binSeconds: number): string {
  return `
let windowSize = ${minutes}m;
let lastEvent = toscalar(EquipmentTelemetry | where event_time > ago(7d) | summarize max(event_time));
let isLive = isnotnull(lastEvent) and lastEvent > ago(2m);
let windowEnd = iff(isLive, now(), lastEvent);
let windowStart = windowEnd - windowSize;
let win = materialize(EquipmentTelemetry | where event_time between (windowStart .. windowEnd));
print mode = iff(isnull(lastEvent), "empty", iff(isLive, "live", "replay")), server_time = now(), last_event = lastEvent,
      window_start = windowStart, window_end = windowEnd,
      events_in_window = toscalar(win | count), events_last_minute = toscalar(win | where event_time > windowEnd - 1m | count);
win
| summarize arg_max(event_time, *), peak_vibration = maxif(vibration_mm_s, event_time > windowEnd - 1m),
            peak_temperature = maxif(temperature_c, event_time > windowEnd - 1m), readings = count() by tag_id
| project tag_id, tag_number, equipment_class_name, installation_id, installation_name, event_time, temperature_c,
          vibration_mm_s, pressure_bar, motor_current_a, anomaly_type, peak_vibration, peak_temperature, readings
| order by tag_number asc;
win
| summarize temperature = round(avg(temperature_c), 2), vibration = round(avg(vibration_mm_s), 3)
    by tag_number, t = bin(event_time, ${binSeconds}s)
| order by tag_number asc, t asc;
win
| where vibration_mm_s >= ${ALARM_VIBRATION}
| sort by tag_number asc, event_time asc
| extend episode = row_window_session(event_time, windowSize, 45s, tag_number != prev(tag_number))
| summarize started = min(event_time), ended = max(event_time), peak_vibration = max(vibration_mm_s),
            peak_temperature = max(temperature_c), readings = count() by tag_number, installation_name, episode
| project-away episode
| order by started desc`;
}

type Cell = string | number | boolean | null;

interface KustoV1Response {
  Tables?: { TableName: string; Columns: { ColumnName: string }[]; Rows: Cell[][] }[];
}

/** The query's own result sets, in order, using the table of contents that ends a v1 response. */
function resultTables(body: KustoV1Response): { columns: string[]; rows: Cell[][] }[] {
  const tables = body.Tables ?? [];
  const toc = tables[tables.length - 1];
  const kind = toc?.Columns.findIndex((c) => c.ColumnName === 'Kind') ?? -1;
  const ordinal = toc?.Columns.findIndex((c) => c.ColumnName === 'Ordinal') ?? -1;
  const picked =
    toc && kind >= 0 && ordinal >= 0
      ? toc.Rows.filter((row) => row[kind] === 'QueryResult').map((row) => tables[Number(row[ordinal])])
      : tables;
  return picked.filter(Boolean).map((t) => ({ columns: t.Columns.map((c) => c.ColumnName), rows: t.Rows }));
}

/**
 * Reads the live equipment telemetry from the Eventhouse for the last few minutes:
 * a fixed KQL query, so callers choose only the window size.
 */
async function readLive(
  token: string,
  minutes: number,
): Promise<{ windowMinutes: number; tables: { columns: string[]; rows: Cell[][] }[]; elapsedMs: number }> {
  if (!configured(TELEMETRY_QUERY_URI) || !configured(TELEMETRY_DATABASE)) {
    throw new Error(
      'The Eventhouse is not configured. Set TELEMETRY_QUERY_URI in rayfin/functions/src/function_app.ts, then deploy again.',
    );
  }
  const windowMinutes = LIVE_WINDOWS[minutes] ? minutes : 10;
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TELEMETRY_TIMEOUT_MS);
  try {
    const res = await fetch(`${TELEMETRY_QUERY_URI}/v1/rest/query`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json; charset=utf-8',
        Accept: 'application/json',
        'x-ms-app': 'contoso-operations-hub',
      },
      body: JSON.stringify({ db: TELEMETRY_DATABASE, csl: liveQuery(windowMinutes, LIVE_WINDOWS[windowMinutes]) }),
      signal: controller.signal,
    });
    const body = await res.text();
    if (res.status === 401 || res.status === 403) {
      throw new Error(`The app identity cannot read ${TELEMETRY_DATABASE} (HTTP ${res.status}). Give it read access to the KQL database or its workspace.`);
    }
    if (!res.ok) {
      throw new Error(`The Eventhouse returned HTTP ${res.status}: ${body.slice(0, 400)}`);
    }
    const tables = resultTables(JSON.parse(body) as KustoV1Response);
    if (tables.length < 4) {
      throw new Error(`The telemetry query returned ${tables.length} result sets instead of 4.`);
    }
    return { windowMinutes, tables, elapsedMs: Date.now() - started };
  } catch (err) {
    if (controller.signal.aborted) {
      throw new Error(`The Eventhouse did not answer within ${TELEMETRY_TIMEOUT_MS / 1000} seconds. Is the capacity running?`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** Live telemetry with a Kusto token, the Eventhouse's own audience. The app tries this one first. */
udf.func(
  'liveTelemetryKusto',
  async (
    ctx: RayfinContext<Record<string, any>, 'https://kusto.kusto.windows.net'>,
    minutes: number,
  ): Promise<{ windowMinutes: number; tables: { columns: string[]; rows: Cell[][] }[]; elapsedMs: number }> =>
    readLive(ctx.Tokens['https://kusto.kusto.windows.net'], minutes),
  [],
);

/** Live telemetry with the SQL-audience token: the app's fallback when liveTelemetryKusto fails. */
udf.func(
  'liveTelemetry',
  async (
    ctx: RayfinContext<Record<string, any>, AudienceType.Sql>,
    minutes: number,
  ): Promise<{ windowMinutes: number; tables: { columns: string[]; rows: Cell[][] }[]; elapsedMs: number }> =>
    readLive(ctx.Tokens.Sql, minutes),
  [],
);
