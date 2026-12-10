import { AlertTriangle, ArrowRight } from 'lucide-react';
import { Link } from 'react-router-dom';

import { Skeleton } from '@/components/kit/Panel';
import { num } from '@/lib/format';
import { cn } from '@/lib/utils';

import { since } from './telemetry';
import { useLive } from './useLive';

/** One line of live equipment status for the overview; a link to the live page. */
export function LiveStrip() {
  const live = useLive(5, { intervalMs: 10_000 });
  const data = live.data;
  if (live.isLoading) return <Skeleton className="h-11" />;
  if (!data) {
    return (
      <Link to="/live" className="flex items-center gap-2 rounded-2xl border border-slate-200 bg-white px-4 py-2.5 text-sm text-slate-500">
        Live telemetry is not available right now. <span className="ml-auto text-xs font-medium text-indigo-600">Details</span>
      </Link>
    );
  }
  const { status, tags } = data;
  const alarms = tags.filter((t) => t.state === 'Alarm');
  const reporting = tags.filter((t) => t.state !== 'Stale').length;
  const mode = status.mode;
  return (
    <Link
      to="/live"
      className={cn(
        'group flex flex-wrap items-center gap-x-5 gap-y-1 rounded-2xl border px-4 py-2.5 text-sm shadow-sm transition hover:shadow-md',
        alarms.length && mode === 'live' ? 'border-rose-200 bg-rose-50/60' : 'border-slate-200/80 bg-white'
      )}
    >
      <span className="inline-flex items-center gap-2 font-semibold text-slate-900">
        <span className={cn('size-2 rounded-full', mode === 'live' ? 'animate-pulse bg-emerald-500' : mode === 'replay' ? 'bg-amber-500' : 'bg-slate-400')} />
        {mode === 'live' ? 'Live equipment' : mode === 'replay' ? 'Equipment telemetry (replay)' : 'Equipment telemetry'}
      </span>
      {mode === 'empty' ? (
        <span className="text-slate-500">No readings in the last seven days. Start the telemetry generator to go live.</span>
      ) : (
        <>
          <span className="text-slate-600">{reporting} of {tags.length} tags reporting</span>
          <span className="text-slate-600">{num(status.eventsLastMinute / 60, 1)} readings/s</span>
          {alarms.length ? (
            <span className="inline-flex items-center gap-1 font-medium text-rose-700">
              <AlertTriangle className="size-3.5" />
              {alarms[0].tag} at {alarms[0].installation}: {num(alarms[0].vibration, 1)} mm/s
              {alarms.length > 1 ? ` and ${alarms.length - 1} more` : ''}
            </span>
          ) : (
            <span className="text-emerald-700">No alarms</span>
          )}
          {mode === 'replay' && <span className="text-amber-700">Last reading {since(status.lastEvent, new Date())}</span>}
        </>
      )}
      <span className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-indigo-600">
        Open live view <ArrowRight className="size-3.5 transition group-hover:translate-x-0.5" />
      </span>
    </Link>
  );
}
