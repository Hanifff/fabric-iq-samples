import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { createContext, useContext, type ReactNode } from 'react';

import { getRayfinClient } from '@/services/rayfin/RayfinClientService';

import { parseLive, type LiveResponse } from './telemetry';

/** Where live readings come from: the app's functions in Fabric, a simulator in the local preview. */
export type LiveSource = (minutes: number) => Promise<LiveResponse>;

/**
 * Uses `primary` until it fails once, then `fallback` for as long as the page is open,
 * so a token the host cannot issue costs one failed call instead of a broken page.
 */
export function withFallback(primary: LiveSource, fallback: LiveSource, onFallback?: (err: unknown) => void): LiveSource {
  let failed = false;
  return async (minutes) => {
    if (!failed) {
      try {
        return await primary(minutes);
      } catch (err) {
        failed = true;
        onFallback?.(err);
      }
    }
    return fallback(minutes);
  };
}

/**
 * Reads the Eventhouse through the app's functions, as the app identity: with a Kusto
 * token (liveTelemetryKusto), or with the SQL-audience token (liveTelemetry) once that fails.
 */
export const functionSource: LiveSource = withFallback(
  async (minutes) => ({
    ...(await getRayfinClient().functions.liveTelemetryKusto.invoke({ minutes }, { timeoutMs: 40_000 })),
    token: 'Kusto',
  }),
  async (minutes) => ({
    ...(await getRayfinClient().functions.liveTelemetry.invoke({ minutes }, { timeoutMs: 40_000 })),
    token: 'SQL',
  }),
  (err) => console.warn('Live: the Kusto token did not work, so the page uses the SQL-audience token from now on.', err),
);

const SourceContext = createContext<{ source: LiveSource; name: string }>({ source: functionSource, name: 'fabric' });

export function LiveSourceProvider({ source, name, children }: { source: LiveSource; name: string; children: ReactNode }) {
  return <SourceContext.Provider value={{ source, name }}>{children}</SourceContext.Provider>;
}

export const useLiveSourceName = () => useContext(SourceContext).name;

/** Polls the live readings while the page is visible; the last result stays on screen while the next loads. */
export function useLive(minutes: number, { paused = false, intervalMs = 5000 } = {}) {
  const { source, name } = useContext(SourceContext);
  return useQuery({
    queryKey: ['live', name, minutes],
    queryFn: async () => parseLive(await source(minutes)),
    refetchInterval: paused ? false : intervalMs,
    refetchIntervalInBackground: false,
    staleTime: 0,
    retry: 1,
    placeholderData: keepPreviousData,
  });
}
