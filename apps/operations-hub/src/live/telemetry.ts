import { SITES } from '@/ops/types';

/** One cell of a KQL result, as the liveTelemetry function returns it. */
export type Cell = string | number | boolean | null;
export interface LiveTable {
  columns: string[];
  rows: Cell[][];
}
/** What the liveTelemetry functions (or the preview simulator) return. */
export interface LiveResponse {
  windowMinutes: number;
  tables: LiveTable[];
  elapsedMs: number;
  /** Which token the app function used for the Eventhouse; set by the app, not the function. */
  token?: 'Kusto' | 'SQL';
}

export type LiveMode = 'live' | 'replay' | 'empty';
export type TagState = 'Alarm' | 'Watch' | 'OK' | 'Stale';

/** Illustrative limits for the synthetic signals, not engineering limits. */
export const LIMITS = { alarmVibration: 5, watchVibration: 3, staleSeconds: 120 } as const;
export const WINDOWS = [5, 10, 15, 30] as const;

export interface LiveStatus {
  mode: LiveMode;
  serverTime: Date;
  lastEvent?: Date;
  windowStart?: Date;
  windowEnd?: Date;
  eventsInWindow: number;
  eventsLastMinute: number;
  windowMinutes: number;
  elapsedMs: number;
  token?: LiveResponse['token'];
}

export interface LiveTag {
  tagId: string;
  tag: string;
  equipmentClass: string;
  installationId: string;
  installation: string;
  /** The app's site code for the installation, when the app knows the site (3D view). */
  siteCode?: string;
  time: Date;
  temperature: number;
  vibration: number;
  pressure: number;
  current: number;
  /** The generator's label for the synthetic fault ('None' or 'BearingWear'). */
  anomaly: string;
  peakVibration?: number;
  peakTemperature?: number;
  readings: number;
  state: TagState;
}

export interface SeriesPoint {
  t: number;
  temperature: number;
  vibration: number;
}

export interface Episode {
  tag: string;
  installation: string;
  started: Date;
  ended: Date;
  peakVibration: number;
  peakTemperature: number;
  readings: number;
  ongoing: boolean;
}

export interface LiveSnapshot {
  status: LiveStatus;
  tags: LiveTag[];
  series: Record<string, SeriesPoint[]>;
  episodes: Episode[];
}

/** Column names of the four result sets, in the order the KQL query returns them. */
export const COLUMNS = {
  status: ['mode', 'server_time', 'last_event', 'window_start', 'window_end', 'events_in_window', 'events_last_minute'],
  latest: [
    'tag_id', 'tag_number', 'equipment_class_name', 'installation_id', 'installation_name', 'event_time', 'temperature_c',
    'vibration_mm_s', 'pressure_bar', 'motor_current_a', 'anomaly_type', 'peak_vibration', 'peak_temperature', 'readings',
  ],
  series: ['tag_number', 't', 'temperature', 'vibration'],
  episodes: ['tag_number', 'installation_name', 'started', 'ended', 'peak_vibration', 'peak_temperature', 'readings'],
} as const;

type Row = Record<string, Cell>;

function records(table: LiveTable | undefined, expected: readonly string[], name: string): Row[] {
  if (!table) throw new Error(`The telemetry response has no ${name} result.`);
  const missing = expected.filter((column) => !table.columns.includes(column));
  if (missing.length) throw new Error(`The ${name} result is missing ${missing.join(', ')}.`);
  return table.rows.map((row) => Object.fromEntries(table.columns.map((column, i) => [column, row[i] ?? null])));
}

const str = (value: Cell) => (value == null ? '' : String(value));
const numOrNaN = (value: Cell) => (typeof value === 'number' ? value : value == null || value === '' ? NaN : Number(value));
const optNum = (value: Cell) => {
  const n = numOrNaN(value);
  return Number.isFinite(n) ? n : undefined;
};
const optDate = (value: Cell) => {
  if (value == null || value === '') return undefined;
  const d = new Date(String(value));
  return Number.isNaN(d.getTime()) ? undefined : d;
};

/**
 * Alarm while the latest reading is at or above the limit; watch when it is elevated
 * or was in alarm during the last minute; stale when the tag stopped reporting.
 */
export function classify(vibration: number, peakVibration: number | undefined, time: Date, reference: Date): TagState {
  if (reference.getTime() - time.getTime() > LIMITS.staleSeconds * 1000) return 'Stale';
  const latest = Number.isFinite(vibration) ? vibration : 0;
  if (latest >= LIMITS.alarmVibration) return 'Alarm';
  if (latest >= LIMITS.watchVibration || (peakVibration ?? 0) >= LIMITS.alarmVibration) return 'Watch';
  return 'OK';
}

const siteByName = new Map(SITES.map((site) => [site.name, site.code]));

/** Turns the four KQL result sets into typed data for the screens. */
export function parseLive(response: LiveResponse): LiveSnapshot {
  const [statusTable, latestTable, seriesTable, episodeTable] = response.tables;
  const [row] = records(statusTable, COLUMNS.status, 'status');
  if (!row) throw new Error('The telemetry status result is empty.');
  const mode = (['live', 'replay', 'empty'] as const).find((m) => m === row.mode) ?? 'empty';
  const status: LiveStatus = {
    mode,
    serverTime: optDate(row.server_time) ?? new Date(),
    lastEvent: optDate(row.last_event),
    windowStart: optDate(row.window_start),
    windowEnd: optDate(row.window_end),
    eventsInWindow: optNum(row.events_in_window) ?? 0,
    // In replay the query counts the last minute of the old run; nothing arrived in the real last minute.
    eventsLastMinute: mode === 'live' ? optNum(row.events_last_minute) ?? 0 : 0,
    windowMinutes: response.windowMinutes,
    elapsedMs: response.elapsedMs,
    token: response.token,
  };
  // Judged against the server's clock, not the window end: in replay every tile goes stale
  // instead of keeping the state the last run ended in, which may be yesterday's alarm.
  const reference = status.serverTime;

  const tags = records(latestTable, COLUMNS.latest, 'latest reading')
    .map((r): LiveTag => {
      const time = optDate(r.event_time) ?? reference;
      const vibration = numOrNaN(r.vibration_mm_s);
      const peakVibration = optNum(r.peak_vibration);
      const installation = str(r.installation_name);
      return {
        tagId: str(r.tag_id),
        tag: str(r.tag_number),
        equipmentClass: str(r.equipment_class_name),
        installationId: str(r.installation_id),
        installation,
        siteCode: siteByName.get(installation),
        time,
        temperature: numOrNaN(r.temperature_c),
        vibration,
        pressure: numOrNaN(r.pressure_bar),
        current: numOrNaN(r.motor_current_a),
        anomaly: str(r.anomaly_type) || 'None',
        peakVibration,
        peakTemperature: optNum(r.peak_temperature),
        readings: optNum(r.readings) ?? 0,
        state: classify(vibration, peakVibration, time, reference),
      };
    })
    .sort((a, b) => a.tag.localeCompare(b.tag));

  const series: Record<string, SeriesPoint[]> = {};
  for (const r of records(seriesTable, COLUMNS.series, 'series')) {
    const t = optDate(r.t)?.getTime();
    if (t === undefined) continue;
    (series[str(r.tag_number)] ??= []).push({ t, temperature: numOrNaN(r.temperature), vibration: numOrNaN(r.vibration) });
  }
  for (const points of Object.values(series)) points.sort((a, b) => a.t - b.t);

  // An episode is ongoing while the tag's latest reading belongs to it.
  const latestTime = new Map(tags.map((t) => [t.tag, t.time.getTime()]));
  const episodes = records(episodeTable, COLUMNS.episodes, 'episode')
    .map((r): Episode | undefined => {
      const started = optDate(r.started);
      const ended = optDate(r.ended);
      if (!started || !ended) return undefined;
      const tag = str(r.tag_number);
      return {
        tag,
        installation: str(r.installation_name),
        started,
        ended,
        peakVibration: numOrNaN(r.peak_vibration),
        peakTemperature: numOrNaN(r.peak_temperature),
        readings: optNum(r.readings) ?? 0,
        ongoing: mode === 'live' && ended.getTime() >= (latestTime.get(tag) ?? Infinity),
      };
    })
    .filter((e): e is Episode => !!e)
    .sort((a, b) => b.started.getTime() - a.started.getTime());

  return { status, tags, series, episodes };
}

const STATE_ORDER: Record<TagState, number> = { Alarm: 0, Watch: 1, OK: 2, Stale: 3 };

/** The tag to show first: the worst state, then the highest vibration. */
export function worstTag(tags: LiveTag[]): LiveTag | undefined {
  return [...tags].sort(
    (a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || (b.peakVibration ?? b.vibration) - (a.peakVibration ?? a.vibration)
  )[0];
}

/** When a stale tag last reported, for questions about past readings: '2026-11-21 22:51 UTC'. */
const lastReported = (tag: LiveTag) => `${tag.time.toISOString().slice(0, 16).replace('T', ' ')} UTC`;

/** A question for the maintenance data agent, which has both the telemetry and the work orders. */
export function agentQuestion(tag: LiveTag): string {
  const level = (tag.peakVibration ?? tag.vibration).toFixed(1);
  if (tag.state === 'Stale') {
    return `Tag ${tag.tag} (${tag.equipmentClass}) at ${tag.installation} showed vibration up to ${level} mm/s in its last readings, at ${lastReported(tag)}. What were those readings, and which work orders does it have?`;
  }
  return `Tag ${tag.tag} (${tag.equipmentClass}) at ${tag.installation} shows vibration up to ${level} mm/s right now. What are its latest readings, and which work orders does it have?`;
}

/**
 * The question for the Foundry agent, which needs two data agents to answer it: is anyone
 * working on the equipment (maintenance), and do its spares arrive on time (procurement)?
 */
export function foundryQuestion(tag: LiveTag): string {
  const issue = tag.anomaly === 'BearingWear' ? 'bearing wear' : `vibration up to ${(tag.peakVibration ?? tag.vibration).toFixed(1)} mm/s`;
  const seen = tag.state === 'Stale' ? `showed ${issue} in its last readings` : `shows ${issue}`;
  return `${tag.equipmentClass} ${tag.tag} at ${tag.installation} ${seen}. Does it have an open work order, and have the critical spares for ${tag.equipmentClass.toLowerCase()}s been delivered on time?`;
}

/** Severity for a finding, from the window's peak, so it doesn't depend on the second the button is clicked. */
export function findingSeverity(tag: LiveTag): 'Action' | 'Watch' {
  return (tag.peakVibration ?? tag.vibration) >= LIMITS.alarmVibration ? 'Action' : 'Watch';
}

/** Title for a finding raised from a live reading, within the finding's 120 characters. */
export function findingTitle(tag: LiveTag): string {
  const level = (tag.peakVibration ?? tag.vibration).toFixed(1);
  return `${findingSeverity(tag) === 'Action' ? 'High' : 'Raised'} vibration ${level} mm/s on ${tag.tag} (${tag.equipmentClass})`.slice(0, 120);
}

export const clock = (value?: Date) =>
  value ? value.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '–';

/** '4 s ago', '3 min ago' relative to a reference time. */
export function since(value: Date | undefined, reference: Date): string {
  if (!value) return '–';
  const seconds = Math.max(0, Math.round((reference.getTime() - value.getTime()) / 1000));
  if (seconds < 90) return `${seconds} s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 90) return `${minutes} min ago`;
  return value.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
