import {
  createFabricIqMcpConnectorClient,
  FabricIqMcpAdapterError,
  FabricIqMcpHttpError,
  type FabricIqMcpChatMessage,
  type FabricIqMcpConnectorClient,
  type FabricIqMcpToolResult,
} from '@microsoft/rayfin-connector-fabric-iq-mcp';

import { getRayfinClient } from '@/services/rayfin/RayfinClientService';

/**
 * Semantic models Fabric IQ answers from: the same items the planning, maintenance and
 * procurement connectors read in rayfin/rayfin.yml. Fill in before you deploy (see
 * README.md); each id is in the model's Fabric URL.
 */
export const IQ_MODELS = {
  planning: { id: 'YOUR-PLANNING-MODEL-GUID', label: 'Planning' },
  maintenance: { id: 'YOUR-MAINTENANCE-MODEL-GUID', label: 'Maintenance' },
  procurement: { id: 'YOUR-PROCUREMENT-MODEL-GUID', label: 'Procurement' },
};

export type IqModel = keyof typeof IQ_MODELS;

export interface IqAnswer {
  text: string;
  tables: { title: string; csv: string }[];
  /** The result as JSON (shortened) when it holds neither text nor tables. */
  raw?: string;
}

/** The connector client refuses more than 40,000 characters of context, so stay well below. */
const MAX_CONTEXT_CHARS = 30_000;

type Item = Record<string, unknown>;
const isItem = (value: unknown): value is Item => typeof value === 'object' && value !== null;

/** Answer text and any CSV resources from an AskPowerBI tool result. */
export function readIqResult(result: FabricIqMcpToolResult): IqAnswer {
  const items = result.content.filter(isItem);
  const text = items
    .filter((c) => c.type === 'text' && typeof c.text === 'string')
    .map((c) => c.text as string)
    .join('\n\n')
    .trim();
  const tables = items.flatMap((c) => {
    const resource = c.type === 'resource' && isItem(c.resource) ? c.resource : undefined;
    if (!resource || typeof resource.text !== 'string') return [];
    const title = isItem(resource._meta) && typeof resource._meta.title === 'string' ? resource._meta.title : undefined;
    return [{ title: title ?? (typeof resource.uri === 'string' ? resource.uri : 'Result'), csv: resource.text }];
  });
  const raw = text || tables.length ? undefined : JSON.stringify(result.structuredContent ?? result.content).slice(0, 4000);
  return { text, tables, raw };
}

/** The last two turns of a conversation, or none when even those are too long to send as context. */
export function recentHistory(messages: readonly FabricIqMcpChatMessage[]): FabricIqMcpChatMessage[] {
  const recent = messages.slice(-4);
  return JSON.stringify(recent).length <= MAX_CONTEXT_CHARS ? [...recent] : [];
}

/** A message for the chat that says what to check; the connector errors carry only an HTTP status. */
export function describeIqError(err: unknown): string {
  if (err instanceof FabricIqMcpAdapterError) {
    return `The Fabric IQ connector is not available to this app (${err.message}). It is a preview connector and the Fabric backend for the workspace must support it.`;
  }
  if (err instanceof FabricIqMcpHttpError) {
    return err.status === 401 || err.status === 403
      ? `Fabric IQ refused the request (HTTP ${err.status}). It runs as you, so you need read access to the semantic model.`
      : `Fabric IQ returned HTTP ${err.status}.`;
  }
  return err instanceof Error ? err.message : String(err);
}

let assistant: FabricIqMcpConnectorClient | null = null;
const histories = new Map<IqModel, readonly FabricIqMcpChatMessage[]>();

/**
 * Asks Fabric IQ about one semantic model as the signed-in user (delegated), through
 * the app's `fabriciq` connector. Follow-up questions to the same model carry the
 * last two turns as context.
 */
export async function askFabricIq(model: IqModel, question: string): Promise<IqAnswer & { elapsedMs: number }> {
  const { id, label } = IQ_MODELS[model];
  if (id.startsWith('YOUR-')) {
    throw new Error(`Fabric IQ is not configured for the ${label.toLowerCase()} model. Set its id in src/lib/fabricIq.ts, then deploy again.`);
  }
  const started = Date.now();
  try {
    assistant ??= createFabricIqMcpConnectorClient(getRayfinClient().connectors.fabriciq);
    const response = await assistant.ask(id, [
      ...recentHistory(histories.get(model) ?? []),
      { role: 'user', content: question },
    ]);
    const answer = readIqResult(response.result);
    if (response.result.isError) {
      throw new Error(answer.text || 'Fabric IQ reported an error.');
    }
    histories.set(model, response.messages);
    return { ...answer, elapsedMs: Date.now() - started };
  } catch (err) {
    // After a failure (an expired sign-in, for example) the connector client must not be reused: the next question connects again.
    const failed = assistant;
    assistant = null;
    void failed?.close().catch(() => {});
    throw new Error(describeIqError(err));
  }
}

/** Starts new conversations with every model. */
export function resetFabricIq(): void {
  histories.clear();
}
