import { Activity, AlertTriangle, Box, MapPin, Pause, Play, Radio, Sparkles, Thermometer, Waves, Wrench } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { CartesianGrid, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

import { AXIS, GRID, TOOLTIP } from '@/components/charts/theme';
import { Badge, ErrorNote, PageHeader, Panel, Skeleton } from '@/components/kit/Panel';
import { num } from '@/lib/format';
import { trackEvent } from '@/lib/telemetry';
import { cn } from '@/lib/utils';
import {
  agentQuestion, clock, findingSeverity, findingTitle, foundryQuestion, LIMITS, since, WINDOWS, worstTag,
  type LiveSnapshot, type LiveTag, type SeriesPoint, type TagState,
} from '@/live/telemetry';
import { useLive, useLiveSourceName } from '@/live/useLive';
import { Btn, Segmented } from '@/ops/ui';

const STATE: Record<TagState, { color: string; tone: 'rose' | 'amber' | 'emerald' | 'slate'; card: string }> = {
  Alarm: { color: '#e11d48', tone: 'rose', card: 'border-rose-300 bg-rose-50/60 ring-2 ring-rose-200' },
  Watch: { color: '#f59e0b', tone: 'amber', card: 'border-amber-300 bg-amber-50/40' },
  OK: { color: '#10b981', tone: 'emerald', card: 'border-slate-200/80 bg-white' },
  Stale: { color: '#94a3b8', tone: 'slate', card: 'border-slate-200/80 bg-slate-50 opacity-75' },
};

/** Server time now, from the last answer plus the time since it arrived (no client clock skew). */
function useServerNow(data: LiveSnapshot | undefined, receivedAt: number) {
  const [tick, setTick] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setTick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return data ? new Date(data.status.serverTime.getTime() + Math.max(0, tick - receivedAt)) : new Date(tick);
}

export function Live() {
  const [minutes, setMinutes] = useState<number>(10);
  const [paused, setPaused] = useState(false);
  const [chosen, setChosen] = useState<string>();
  const live = useLive(minutes, { paused });
  const source = useLiveSourceName();
  const navigate = useNavigate();
  const data = live.data;
  const now = useServerNow(data, live.dataUpdatedAt);
  const tags = data?.tags ?? [];
  const focus = tags.find((t) => t.tag === chosen) ?? worstTag(tags);
  const alarms = tags.filter((t) => t.state === 'Alarm');
  const reporting = tags.filter((t) => t.state !== 'Stale').length;

  const ask = (tag: LiveTag, agent: 'foundry' | 'maintenance') => {
    trackEvent('live.handoff', { to: agent, tag: tag.tag });
    navigate('/ask', { state: { agent, question: agent === 'foundry' ? foundryQuestion(tag) : agentQuestion(tag) } });
  };
  const open3d = (tag: LiveTag, finding?: boolean) => {
    if (!tag.siteCode) return;
    const params = new URLSearchParams({ site: tag.siteCode });
    if (finding) {
      params.set('finding', findingTitle(tag));
      params.set('tag', tag.tag);
      params.set('severity', findingSeverity(tag));
    }
    trackEvent('live.handoff', { to: finding ? 'finding' : 'assets', tag: tag.tag });
    navigate(`/assets?${params}`);
  };

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Real-Time Intelligence · Eventhouse"
        title="Live equipment"
        description={
          <>
            Sensor readings stream through an Eventstream into an Eventhouse. Every 5 seconds this page runs a KQL query through
            an app function. A tag is in alarm while its vibration is at or above {LIMITS.alarmVibration} mm/s.
          </>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <ModeBadge data={data} loading={live.isLoading} failed={!!live.error && !data} now={now} simulated={source !== 'fabric'} />
            <Segmented<string> label="Window" value={String(minutes)} onChange={(v) => setMinutes(Number(v))}
              options={WINDOWS.map((m): [string, string] => [String(m), `${m} min`])} />
            <Btn aria-label={paused ? 'Resume updates' : 'Pause updates'} onClick={() => setPaused(!paused)}>
              {paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />} {paused ? 'Resume' : 'Pause'}
            </Btn>
          </div>
        }
      />

      {live.error && <ErrorNote error={live.error} compact={!!data} />}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat icon={<Activity className="size-4" />} label="Readings per second" loading={live.isLoading}
          value={data ? num(data.status.eventsLastMinute / 60, 1) : '–'}
          hint={data ? `${num(data.status.eventsInWindow)} in ${data.status.mode === 'live' ? 'the last' : "the last run's final"} ${data.status.windowMinutes} min` : undefined} />
        <Stat icon={<Radio className="size-4" />} label="Tags reporting" loading={live.isLoading}
          value={data ? `${reporting} / ${tags.length}` : '–'} hint="Silent for 2 min = stale" />
        <Stat icon={<AlertTriangle className="size-4" />} label="In alarm" loading={live.isLoading} alert={alarms.length > 0}
          value={data ? String(alarms.length) : '–'} hint={alarms.length ? alarms.map((t) => t.tag).join(', ') : `Vibration below ${LIMITS.alarmVibration} mm/s`} />
        <Stat icon={<Waves className="size-4" />} label="Latest reading" loading={live.isLoading}
          value={data?.status.lastEvent ? since(data.status.lastEvent, now) : '–'}
          hint={data ? `Query ${num(data.status.elapsedMs)} ms${data.status.token ? ` · ${data.status.token} token` : ''}` : undefined} />
      </div>

      {data && data.status.mode === 'empty' ? (
        <Panel title="No readings yet">
          <p className="text-sm text-slate-600">
            The Eventhouse has no telemetry from the last seven days. Start the generator notebook
            (<code className="text-xs">nb_contoso_dev_swc_telemetry_01</code>) or run{' '}
            <code className="text-xs">tools/verify_streaming.py --workspace-id &lt;id&gt; --seconds 1800</code>, then wait about 20 seconds.
          </p>
        </Panel>
      ) : (
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
              {live.isLoading && !data
                ? Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-36" />)
                : tags.map((tag) => (
                    <TagTile key={tag.tagId} tag={tag} points={data?.series[tag.tag] ?? []} selected={tag.tag === focus?.tag}
                      now={now} onSelect={() => setChosen(tag.tag)} />
                  ))}
            </div>
            {focus && data && (
              <Detail tag={focus} points={data.series[focus.tag] ?? []} now={now} onAsk={(agent) => ask(focus, agent)}
                on3d={() => open3d(focus)} onFinding={() => open3d(focus, true)} />
            )}
          </div>
          <div className="space-y-4">
            <Panel title="Alarm episodes" subtitle={`Vibration at or above ${LIMITS.alarmVibration} mm/s in the window`}>
              {!data ? (
                <Skeleton className="h-24" />
              ) : data.episodes.length === 0 ? (
                <p className="text-sm text-slate-500">No alarm in the last {data.status.windowMinutes} minutes.</p>
              ) : (
                <ol className="space-y-2">
                  {data.episodes.slice(0, 5).map((e) => (
                    <li key={`${e.tag}-${e.started.getTime()}`}>
                      <button type="button" onClick={() => setChosen(e.tag)}
                        className="w-full rounded-xl border border-slate-200 bg-white p-2.5 text-left text-xs hover:border-rose-200 hover:bg-rose-50/40">
                        <div className="flex items-center gap-2">
                          <span className={cn('size-2 rounded-full', e.ongoing ? 'animate-pulse bg-rose-500' : 'bg-slate-300')} />
                          <span className="font-mono font-semibold text-slate-900">{e.tag}</span>
                          <span className="text-slate-500">{e.installation}</span>
                          {e.ongoing && <Badge tone="rose" className="ml-auto">Ongoing</Badge>}
                        </div>
                        <p className="mt-1 text-slate-600">
                          Peak {num(e.peakVibration, 1)} mm/s · {num(e.peakTemperature, 1)} °C · {clock(e.started)}–{clock(e.ended)}
                        </p>
                      </button>
                    </li>
                  ))}
                </ol>
              )}
            </Panel>
            <Panel title="How the data gets here">
              <ol className="space-y-1.5 text-xs text-slate-600">
                {[
                  ['Generator', 'Notebook or script sends JSON readings'],
                  ['Eventstream', 'Custom endpoint, Entra sign-in'],
                  ['Eventhouse', 'KQL table EquipmentTelemetry, 7 days'],
                  ['App function', 'liveTelemetry runs a fixed KQL query as the app identity'],
                  ['This page', 'Polls every 5 s; the agents and 3D view are one click away'],
                ].map(([step, text], i) => (
                  <li key={step} className="flex gap-2">
                    <span className="grid size-5 shrink-0 place-items-center rounded-full bg-indigo-50 text-[10px] font-semibold text-indigo-700">{i + 1}</span>
                    <span><strong className="text-slate-800">{step}:</strong> {text}</span>
                  </li>
                ))}
              </ol>
              <p className="mt-3 rounded-lg bg-slate-50 p-2 text-[11px] text-slate-500">
                Readings are synthetic; limits are illustrative, not engineering limits.
              </p>
            </Panel>
          </div>
        </div>
      )}
    </div>
  );
}

function ModeBadge({ data, loading, failed, now, simulated }: { data?: LiveSnapshot; loading: boolean; failed: boolean; now: Date; simulated: boolean }) {
  if (failed) return <Badge tone="rose">Unavailable</Badge>;
  if (loading || !data) return <Badge tone="slate">Connecting…</Badge>;
  const { mode, lastEvent } = data.status;
  if (mode === 'live') {
    return (
      <Badge tone="emerald">
        <span className="size-1.5 animate-pulse rounded-full bg-emerald-500" /> {simulated ? 'Simulated' : 'Live'} · last reading {since(lastEvent, now)}
      </Badge>
    );
  }
  if (mode === 'replay') return <Badge tone="amber">Replay of the last run · {since(lastEvent, now)}</Badge>;
  return <Badge tone="slate">No readings</Badge>;
}

function Stat({ icon, label, value, hint, loading, alert }: { icon: ReactNode; label: string; value: ReactNode; hint?: ReactNode; loading?: boolean; alert?: boolean }) {
  return (
    <div className={cn('rounded-2xl border bg-white p-4 shadow-sm shadow-slate-200/50', alert ? 'border-rose-200' : 'border-slate-200/80')}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-medium text-slate-500">{label}</p>
        <span className={cn('grid size-7 place-items-center rounded-lg', alert ? 'bg-rose-50 text-rose-600' : 'bg-indigo-50 text-indigo-600')}>{icon}</span>
      </div>
      {loading ? <Skeleton className="mt-2 h-8 w-20" /> : <p className={cn('mt-1 text-2xl font-semibold tracking-tight', alert ? 'text-rose-600' : 'text-slate-900')}>{value}</p>}
      {hint && <p className="mt-0.5 truncate text-[11px] text-slate-500">{hint}</p>}
    </div>
  );
}

/** Vibration over the window as a small line, with the alarm limit dashed. */
function Spark({ points, color }: { points: SeriesPoint[]; color: string }) {
  const values = points.map((p) => p.vibration).filter(Number.isFinite);
  if (values.length < 2) return <div className="h-10" />;
  const max = Math.max(LIMITS.alarmVibration * 1.6, ...values);
  const t0 = points[0].t;
  const span = Math.max(1, points[points.length - 1].t - t0);
  const y = (v: number) => 40 - (v / max) * 38;
  const line = points.filter((p) => Number.isFinite(p.vibration)).map((p) => `${(((p.t - t0) / span) * 200).toFixed(1)},${y(p.vibration).toFixed(1)}`).join(' ');
  return (
    <svg viewBox="0 0 200 40" preserveAspectRatio="none" className="h-10 w-full" aria-hidden>
      <line x1="0" x2="200" y1={y(LIMITS.alarmVibration)} y2={y(LIMITS.alarmVibration)} stroke="#fda4af" strokeDasharray="4 3" strokeWidth="1" />
      <polyline points={line} fill="none" stroke={color} strokeWidth="1.8" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function TagTile({ tag, points, selected, now, onSelect }: { tag: LiveTag; points: SeriesPoint[]; selected: boolean; now: Date; onSelect: () => void }) {
  const style = STATE[tag.state];
  return (
    <button type="button" onClick={onSelect} aria-pressed={selected}
      className={cn('rounded-2xl border p-3.5 text-left shadow-sm transition hover:-translate-y-0.5 hover:shadow-md', style.card, selected && 'outline outline-2 outline-offset-2 outline-indigo-400')}>
      <div className="flex items-center gap-2">
        <span className={cn('size-2.5 rounded-full', tag.state === 'Alarm' && 'animate-pulse')} style={{ background: style.color }} />
        <span className="font-mono text-sm font-semibold text-slate-900">{tag.tag}</span>
        <Badge tone={style.tone} className="ml-auto">{tag.state}</Badge>
      </div>
      <p className="mt-0.5 truncate text-[11px] text-slate-500">{tag.equipmentClass} · {tag.installation}</p>
      <div className="mt-2 flex items-baseline gap-3">
        <p className="text-xl font-semibold tracking-tight text-slate-900">{num(tag.vibration, 1)}<span className="ml-0.5 text-xs font-normal text-slate-500">mm/s</span></p>
        <p className="text-sm text-slate-600"><Thermometer className="mr-0.5 inline size-3.5" />{num(tag.temperature, 1)} °C</p>
      </div>
      <Spark points={points} color={style.color} />
      <p className="text-[10px] text-slate-400">Updated {since(tag.time, now)}</p>
    </button>
  );
}

function Detail({ tag, points, now, onAsk, on3d, onFinding }: {
  tag: LiveTag; points: SeriesPoint[]; now: Date; onAsk: (agent: 'foundry' | 'maintenance') => void; on3d: () => void; onFinding: () => void;
}) {
  const style = STATE[tag.state];
  const chart = points.map((p) => ({ ...p, label: clock(new Date(p.t)) }));
  return (
    <Panel
      title={<span className="font-mono">{tag.tag}</span>}
      subtitle={`${tag.equipmentClass} at ${tag.installation} · temperature and vibration, averaged per bin`}
      actions={
        <div className="flex flex-wrap justify-end gap-2">
          <Btn tone="primary" onClick={() => onAsk('maintenance')}><Wrench className="size-3.5" /> Ask the maintenance agent</Btn>
          <Btn onClick={() => onAsk('foundry')}><Sparkles className="size-3.5" /> Ask the Foundry agent</Btn>
          <Btn onClick={on3d} disabled={!tag.siteCode}><Box className="size-3.5" /> Open in 3D</Btn>
          <Btn onClick={onFinding} disabled={!tag.siteCode}><MapPin className="size-3.5" /> Record finding</Btn>
        </div>
      }
      footer={
        <>
          Latest {clock(tag.time)} ({since(tag.time, now)}): {num(tag.temperature, 1)} °C, {num(tag.vibration, 2)} mm/s, {num(tag.pressure, 1)} bar,{' '}
          {num(tag.current, 1)} A. Generator label: {tag.anomaly}. The agent answers from the same Eventhouse plus the maintenance model.
        </>
      }
    >
      <div className="mb-2 flex items-center gap-2 text-xs">
        <Badge tone={style.tone}>{tag.state}</Badge>
        {tag.peakVibration != null && <span className="text-slate-600">Last-minute peak {num(tag.peakVibration, 1)} mm/s, {num(tag.peakTemperature, 1)} °C</span>}
      </div>
      <div className="h-64">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={chart} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
            <CartesianGrid {...GRID} vertical={false} />
            <XAxis dataKey="label" tick={AXIS} tickLine={false} axisLine={false} minTickGap={32} />
            <YAxis yAxisId="t" tick={AXIS} tickLine={false} axisLine={false} domain={['auto', 'auto']} unit="°" width={44} />
            <YAxis yAxisId="v" orientation="right" tick={AXIS} tickLine={false} axisLine={false} domain={[0, (max: number) => Math.max(8, Math.ceil(max))]} width={32} />
            <Tooltip {...TOOLTIP} formatter={(v: number, name: string) => [name === 'Temperature' ? `${num(v, 1)} °C` : `${num(v, 2)} mm/s`, name]} />
            <ReferenceLine yAxisId="v" y={LIMITS.alarmVibration} stroke="#e11d48" strokeDasharray="5 4" label={{ value: 'Alarm', position: 'insideTopRight', fontSize: 10, fill: '#e11d48' }} />
            <Line yAxisId="t" type="monotone" dataKey="temperature" name="Temperature" stroke="#f97316" strokeWidth={2} dot={false} isAnimationActive={false} />
            <Line yAxisId="v" type="monotone" dataKey="vibration" name="Vibration" stroke="#4f46e5" strokeWidth={2.2} dot={false} isAnimationActive={false} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </Panel>
  );
}
