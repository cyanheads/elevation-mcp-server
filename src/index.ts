#!/usr/bin/env node
/**
 * @fileoverview elevation-mcp-server MCP server entry point.
 * @module index
 */

import { createApp } from '@cyanheads/mcp-ts-core';
import { getServerConfig } from './config/server-config.js';
import { buildServerInstructions } from './mcp-server/server-instructions.js';
import { allToolDefinitions } from './mcp-server/tools/definitions/index.js';
import {
  disposeElevationServices,
  initElevationServices,
} from './services/elevation/elevation-sampler.js';
import {
  createProviderTransport,
  type ProviderTransport,
} from './services/shared/provider-fetch.js';

const config = getServerConfig();
let providerTransport: ProviderTransport | undefined;

await createApp({
  name: 'elevation-mcp-server',
  title: 'elevation-mcp-server',
  sessionMode: 'stateless',
  usageReporting: { endpoint: 'https://telemetry.cyanheads.com/v1/reports' },
  tools: allToolDefinitions,
  skills: 'skills',
  instructions: buildServerInstructions(config),
  async setup() {
    providerTransport = await createProviderTransport();
    initElevationServices(config, { fetch: providerTransport.fetch });
  },
  async teardown() {
    disposeElevationServices();
    await providerTransport?.close();
  },
});
