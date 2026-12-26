/**
 * @fileoverview Private Open Topo Data responses through both bathymetry tool surfaces.
 * @module tests/tools/get-bathymetry.tool.test
 */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createFetchMock, type FetchMockResponder } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { checkLineOfSightTool } from '@/mcp-server/tools/definitions/check-line-of-sight.tool.js';
import { getBathymetryTool as tool } from '@/mcp-server/tools/definitions/get-bathymetry.tool.js';
import { getGridTool } from '@/mcp-server/tools/definitions/get-grid.tool.js';
import { getPointsTool } from '@/mcp-server/tools/definitions/get-points.tool.js';
import { getProfileTool } from '@/mcp-server/tools/definitions/get-profile.tool.js';
import { allToolDefinitions } from '@/mcp-server/tools/definitions/index.js';
import {
  disposeElevationServices,
  initElevationServices,
} from '@/services/elevation/elevation-sampler.js';
import {
  hangUntilAborted,
  otdByPoint,
  sequence,
  settleWithFakeTimers,
} from '../fixtures/harness.js';
import { OTD_400_UNKNOWN_DATASET, otdResponse } from '../fixtures/opentopodata.js';
import {
  contentText,
  errorOf,
  expectDeclaredError,
  leafStrings,
  runTool,
  structured,
} from '../fixtures/tool-harness.js';

const name = '海底 + V2_1.0?#';
const base = 'https://example.test/otd';
const url = `${base}/v1/%E6%B5%B7%E5%BA%95%20%2B%20V2_1.0%3F%23`;
const point = { lat: 47, lon: 180 };
const hit = otdByPoint(() => ({ dataset: name, elevation: 7 }));
const child = otdByPoint(() => ({ dataset: 'west', elevation: 9 }));
const listing = (children: unknown) =>
  Response.json({
    status: 'OK',
    results: [
      { name: 'other', child_datasets: ['mapzen'] },
      { name, child_datasets: children },
    ],
  });
function setup(respond: FetchMockResponder, catalog: FetchMockResponder = () => listing([])) {
  const http = createFetchMock([
    { method: 'POST', match: url, respond },
    { method: 'GET', match: `${base}/datasets`, respond: catalog },
    { method: 'POST', match: `${base}/v1/srtm30m,mapzen`, respond: otdByPoint() },
  ]);
  initElevationServices(
    { openTopoDataBaseUrl: `${base}///`, bathymetryDataset: name },
    { fetch: http.fetch },
  );
  return http;
}
const run = (points: unknown = point) => runTool(tool, { points });
afterEach(() => {
  disposeElevationServices();
  vi.useRealTimers();
});

it('describes bilinear samples and upstream integer rounding throughout the schema', () => {
  const ok = tool.output.shape.points.element.options[0];
  for (const description of [
    tool.description,
    ok.description,
    ok.shape.status.description,
    ok.shape.value.description,
  ]) {
    expect(description).toMatch(/bilinear/i);
    expect(description).toMatch(/round/i);
    expect(description).toMatch(/integer rasters/i);
  }
});

it('has a separate read scope and no terrain-only recovery hints', () => {
  expect(allToolDefinitions).toContain(tool);
  expect(tool.auth).toEqual(['tool:elevation_get_bathymetry:read']);
  expect(tool.annotations?.readOnlyHint).toBe(true);
  expect(tool.errors?.map((entry) => entry.reason)).toEqual([
    'opentopodata_unavailable',
    'opentopodata_rate_limited',
    'opentopodata_config_rejected',
    'sampling_deadline_exceeded',
  ]);
  for (const entry of tool.errors ?? []) {
    expect(entry.recovery).toContain('elevation_get_bathymetry');
    expect(entry.recovery).not.toMatch(/usgs|mapzen|srtm|public/i);
  }
});

it('samples the encoded dataset without interpreting values or changing terrain selection', async () => {
  const http = setup(
    otdByPoint(({ lat }) => ({
      dataset: name,
      elevation: [-32768, 0, 9001.123456, -9999, null][lat - 47] ?? null,
    })),
  );
  const points = [47, 48, 49, 50, 51, 47].map((lat) => ({ lat, lon: 179.9999996 }));
  const result = await run(points);
  expect(http.calls.map((call) => call.request.url)).toEqual([url]);
  expect(await http.calls[0]?.request.json()).toEqual({
    interpolation: 'bilinear',
    locations:
      '47.000000,-180.000000|48.000000,-180.000000|49.000000,-180.000000|50.000000,-180.000000|51.000000,-180.000000',
  });
  const data = structured(result);
  const ok = (lat: number, value: number) => ({
    lat,
    lon: 180,
    status: 'ok',
    dataset: name,
    value,
  });
  expect(data).toMatchObject({
    requested_dataset: name,
    units: 'unknown',
    vertical_reference: 'unknown',
    sign_convention: 'unknown',
    points_with_data: 5,
    requested_points: 6,
    processed_points: 6,
    remaining_points: 0,
    next_offset: null,
  });
  expect(data.points).toEqual([
    ok(47, -32768),
    ok(48, 0),
    ok(49, 9001.123456),
    ok(50, -9999),
    { lat: 51, lon: 180, status: 'no_data' },
    ok(47, -32768),
  ]);
  expect(data.notice).toContain('outside coverage');
  for (const phrase of [
    'bilinear',
    'integer rasters',
    'nearest cell',
    'minimum depth',
    'shallow',
  ]) {
    expect(data.notice.toLowerCase()).toContain(phrase);
    expect(contentText(result).toLowerCase()).toContain(phrase);
  }
  expect(data.attribution).toContain('Self-hosted Open Topo Data');
  const text = contentText(result);
  for (const leaf of leafStrings(data)) expect(text).toContain(leaf);
  expect(text).toContain('Units: unknown. Sign convention: unknown. Vertical reference: unknown.');
  expect(text).not.toMatch(/Mapzen|3DEP|SRTM|EGM96|elevation_m/);
  const terrain = await runTool(getPointsTool, { points: point, source: 'opentopodata' });
  expect(structured(terrain).points).toMatchObject([{ dataset: 'srtm30m', elevation_m: 100 }]);
});

it('preserves duplicate misses through successive pages without a catalog request', async () => {
  const http = setup(otdByPoint(() => ({ elevation: null })));
  let rest = Array.from({ length: 201 }, () => ({ latitude: 1, long: 2 }));
  for (const length of [201, 101, 1]) {
    const result = await run(rest);
    const data = structured(result);
    const count = Math.min(length, 100);
    expect(data).toMatchObject({
      requested_points: length,
      processed_points: count,
      remaining_points: length - count,
      next_offset: length > 100 ? 100 : null,
      points_with_data: 0,
    });
    expect(data.points).toEqual(Array(count).fill({ lat: 1, lon: 2, status: 'no_data' }));
    expect(data.attribution).toContain('no raster values');
    expect(data.notice).toMatch(/bilinear/i);
    expect(contentText(result)).toContain(data.attribution);
    expect(contentText(result)).toContain(data.notice);
    expect(contentText(result)).toContain(
      length > 100 ? 'originalPoints.slice(100)' : 'null (exhausted)',
    );
    if (data.next_offset !== null) rest = rest.slice(data.next_offset);
  }
  expect(http.calls).toHaveLength(3);
});

it.each([
  ['https://api.opentopodata.org', 'EGM96'],
  ['https://example.test/terrain', 'self-hosted'],
])(
  'keeps all terrain tools on %s and verifies survey children privately',
  async (terrain, reference) => {
    const terrainUrl = `${terrain}/v1/srtm30m,mapzen`;
    const http = createFetchMock([
      { method: 'POST', match: terrainUrl, respond: otdByPoint() },
      { method: 'POST', match: url, respond: child },
      { method: 'GET', match: `${base}/datasets`, respond: () => listing(['west']) },
    ]);
    initElevationServices(
      { openTopoDataBaseUrl: terrain, bathymetryBaseUrl: `${base}///`, bathymetryDataset: name },
      { fetch: http.fetch },
    );
    vi.useFakeTimers();
    const p = { lat: 43.3, lon: -8.4 };
    const q = { lat: 43.31, lon: -8.39 };
    const outcome = await settleWithFakeTimers(run([p]));
    if (outcome.status === 'rejected') throw outcome.reason;
    expect(structured(outcome.value).points).toMatchObject([{ dataset: 'west', value: 9 }]);
    expect(contentText(outcome.value)).toContain('west');
    for (const [definition, input] of [
      [getPointsTool, { points: [p] }],
      [getProfileTool, { path: [p, q], samples: 3 }],
      [getGridTool, { south: p.lat, north: q.lat, west: p.lon, east: q.lon, rows: 2, cols: 2 }],
      [checkLineOfSightTool, { observer: p, target: q, samples: 3 }],
    ] as const) {
      for (const source of ['auto', 'opentopodata']) {
        const response = await settleWithFakeTimers(runTool(definition, { ...input, source }));
        if (response.status === 'rejected') throw response.reason;
        const data = structured(response.value);
        expect(data.attribution).toContain('SRTM GL1');
        expect(data.vertical_reference).toContain(reference);
        expect(contentText(response.value)).toContain(data.vertical_reference);
      }
    }
    expect(http.calls.map((call) => call.request.url)).toEqual([
      url,
      `${base}/datasets`,
      ...Array(8).fill(terrainUrl),
    ]);
  },
);

it.each([301, 400, 401, 403, 404])(
  'names the survey URL on HTTP %i and never retries against terrain',
  async (status) => {
    const http = createFetchMock([
      { method: 'POST', match: url, respond: () => otdResponse(OTD_400_UNKNOWN_DATASET, status) },
    ]);
    initElevationServices(
      {
        openTopoDataBaseUrl: 'https://api.opentopodata.org',
        bathymetryBaseUrl: base,
        bathymetryDataset: name,
      },
      { fetch: http.fetch },
    );
    vi.useFakeTimers();
    const result = await settleWithFakeTimers(run());
    if (result.status === 'rejected') throw result.reason;
    const error = expectDeclaredError(
      tool,
      result.value,
      'opentopodata_config_rejected',
      JsonRpcErrorCode.ConfigurationError,
    );
    expect(error.message).toContain('OPENTOPODATA_BATHYMETRY_BASE_URL');
    expect(error.data?.recovery.hint).toContain('OPENTOPODATA_BATHYMETRY_BASE_URL');
    expect(http.calls.map((call) => call.request.url)).toEqual([url]);
  },
);

it('keeps invalid positions out of the network, validating a tail only on its own page', async () => {
  const http = setup(hit);
  const points = [...Array(100).fill(point), null];
  expect(structured(await run(points)).next_offset).toBe(100);
  for (const input of [
    { points: [] },
    { points: points.slice(100) },
    { points: Array(1001).fill(point) },
    { points: point, dataset: 'mapzen' },
    { points: point, source: 'auto' },
    { points: point, host: 'https://example.test' },
    { points: point, offset: 999 },
  ]) {
    expect((await runTool(tool, input)).isError).toBe(true);
  }
  expect(http.calls).toHaveLength(1);
});

it('checks distinct children once, retrying an invalid listing without repeating the POST', async () => {
  vi.useFakeTimers();
  const http = setup(
    otdByPoint(({ lon }) => ({ dataset: lon === 1 ? 'west' : 'east|coast', elevation: -5 })),
    sequence(
      () => listing([1]),
      () => otdResponse('', 503),
      () => listing(['west', 'east|coast']),
    ),
  );
  const outcome = await settleWithFakeTimers(run([1, 2, 3].map((lon) => ({ lat: 0, lon }))));
  if (outcome.status === 'rejected') throw outcome.reason;
  const data = structured(outcome.value);
  expect(data.points).toMatchObject([
    { dataset: 'west' },
    { dataset: 'east|coast' },
    { dataset: 'east|coast' },
  ]);
  expect(contentText(outcome.value)).toContain('east\\|coast');
  expect(data.notice).not.toContain('outside coverage');
  expect(http.calls.map((call) => call.request.method)).toEqual(['POST', 'GET', 'GET', 'GET']);
});

it.each([
  ['missing dataset', () => otdResponse(OTD_400_UNKNOWN_DATASET, 400), () => listing([])],
  [
    'unrelated hit',
    otdByPoint(() => ({ dataset: 'mapzen', elevation: 1 })),
    () => listing(['west']),
  ],
  ['unknown parent', child, () => Response.json({ status: 'OK', results: [] })],
  ['catalog redirect', child, () => Response.redirect('https://other.example.test/datasets')],
] as const)('rejects %s without fallback', async (scenario, respond, catalog) => {
  setup(respond, catalog);
  const error = expectDeclaredError(
    tool,
    await run(),
    'opentopodata_config_rejected',
    JsonRpcErrorCode.ConfigurationError,
  );
  expect(error.data?.retryable).toBe(false);
  expect(error.message).toContain('OPENTOPODATA_BATHYMETRY_BASE_URL');
  expect(error.message).toContain('OPENTOPODATA_BASE_URL');
  if (scenario === 'catalog redirect') {
    expect(error.message).toContain('direct base URL');
    expect(error.message).toContain('excluding /v1/... and /datasets');
  }
  expect(JSON.stringify(error)).not.toMatch(/mapzen|srtm30m|other.example/);
});

it.each([
  ['wrong longitude', { dataset: name, elevation: 1, location: { lat: 47, lng: 180 } }],
  ['missing dataset', { elevation: 1, location: { lat: 47, lng: -180 } }],
  ['missing value', { dataset: name, location: { lat: 47, lng: -180 } }],
  ['wrong count', null],
] as const)('retries %s as an invalid response', async (_, row) => {
  vi.useFakeTimers();
  const http = setup(() => Response.json({ status: 'OK', results: row ? [row] : [] }));
  const outcome = await settleWithFakeTimers(run());
  if (outcome.status === 'rejected') throw outcome.reason;
  expectDeclaredError(
    tool,
    outcome.value,
    'opentopodata_unavailable',
    JsonRpcErrorCode.ServiceUnavailable,
  );
  expect(http.calls).toHaveLength(3);
});

it('surfaces a rate limit during child verification', async () => {
  setup(child, () => otdResponse('', 429, { 'Retry-After': '10' }));
  const error = expectDeclaredError(
    tool,
    await run(),
    'opentopodata_rate_limited',
    JsonRpcErrorCode.RateLimited,
  );
  expect(error.data?.retryAfter).toBe(10);
});

it('does not spend a second budget if the first lookup consumed the deadline', async () => {
  vi.useFakeTimers();
  const http = setup((request) => {
    vi.setSystemTime(Date.now() + 45001);
    return child(request);
  });
  expectDeclaredError(tool, await run(), 'sampling_deadline_exceeded', JsonRpcErrorCode.Timeout);
  expect(http.calls).toHaveLength(1);
});

it.each([0, 1])('expires the listing with %i ms clock skew', async (skewMs) => {
  vi.useFakeTimers();
  let attempts = 0;
  setup(child, (request) => {
    // Timer scheduling and Date.now() can disagree by a millisecond.
    if (++attempts === 1) vi.setSystemTime(Date.now() + skewMs);
    return hangUntilAborted(request);
  });
  const outcome = await settleWithFakeTimers(run());
  if (outcome.status === 'rejected') throw outcome.reason;
  expect(attempts).toBe(3);
  const error = expectDeclaredError(
    tool,
    outcome.value,
    'sampling_deadline_exceeded',
    JsonRpcErrorCode.Timeout,
  );
  expect(error.data).toMatchObject({ provider: 'opentopodata', budgetMs: 45000 });
});

it('propagates cancellation during child verification', async () => {
  const controller = new AbortController();
  const http = setup(child, (request) => {
    controller.abort(new Error('caller cancelled'));
    return hangUntilAborted(request);
  });
  const result = await runTool(tool, { points: point }, { context: { signal: controller.signal } });
  expect(errorOf(result).code).toBe(JsonRpcErrorCode.RequestCancelled);
  expect(http.calls).toHaveLength(2);
});
