import { COLUMNS, LIMITS, type Cell, type LiveResponse } from './telemetry';

/** The twelve tags the telemetry notebook streams: operating pumps and compressors, first twelve by tag id. */
export const STREAMED_ASSETS = [
  ['TAG-000001', '26-PM-1001', 'Metering Pump', 'INS-014', 'Isgard B'],
  ['TAG-000027', '43-PF-1001', 'Fire Water Pump', 'INS-010', 'Magni A'],
  ['TAG-000030', '60-KB-1001', 'Reciprocating Compressor', 'INS-017', 'Tyrne Alpha'],
  ['TAG-000063', '55-PF-1001', 'Fire Water Pump', 'INS-015', 'Haldor Alpha'],
  ['TAG-000075', '55-GT-1001', 'Gas Turbine', 'INS-006', 'Eskil B'],
  ['TAG-000078', '64-PM-1001', 'Metering Pump', 'INS-002', 'Lindar B'],
  ['TAG-000089', '26-PS-1001', 'Submersible Pump', 'INS-014', 'Isgard B'],
  ['TAG-000157', '23-KA-1001', 'Centrifugal Compressor', 'INS-018', 'Ylva Alpha'],
  ['TAG-000161', '21-PA-1001', 'Centrifugal Pump', 'INS-007', 'Norrvik North'],
  ['TAG-000206', '26-PM-1002', 'Metering Pump', 'INS-002', 'Lindar B'],
  ['TAG-000220', '91-PF-1001', 'Fire Water Pump', 'INS-012', 'Brynja Central'],
  ['TAG-000229', '91-PM-1001', 'Metering Pump', 'INS-018', 'Ylva Alpha'],
].map(([tag_id, tag_number, equipment_class_name, installation_id, installation_name]) => ({
  tag_id, tag_number, equipment_class_name, installation_id, installation_name,
}));

/** Same window sizes and chart bins as the liveTelemetry function. */
const BIN_SECONDS: Record<number, number> = { 5: 10, 10: 15, 15: 20, 30: 45 };
const INTERVAL_MS = 500;
const INGESTION_DELAY_MS = 2000;

const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;

/** Uniform [0, 1) from an integer, so a reading is the same every time it is generated. */
function unit(n: number): number {
  let x = Math.imul((n % 4294967296) ^ 0x9e3779b9, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}
function gauss(sequence: number, salt: number): number {
  const u = Math.max(unit(sequence * 8 + salt * 2), 1e-9);
  const v = unit(sequence * 8 + salt * 2 + 1);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/**
 * One reading, with the notebook generator's formulas (round robin), and a fault on the
 * first tag for the local preview: bearing wear from sequence `faultFrom` on, building up
 * over 30 seconds, then staying.
 */
export function reading(sequence: number, faultFrom: number) {
  const index = sequence % STREAMED_ASSETS.length;
  const load = Math.sin(sequence / 25 + index * 0.7);
  const fault = index === 0 && sequence >= faultFrom;
  const severity = fault ? Math.min(1, (sequence - faultFrom) / 60) : 0;
  return {
    ...STREAMED_ASSETS[index],
    temperature_c: round(55 + index * 1.3 + 3 * load + 25 * severity + 0.6 * gauss(sequence, 0), 2),
    vibration_mm_s: round(Math.max(0.1, 1.2 + index * 0.07 + 0.2 * load + 7 * severity + 0.08 * gauss(sequence, 1)), 3),
    pressure_bar: round(Math.max(0.1, 18 + index * 1.5 + 1.2 * load + 0.15 * gauss(sequence, 2)), 2),
    motor_current_a: round(Math.max(0.1, 30 + index * 2.2 + 4 * load + 8 * severity + 0.3 * gauss(sequence, 3)), 2),
    anomaly_type: fault ? 'BearingWear' : 'None',
  };
}

const iso = (ms: number) => new Date(ms).toISOString();
const table = (columns: readonly string[], rows: Cell[][]) => ({ columns: [...columns], rows });
type Reading = ReturnType<typeof reading> & { time: number };

/**
 * The liveTelemetry function's four result sets, computed in the browser from
 * simulated readings (two per second), with the pump's fault starting at `faultSince`.
 * For the local preview only.
 */
export function simulateLive(now: Date, minutes: number, faultSince: Date): LiveResponse {
  const windowMinutes = BIN_SECONDS[minutes] ? minutes : 10;
  const binMs = BIN_SECONDS[windowMinutes] * 1000;
  const windowEnd = now.getTime();
  const windowStart = windowEnd - windowMinutes * 60_000;
  const lastMinute = windowEnd - 60_000;
  const faultFrom = Math.ceil(faultSince.getTime() / INTERVAL_MS);
  const events: Reading[] = [];
  for (let sequence = Math.ceil(windowStart / INTERVAL_MS); sequence * INTERVAL_MS <= windowEnd - INGESTION_DELAY_MS; sequence++) {
    events.push({ time: sequence * INTERVAL_MS, ...reading(sequence, faultFrom) });
  }

  const latest = new Map<string, Reading & { peakV?: number; peakT?: number; count: number }>();
  const bins = new Map<string, { tag: string; t: number; temperature: number; vibration: number; n: number }>();
  const alarms = new Map<string, Reading[]>();
  for (const e of events) {
    const previous = latest.get(e.tag_id);
    const recent = e.time > lastMinute;
    latest.set(e.tag_id, {
      ...e,
      peakV: recent ? Math.max(previous?.peakV ?? -Infinity, e.vibration_mm_s) : previous?.peakV,
      peakT: recent ? Math.max(previous?.peakT ?? -Infinity, e.temperature_c) : previous?.peakT,
      count: (previous?.count ?? 0) + 1,
    });
    const t = Math.floor(e.time / binMs) * binMs;
    const key = `${e.tag_number}|${t}`;
    const bin = bins.get(key) ?? { tag: e.tag_number, t, temperature: 0, vibration: 0, n: 0 };
    bin.temperature += e.temperature_c;
    bin.vibration += e.vibration_mm_s;
    bin.n += 1;
    bins.set(key, bin);
    if (e.vibration_mm_s >= LIMITS.alarmVibration) {
      const list = alarms.get(e.tag_number) ?? [];
      list.push(e);
      alarms.set(e.tag_number, list);
    }
  }

  // Episodes as in the KQL query: a new one after a 45-second gap or once the window length has passed.
  const episodes: Cell[][] = [];
  for (const [tag, readings] of alarms) {
    let group: typeof readings = [];
    const flush = () => {
      if (!group.length) return;
      episodes.push([
        tag, group[0].installation_name, iso(group[0].time), iso(group[group.length - 1].time),
        Math.max(...group.map((r) => r.vibration_mm_s)), Math.max(...group.map((r) => r.temperature_c)), group.length,
      ]);
      group = [];
    };
    for (const r of readings) {
      const last = group[group.length - 1];
      if (last && (r.time - last.time > 45_000 || r.time - group[0].time > windowMinutes * 60_000)) flush();
      group.push(r);
    }
    flush();
  }
  episodes.sort((a, b) => String(b[2]).localeCompare(String(a[2])));

  const lastEvent = events.length ? events[events.length - 1].time : undefined;
  return {
    windowMinutes,
    elapsedMs: 0,
    tables: [
      table(COLUMNS.status, [[
        lastEvent === undefined ? 'empty' : 'live', iso(windowEnd), lastEvent === undefined ? null : iso(lastEvent),
        iso(windowStart), iso(windowEnd), events.length, events.filter((e) => e.time > lastMinute).length,
      ]]),
      table(
        COLUMNS.latest,
        [...latest.values()]
          .sort((a, b) => a.tag_number.localeCompare(b.tag_number))
          .map((e) => [
            e.tag_id, e.tag_number, e.equipment_class_name, e.installation_id, e.installation_name, iso(e.time), e.temperature_c,
            e.vibration_mm_s, e.pressure_bar, e.motor_current_a, e.anomaly_type, e.peakV ?? null, e.peakT ?? null, e.count,
          ])
      ),
      table(
        COLUMNS.series,
        [...bins.values()]
          .sort((a, b) => a.tag.localeCompare(b.tag) || a.t - b.t)
          .map((b) => [b.tag, iso(b.t), round(b.temperature / b.n, 2), round(b.vibration / b.n, 3)])
      ),
      table(COLUMNS.episodes, episodes),
    ],
  };
}
