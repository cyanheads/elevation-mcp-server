/**
 * @fileoverview Antimeridian routing, wire coordinates and caller-visible geometry.
 * @module tests/tools/antimeridian.test
 */
import { afterEach, expect, it } from 'vitest';
import { checkLineOfSightTool } from '@/mcp-server/tools/definitions/check-line-of-sight.tool.js';
import { getGridTool } from '@/mcp-server/tools/definitions/get-grid.tool.js';
import { getPointsTool } from '@/mcp-server/tools/definitions/get-points.tool.js';
import { getProfileTool } from '@/mcp-server/tools/definitions/get-profile.tool.js';
import { disposeElevationServices } from '@/services/elevation/elevation-sampler.js';
import { otdByPoint } from '../fixtures/harness.js';
import { OTD_PUBLIC_BASE_URL, OTD_SELF_HOSTED_BASE_URL } from '../fixtures/opentopodata.js';
import {
  at,
  contentText,
  epqsAnswers,
  epqsRequestCount,
  mapzen,
  otdRequests,
  runTool,
  srtm,
  structured,
  useUpstreams,
} from '../fixtures/tool-harness.js';

afterEach(disposeElevationServices);

it('keeps the signs distinct for auto routing and deduplication', async () => {
  const west = { lat: 40, lon: -180 };
  const east = { lat: 40, lon: 180 };
  const http = useUpstreams({ epqs: epqsAnswers({ [at(40, -180)]: { value: 72 } }) });
  const result = await runTool(getPointsTool, { points: [east, west, east] });
  expect(structured(result).points).toMatchObject([
    { ...east, dataset: 'srtm30m' },
    { ...west, dataset: 'usgs_3dep', elevation_m: 72 },
    { ...east, dataset: 'srtm30m' },
  ]);
  expect(epqsRequestCount(http)).toBe(1);
  expect((await otdRequests(http)).map((request) => request.length)).toEqual([1]);
});

it.each([OTD_PUBLIC_BASE_URL, OTD_SELF_HOSTED_BASE_URL])(
  'sends only rounded +180 as -180 on %s',
  async (baseUrl) => {
    const http = useUpstreams({
      baseUrl,
      otd: otdByPoint(({ lon }) => (lon === -180 ? srtm(446) : mapzen(446))),
    });
    const points = [180, -180, 179.9999996, 179.9999994, 180].map((lon) => ({ lat: -16.83, lon }));
    const result = await runTool(getPointsTool, { points });
    expect(await otdRequests(http)).toEqual([
      ['-16.830000,-180.000000', '-16.830000,-180.000000', '-16.830000,179.999999'],
    ]);
    const east = { lon: 180, dataset: 'srtm30m', resolution_m: 30.9 };
    expect(structured(result).points).toMatchObject([
      east,
      { ...east, lon: -180 },
      east,
      { lon: 179.999999, dataset: 'mapzen' },
      east,
    ]);
    expect(structured(result).attribution).toContain('SRTM GL1');
    expect(contentText(result)).toContain('SRTM GL1');
    expect(contentText(result)).toContain('-16.83, 180');
  },
);

it('keeps both split grid axes while sampling the same edge', async () => {
  useUpstreams({ otd: otdByPoint(({ lon }) => mapzen(lon === -180 ? 50 : -100)) });
  const grid = async (west: number, east: number) =>
    structured(
      await runTool(getGridTool, { south: -80.2, north: -79.8, west, east, rows: 3, cols: 3 }),
    );
  const left = await grid(179.6, 180);
  const right = await grid(-180, -179.6);
  expect(left.longitudes_deg).toEqual([179.6, 179.8, 180]);
  expect(right.longitudes_deg).toEqual([-180, -179.8, -179.6]);
  expect(left.elevations_m.map((row: number[]) => row[2])).toEqual([50, 50, 50]);
  expect(right.elevations_m.map((row: number[]) => row[0])).toEqual([50, 50, 50]);
});

it('sends a profile and a sightline endpoint through the same wire conversion', async () => {
  const http = useUpstreams();
  const observer = { lat: -16.83, lon: 180 };
  const target = { lat: -16.82, lon: 179.99 };
  for (const result of [
    await runTool(getProfileTool, { path: [observer, target], samples: 10 }),
    await runTool(checkLineOfSightTool, { observer, target, samples: 10 }),
  ]) {
    expect(result.isError).toBeFalsy();
  }
  expect((await otdRequests(http)).map((request) => request[0])).toEqual([
    '-16.830000,-180.000000',
    '-16.830000,-180.000000',
  ]);
});
