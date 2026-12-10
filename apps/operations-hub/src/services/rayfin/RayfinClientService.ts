import {
  RayfinClient,
  RayfinConfigError,
  resolveRayfinConfig,
  type RayfinRuntimeConfig,
} from '@microsoft/rayfin-client';
import { browserSession } from '@microsoft/rayfin-auth';
import { fabricIqMcp } from '@microsoft/rayfin-connector-fabric-iq-mcp';
import { fabricSemanticModel } from '@microsoft/rayfin-connector-fabric-semanticmodel';
import { connectorsService } from '@microsoft/rayfin-connectors';
import { dataService } from '@microsoft/rayfin-data';
import { functionsService } from '@microsoft/rayfin-functions';
import { resolveRayfinFunctionsBaseUrl } from '@microsoft/rayfin-local-dev';

import {
  connectorConfig as fabricIqConfig,
  type FabriciqSchema,
} from '../../../rayfin/connectors/fabriciq/schema';
import {
  connectorConfig as maintenanceConfig,
  type MaintenanceSchema,
} from '../../../rayfin/connectors/maintenance/schema';
import {
  connectorConfig as planningConfig,
  type PlanningSchema,
} from '../../../rayfin/connectors/planning/schema';
import {
  connectorConfig as procurementConfig,
  type ProcurementSchema,
} from '../../../rayfin/connectors/procurement/schema';
import type { AppSchema } from '../../../rayfin/data/schema';
import type { AppFunctionsSchema } from '../../../rayfin/functions/src/types';

/** Connector names must match `connectors[].name` in rayfin/rayfin.yml. */
export type AppConnectorsSchema = {
  planning: PlanningSchema;
  maintenance: MaintenanceSchema;
  procurement: ProcurementSchema;
  fabriciq: FabriciqSchema;
};

/**
 * The app's one Rayfin client: Fabric browser sign-in, the app's own data
 * (ideas, approvals, 3D assets), functions (agents, live telemetry), the
 * semantic model connectors and the Fabric IQ connector (delegated, preview).
 */
function createAppClient(baseUrl: string, publishableKey: string, runtimeConfig: RayfinRuntimeConfig) {
  return RayfinClient.create({
    baseUrl,
    publishableKey,
    runtimeConfig,
    headers: {
      'Content-Type': 'application/json',
      Origin: window.location.origin,
    },
    functionsBaseUrl: resolveRayfinFunctionsBaseUrl(),
    auth: browserSession({ storage: true }),
    services: {
      data: dataService<AppSchema>(),
      functions: functionsService<AppFunctionsSchema>(),
      connectors: connectorsService<AppConnectorsSchema>({
        configs: {
          planning: planningConfig,
          maintenance: maintenanceConfig,
          procurement: procurementConfig,
          fabriciq: fabricIqConfig,
        },
        runtime: {
          planning: fabricSemanticModel(),
          maintenance: fabricSemanticModel(),
          procurement: fabricSemanticModel(),
          fabriciq: fabricIqMcp(),
        },
      }),
    },
  });
}

export type AppClient = ReturnType<typeof createAppClient>;

/**
 * A singleton service that manages the Rayfin client.
 */
export class RayfinClientService {
  private static instance: RayfinClientService | null = null;
  private _client: AppClient | null = null;

  private constructor() {}

  public static getInstance(): RayfinClientService {
    if (!RayfinClientService.instance) {
      RayfinClientService.instance = new RayfinClientService();
    }
    return RayfinClientService.instance;
  }

  public async initialize(
    baseUrl: string,
    publishableKey: string,
    projectId?: string,
    runtimeConfig?: RayfinRuntimeConfig
  ): Promise<AppClient> {
    if (!this._client) {
      // Runtime config (rayfin.config.json, written by `rayfin up`) wins over the
      // build-time values passed in here.
      const resolved = await resolveRayfinConfig({
        apiUrl: baseUrl,
        publishableKey,
        ...runtimeConfig,
        // Managed-hosting moniker (set by `rayfin up`) threads through as itemId.
        itemId: runtimeConfig?.itemId ?? projectId,
      });
      if (typeof resolved.baseUrl !== 'string') {
        throw new RayfinConfigError('Configure a Rayfin backend URL.', 'CONFIG_INCOMPLETE');
      }
      if (typeof resolved.publishableKey !== 'string' || !resolved.publishableKey.trim()) {
        throw new RayfinConfigError('Configure a Rayfin publishable key.', 'CONFIG_INCOMPLETE');
      }

      this._client = createAppClient(resolved.baseUrl, resolved.publishableKey, resolved.runtimeConfig);
    }

    return this._client;
  }

  public getClient(): AppClient {
    if (!this._client) {
      throw new Error('RayfinClient not initialized. Call initialize() first.');
    }
    return this._client;
  }

  public isInitialized(): boolean {
    return this._client !== null;
  }

  /** Ends the client's scope: releases its resources and forgets it (tests and teardown). */
  public static reset(): void {
    RayfinClientService.instance?._client?.dispose();
    RayfinClientService.instance = null;
  }
}

export function getRayfinClient(): AppClient {
  return RayfinClientService.getInstance().getClient();
}
