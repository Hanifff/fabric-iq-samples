import { describe, expect, it, vi } from 'vitest';

import { reading, simulateLive, STREAMED_ASSETS } from '../live/simulate';
import { agentQuestion, classify, COLUMNS, findingSeverity, findingTitle, foundryQuestion, parseLive, worstTag, type LiveResponse } from '../live/telemetry';
import { withFallback } from '../live/useLive';

const at = (iso: string) => new Date(iso);

/** A response in the shape the Eventhouse returned for the deployed query (values from a real run). */
function response(mode = 'live'): LiveResponse {
  return {
    windowMinutes: 10,
    elapsedMs: 85,
    tables: [
      { columns: [...COLUMNS.status], rows: [[mode, '2026-11-21T22:51:59.2Z', '2026-11-21T22:51:58.2Z', '2026-11-21T22:41:59.2Z', '2026-11-21T22:51:59.2Z', 71, 71]] },
      {
        columns: [...COLUMNS.latest],
        rows: [
          ['TAG-000161', '21-PA-1001', 'Centrifugal Pump', 'INS-007', 'Norrvik North', '2026-11-21T22:51:57.2Z', 67.68, 1.993, 31.3, 50.75, 'None', 2.016, 69.91, 6],
          ['TAG-000001', '26-PM-1001', 'Metering Pump', 'INS-014', 'Isgard B', '2026-11-21T22:51:53.2Z', 81.2, 7.9, 18.95, 40.1, 'BearingWear', 7.9, 82.0, 6],
          ['TAG-000229', '91-PM-1001', 'Metering Pump', 'INS-018', 'Ylva Alpha', '2026-11-21T22:47:00.0Z', 66.1, 1.9, 34.2, 54.1, 'None', null, null, 3],
        ],
      },
      {
        columns: [...COLUMNS.series],
        rows: [
          ['26-PM-1001', '2026-11-21T22:51:45Z', 70.2, 4.1],
          ['21-PA-1001', '2026-11-21T22:51:30Z', 66.42, 1.732],
          ['26-PM-1001', '2026-11-21T22:51:30Z', 58.1, 1.4],
        ],
      },
      {
        columns: [...COLUMNS.episodes],
        rows: [
          ['26-PM-1001', 'Isgard B', '2026-11-21T22:45:00Z', '2026-11-21T22:45:48Z', 8.1, 81.9, 5],
          ['26-PM-1001', 'Isgard B', '2026-11-21T22:51:21Z', '2026-11-21T22:51:53.2Z', 8.0, 82.0, 4],
        ],
      },
    ],
  };
}

describe('live telemetry', () => {
  it('classifies by the latest reading, keeps a recent alarm on watch and flags silent tags', () => {
    const now = at('2026-11-21T12:00:00Z');
    expect(classify(5, 5, now, now)).toBe('Alarm');
    expect(classify(4.99, 4.99, now, now)).toBe('Watch');
    expect(classify(1.5, 7.9, now, now)).toBe('Watch');
    expect(classify(2.99, 2.99, now, now)).toBe('OK');
    expect(classify(1.2, undefined, now, now)).toBe('OK');
    expect(classify(8, 8, at('2026-11-21T11:57:59Z'), now)).toBe('Stale');
  });

  it('parses the four result sets and links installations to the app sites', () => {
    const live = parseLive(response());
    expect(live.status).toMatchObject({ mode: 'live', eventsInWindow: 71, eventsLastMinute: 71, windowMinutes: 10, elapsedMs: 85 });
    expect(live.tags.map((t) => t.tag)).toEqual(['21-PA-1001', '26-PM-1001', '91-PM-1001']);
    const pump = live.tags.find((t) => t.tag === '26-PM-1001')!;
    expect(pump).toMatchObject({ siteCode: 'ISG97', state: 'Alarm', anomaly: 'BearingWear', peakVibration: 7.9 });
    expect(live.tags.find((t) => t.tag === '91-PM-1001')).toMatchObject({ state: 'Stale', peakVibration: undefined });
    expect(worstTag(live.tags)?.tag).toBe('26-PM-1001');
    expect(live.series['26-PM-1001'].map((p) => p.vibration)).toEqual([1.4, 4.1]);
    expect(live.episodes.map((e) => e.ongoing)).toEqual([true, false]);
  });

  it('never calls a replayed episode ongoing and rejects a result without its columns', () => {
    expect(parseLive(response('replay')).episodes.every((e) => !e.ongoing)).toBe(true);
    const broken = response();
    broken.tables[1] = { columns: ['tag_number'], rows: [] };
    expect(() => parseLive(broken)).toThrow(/missing tag_id/);
  });

  it('shows a stream that stopped yesterday as stale, not in the alarm it ended in', () => {
    const replay = response('replay');
    replay.tables[0].rows[0][1] = '2026-11-22T12:00:00Z'; // server time, the next day
    const live = parseLive(replay);
    expect(live.tags.map((t) => t.state)).toEqual(['Stale', 'Stale', 'Stale']);
    expect(live.status.eventsLastMinute).toBe(0);
    const pump = worstTag(live.tags)!;
    expect(pump.tag).toBe('26-PM-1001');
    expect(foundryQuestion(pump)).toBe(
      'Metering Pump 26-PM-1001 at Isgard B showed bearing wear in its last readings. Does it have an open work order, and have the critical spares for metering pumps been delivered on time?'
    );
    expect(agentQuestion(pump)).toContain('showed vibration up to 7.9 mm/s in its last readings, at 2026-11-21 22:51 UTC.');
    expect(agentQuestion(pump)).not.toContain('right now');
  });

  it('writes agent questions and finding titles that name the tag and fit the finding field', () => {
    const pump = parseLive(response()).tags.find((t) => t.tag === '26-PM-1001')!;
    expect(agentQuestion(pump)).toContain('26-PM-1001');
    expect(agentQuestion(pump)).toContain('Isgard B');
    expect(foundryQuestion(pump)).toBe(
      'Metering Pump 26-PM-1001 at Isgard B shows bearing wear. Does it have an open work order, and have the critical spares for metering pumps been delivered on time?'
    );
    expect(foundryQuestion({ ...pump, anomaly: 'None' })).toContain('shows vibration up to 7.9 mm/s');
    expect(findingTitle(pump)).toBe('High vibration 7.9 mm/s on 26-PM-1001 (Metering Pump)');
    expect(findingTitle({ ...pump, equipmentClass: 'x'.repeat(200) }).length).toBe(120);
    // Back to amber between bearing-wear episodes: the window's peak still sets the finding.
    const amber = { ...pump, state: 'Watch' as const, vibration: 2.1 };
    expect(findingTitle(amber)).toBe('High vibration 7.9 mm/s on 26-PM-1001 (Metering Pump)');
    expect(findingSeverity(amber)).toBe('Action');
    expect(findingSeverity({ ...amber, peakVibration: 4.2 })).toBe('Watch');
  });
});

describe('live source fallback', () => {
  it('switches to the fallback after the first failure and stays there', async () => {
    const primary = vi.fn(async (): Promise<LiveResponse> => {
      throw new Error('The host did not supply a token for https://kusto.kusto.windows.net.');
    });
    const fallback = vi.fn(async (): Promise<LiveResponse> => ({ ...response(), token: 'SQL' }));
    const onFallback = vi.fn();
    const source = withFallback(primary, fallback, onFallback);

    expect((await source(10)).token).toBe('SQL');
    expect((await source(10)).token).toBe('SQL');
    expect(primary).toHaveBeenCalledTimes(1);
    expect(fallback).toHaveBeenCalledTimes(2);
    expect(onFallback).toHaveBeenCalledTimes(1);
  });

  it('never calls the fallback while the primary works, and the page learns which token answered', async () => {
    const fallback = vi.fn();
    const source = withFallback(async () => ({ ...response(), token: 'Kusto' }), fallback);

    expect(parseLive(await source(10)).status.token).toBe('Kusto');
    expect(fallback).not.toHaveBeenCalled();
  });
});

describe('preview simulator', () => {
  // Sequence numbers count half seconds; the first tag reads on multiples of 12. The fault starts at `onset`.
  const onset = 180 * 20_000_000;
  const timeAt = (sequence: number) => new Date(sequence * 500 + 2500);
  const faultSince = timeAt(onset - 5); // makes the simulator's first fault reading `onset`

  it("follows the notebook generator's formulas: round robin, and bearing wear on the first tag that starts and stays", () => {
    expect(reading(onset - 12, onset)).toMatchObject({ tag_number: '26-PM-1001', anomaly_type: 'None' });
    expect(reading(onset - 12, onset).vibration_mm_s).toBeLessThan(3);
    expect(reading(onset + 36, onset)).toMatchObject({ tag_number: '26-PM-1001', anomaly_type: 'BearingWear' });
    expect(reading(onset + 36, onset).vibration_mm_s).toBeGreaterThan(5);
    for (const later of [60, 600, 7200, 144_000]) {
      expect(reading(onset + later, onset), String(later)).toMatchObject({ anomaly_type: 'BearingWear' });
      expect(reading(onset + later, onset).vibration_mm_s, String(later)).toBeGreaterThan(7.5);
    }
    expect(reading(onset + 61, onset)).toMatchObject({ tag_number: STREAMED_ASSETS[1].tag_number, anomaly_type: 'None' });
    for (let s = onset - 180; s < onset + 180; s++) {
      if (s % 12 !== 0) expect(reading(s, onset).vibration_mm_s, String(s)).toBeLessThan(3);
    }
    expect(reading(onset + 7, onset)).toEqual(reading(onset + 7, onset));
  });

  it('produces responses the parser reads, with an alarm that stays once it starts', () => {
    const state = (sequence: number) =>
      parseLive(simulateLive(timeAt(sequence), 10, faultSince)).tags.find((t) => t.tag === '26-PM-1001')?.state;
    expect(state(onset - 24)).toBe('OK');
    expect(state(onset + 60)).toBe('Alarm');
    for (let s = onset + 60; s < onset + 60 + 360; s += 6) expect(state(s), String(s)).toBe('Alarm');
    expect(state(onset + 7200)).toBe('Alarm');

    const live = parseLive(simulateLive(timeAt(onset + 600), 10, faultSince));
    expect(live.status.mode).toBe('live');
    expect(live.tags).toHaveLength(12);
    expect(live.status.eventsLastMinute).toBeGreaterThanOrEqual(110);
    expect(live.status.eventsLastMinute).toBeLessThanOrEqual(120);
    expect(live.episodes).toHaveLength(1);
    expect(live.episodes[0]).toMatchObject({ tag: '26-PM-1001', ongoing: true });
    expect(live.episodes[0].peakVibration).toBeGreaterThan(7.5);
    expect(Object.keys(live.series)).toHaveLength(12);
  });
});
