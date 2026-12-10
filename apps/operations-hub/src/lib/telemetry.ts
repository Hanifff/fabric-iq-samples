import type { RayfinRuntimeConfig } from '@microsoft/rayfin-client';
import { logs } from '@opentelemetry/api-logs';

const SERVICE_NAME = 'contoso-operations-hub';

/** Fixed event names: they become `customEvents` rows in the app's Application Insights. */
export type TelemetryEvent = 'ask.answered' | 'ask.failed' | 'live.handoff';

let started = false;

/**
 * Starts browser telemetry (page views and the events below) when the deployed
 * app has an Application Insights connection string in its runtime config. That
 * happens only when `services.telemetry` is enabled in rayfin.yml and the Fabric
 * backend supports it; otherwise, and in local development, this does nothing.
 */
export async function startTelemetry(runtimeConfig: RayfinRuntimeConfig | undefined): Promise<boolean> {
  if (started || !runtimeConfig?.applicationInsightsConnectionString?.trim()) return started;
  try {
    const { initTelemetry } = await import('@microsoft/rayfin-telemetry/browser');
    started = !!(await initTelemetry({ runtimeConfig, serviceName: SERVICE_NAME }));
  } catch (err) {
    console.warn('Telemetry did not start; the app runs without it.', err);
  }
  return started;
}

/**
 * Records one event. Attributes are short, fixed values (agent keys, tag numbers,
 * durations): never question text, answers, names or emails.
 */
export function trackEvent(name: TelemetryEvent, attributes: Record<string, string | number | boolean> = {}): void {
  if (!started) return;
  logs.getLogger(SERVICE_NAME).emit({ eventName: name, attributes });
}
