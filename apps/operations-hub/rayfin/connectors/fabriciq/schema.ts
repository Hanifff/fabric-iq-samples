// @generated — do not edit.

// Connector: fabriciq (fabriciqmcp)

import type { ConnectorConfig } from '@microsoft/rayfin-connectors';
import type { FabricIqMcp } from '@microsoft/rayfin-connector-fabric-iq-mcp';

/**
 * Typed connector schema for "fabriciq" (fabriciqmcp).
 * Plug into your AppConnectorsSchema in your RayfinClient setup.
 */
export type FabriciqSchema = FabricIqMcp<'executeQuery'>;

export const connectorConfig = {
  connector: 'fabriciqmcp',
} as const satisfies ConnectorConfig;
