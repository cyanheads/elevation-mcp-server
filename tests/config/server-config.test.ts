/**
 * @fileoverview Tests for the server config: OPENTOPODATA_BASE_URL defaults,
 * blank handling, validation, and one-time parsing.
 * @module tests/config/server-config.test
 */

import { execFileSync } from 'node:child_process';
import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const VAR = 'OPENTOPODATA_BASE_URL';
const PUBLIC = 'https://api.opentopodata.org';
const RASTER = 'OPENTOPODATA_BATHYMETRY_DATASET';
const SURVEY = 'OPENTOPODATA_BATHYMETRY_BASE_URL';

/** A fresh module copy, so the config cache starts empty. */
async function freshConfigModule() {
  vi.resetModules();
  return import('@/config/server-config.js');
}

it.each([
  ['http://localhost:5000', '', ''],
  ['http://localhost:5000', '', 'chart'],
  ['', 'http://localhost:5000', ''],
  ['', 'http://localhost:5000', 'chart'],
])(
  'advertises only callable tools over stdio with terrain "%s", survey "%s" and dataset "%s"',
  (terrainUrl, surveyUrl, dataset) => {
    const input = [
      {
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'test', version: '1' },
        },
      },
      { method: 'notifications/initialized' },
      { id: 2, method: 'tools/list', params: {} },
    ]
      .map((message) => JSON.stringify({ jsonrpc: '2.0', ...message }))
      .join('\n');
    const output = execFileSync('bun', ['run', 'src/index.ts'], {
      env: {
        ...process.env,
        MCP_TRANSPORT_TYPE: 'stdio',
        MCP_LOG_LEVEL: 'error',
        DO_NOT_TRACK: '1',
        [VAR]: terrainUrl,
        [SURVEY]: surveyUrl,
        [RASTER]: dataset,
      },
      input: `${input}\n`,
      encoding: 'utf8',
      timeout: 10000,
    });
    const listing = z.object({
      id: z.literal(2),
      result: z.object({ tools: z.array(z.object({ name: z.string() })) }),
    });
    const response = output
      .trim()
      .split('\n')
      .map((line) => listing.safeParse(JSON.parse(line)))
      .find((result) => result.success);
    const terrain = [
      'elevation_get_points',
      'elevation_get_profile',
      'elevation_get_grid',
      'elevation_check_line_of_sight',
    ];
    expect(response?.data.result.tools.map((entry) => entry.name).sort()).toEqual(
      (dataset ? [...terrain, 'elevation_get_bathymetry'] : terrain).sort(),
    );
  },
);

describe('getServerConfig', () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv(RASTER, undefined);
    vi.stubEnv(SURVEY, undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('exports the public instance URL', async () => {
    const { PUBLIC_OPENTOPODATA_BASE_URL } = await freshConfigModule();
    expect(PUBLIC_OPENTOPODATA_BASE_URL).toBe(PUBLIC);
  });

  it.each(['?', '#', '?x=1', '#fragment'])(
    'rejects %s on either URL without a dataset',
    async (suffix) => {
      for (const key of [VAR, SURVEY]) {
        vi.stubEnv(VAR, '');
        vi.stubEnv(key, `http://localhost/maps${suffix}`);
        const { getServerConfig } = await freshConfigModule();
        expect(getServerConfig).toThrow(key);
      }
    },
  );

  it.each(['http://topo', 'https://[::1]:5000/raster/', 'http://127.0.0.1/maps%23%3F'])(
    'accepts a separate survey on %s',
    async (url) => {
      vi.stubEnv(VAR, '');
      vi.stubEnv(SURVEY, ` ${url} `);
      vi.stubEnv(RASTER, 'chart');
      const { getServerConfig } = await freshConfigModule();
      expect(getServerConfig()).toMatchObject({
        openTopoDataBaseUrl: PUBLIC,
        bathymetryBaseUrl: url,
        bathymetryDataset: 'chart',
      });
    },
  );

  it.each([undefined, '', '  ', `$${'{user_config.OPENTOPODATA_BATHYMETRY_BASE_URL}'}`])(
    'inherits a private terrain URL for survey setting %s',
    async (value) => {
      vi.stubEnv(VAR, 'http://topo');
      vi.stubEnv(SURVEY, value);
      vi.stubEnv(RASTER, 'chart');
      const { getServerConfig } = await freshConfigModule();
      expect(getServerConfig().bathymetryBaseUrl).toBeUndefined();
      expect(getServerConfig().bathymetryDataset).toBe('chart');
    },
  );

  it.each([PUBLIC, 'http://API.OpenTopoData.org.:5000/path', 'ftp://localhost', 'broken'])(
    'rejects %s even with private terrain',
    async (url) => {
      vi.stubEnv(VAR, 'http://topo');
      vi.stubEnv(SURVEY, url);
      vi.stubEnv(RASTER, 'chart');
      const { getServerConfig } = await freshConfigModule();
      expect(getServerConfig).toThrow(SURVEY);
    },
  );

  it.each([undefined, '', '  ', `$${'{user_config.OPENTOPODATA_BATHYMETRY_DATASET}'}`])(
    'leaves bathymetry off for %s',
    async (value) => {
      vi.stubEnv(RASTER, value);
      const { getServerConfig } = await freshConfigModule();
      expect(getServerConfig().bathymetryDataset).toBeUndefined();
    },
  );

  it.each([
    undefined,
    PUBLIC,
    'https://API.OpenTopoData.org.:8443/raster',
    'http://localhost:5000/?x=1',
    'https://example.test/#fragment',
    'malformed',
  ])('rejects bathymetry on %s', async (url) => {
    vi.stubEnv(VAR, url);
    vi.stubEnv(RASTER, 'chart');
    const { getServerConfig } = await freshConfigModule();
    expect(getServerConfig).toThrow(/OPENTOPODATA_/);
  });

  it.each(['.', '..', 'a,b', 'a/../b', 'a\\b', 'a%2Fb', 'a%252cb', 'a\nb', 'a\u202eb'])(
    'rejects unsafe raster name %s',
    async (name) => {
      vi.stubEnv(VAR, 'http://localhost:5000');
      vi.stubEnv(RASTER, name);
      const { getServerConfig } = await freshConfigModule();
      expect(getServerConfig).toThrow(RASTER);
    },
  );

  it.each(['GEBCO_2020', 'N. Pacific-2', '海底 + 1%#?', 'constructor'])(
    'preserves a raw name %s',
    async (name) => {
      vi.stubEnv(VAR, 'http://localhost:5000/route/');
      vi.stubEnv(RASTER, ` ${name} `);
      const { getServerConfig } = await freshConfigModule();
      expect(getServerConfig().bathymetryDataset).toBe(name);
    },
  );

  it('defaults to the public instance when the variable is unset', async () => {
    vi.stubEnv(VAR, undefined);
    const { getServerConfig } = await freshConfigModule();
    expect(getServerConfig()).toMatchObject({ openTopoDataBaseUrl: PUBLIC });
  });

  it('defaults both argument controls on', async () => {
    vi.stubEnv('ELEVATION_REPAIR_OPTIONAL_SCALARS', undefined);
    vi.stubEnv('ELEVATION_CLAMP_LIMITS', undefined);
    const { getServerConfig } = await freshConfigModule();
    expect(getServerConfig()).toMatchObject({ repairOptionalScalars: true, clampLimits: true });
  });

  it('can restore strict argument handling while keeping blank defaults', async () => {
    vi.stubEnv('ELEVATION_REPAIR_OPTIONAL_SCALARS', 'false');
    vi.stubEnv('ELEVATION_CLAMP_LIMITS', 'false');
    await freshConfigModule();
    const { getProfileTool } = await import('@/mcp-server/tools/definitions/get-profile.tool.js');
    const path = [
      { lat: 47, lon: -122 },
      { lat: 48, lon: -122 },
    ];
    expect(getProfileTool.input.safeParse({ path, samples: '20' }).success).toBe(false);
    expect(getProfileTool.input.safeParse({ path, samples: 250 }).success).toBe(true);
    expect(getProfileTool.input.safeParse({ path, samples: 251 }).error?.issues[0]).toMatchObject({
      code: 'too_big',
      maximum: 250,
    });
    expect(getProfileTool.input.parse({ path, samples: '' }).samples).toBe(100);
  });

  it.each(['ELEVATION_REPAIR_OPTIONAL_SCALARS', 'ELEVATION_CLAMP_LIMITS'])(
    'rejects invalid boolean config for %s',
    async (name) => {
      vi.stubEnv(name, 'maybe');
      const { getServerConfig } = await freshConfigModule();
      expect(getServerConfig).toThrow(name);
    },
  );

  it.each([
    ['an empty string', ''],
    ['whitespace only', '   '],
    ['a tab and newline', '\t\n'],
    ['an unsubstituted host placeholder', `$${'{user_config.OPENTOPODATA_BASE_URL}'}`],
  ])('reads %s as unset', async (_name, value) => {
    vi.stubEnv(VAR, value);
    const { getServerConfig } = await freshConfigModule();
    expect(getServerConfig().openTopoDataBaseUrl).toBe(PUBLIC);
  });

  it.each([
    'https://topo.example.test',
    'http://localhost:5000',
    'https://gateway.example.test/topo/',
    'http://192.168.1.20:5000',
  ])('accepts the operator URL %s as given', async (url) => {
    vi.stubEnv(VAR, url);
    const { getServerConfig } = await freshConfigModule();
    expect(getServerConfig().openTopoDataBaseUrl).toBe(url);
  });

  it.each([
    ['a scheme that is not http(s)', 'ftp://topo.example.test'],
    ['a bare host', 'topo.example.test'],
    ['text that is not a URL', 'not a url'],
    ['a file URL', 'file:///etc/hosts'],
  ])('rejects %s with a ConfigurationError naming the variable', async (_name, value) => {
    vi.stubEnv(VAR, value);
    const { getServerConfig } = await freshConfigModule();
    let thrown: unknown;
    try {
      getServerConfig();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(McpError);
    expect((thrown as McpError).code).toBe(JsonRpcErrorCode.ConfigurationError);
    expect((thrown as McpError).message).toContain(VAR);
  });

  it('parses once and keeps the first result', async () => {
    vi.stubEnv(VAR, 'https://first.example.test');
    const { getServerConfig } = await freshConfigModule();
    const first = getServerConfig();
    vi.stubEnv(VAR, 'https://second.example.test');
    expect(getServerConfig()).toBe(first);
    expect(getServerConfig().openTopoDataBaseUrl).toBe('https://first.example.test');
  });
});
