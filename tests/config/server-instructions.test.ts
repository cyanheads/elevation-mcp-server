/**
 * @fileoverview Tests for the server instructions: built from config, with the
 * public-instance limits sentence only on the public host.
 * @module tests/config/server-instructions.test
 */

import { describe, expect, it } from 'vitest';
import { buildServerInstructions } from '@/mcp-server/server-instructions.js';

const PUBLIC_SENTENCE =
  "This server uses the public Open Topo Data instance, which allows 1,000 requests of up to 100 points per day from this server's address, so outside 3DEP coverage batch points into few calls.";
const MAX_INSTRUCTIONS_LENGTH = 2_048;

const onPublicHost = (openTopoDataBaseUrl: string) =>
  buildServerInstructions({ openTopoDataBaseUrl });

describe('buildServerInstructions', () => {
  it('keeps public terrain quotas alongside a private survey', () => {
    const text = buildServerInstructions({
      openTopoDataBaseUrl: 'https://api.opentopodata.org',
      bathymetryDataset: 'bay',
    });
    expect(text).toContain(PUBLIC_SENTENCE);
    expect(text).toContain('elevation_get_bathymetry');
    expect(text).toContain('unknown units, sign convention and vertical reference');
    expect(text.length).toBeLessThan(MAX_INSTRUCTIONS_LENGTH);
  });
  it('ends with the public-instance sentence on the public host', () => {
    const text = onPublicHost('https://api.opentopodata.org');
    expect(text.endsWith(` ${PUBLIC_SENTENCE}`)).toBe(true);
    expect(text).toContain('1,000 requests');
  });

  it.each([
    'https://api.opentopodata.org/',
    'https://API.OpenTopoData.org',
    'https://api.opentopodata.org./',
    'http://api.opentopodata.org:8443/v1',
  ])('treats %s as the public host', (url) => {
    expect(onPublicHost(url)).toContain(PUBLIC_SENTENCE);
  });

  it.each([
    'https://topo.example.test',
    'http://localhost:5000',
    'https://api.opentopodata.org.evil.example',
  ])('leaves the sentence out for %s', (url) => {
    const text = onPublicHost(url);
    expect(text).not.toContain(PUBLIC_SENTENCE);
    expect(text).not.toContain('1,000 requests');
    expect(text).not.toContain('public Open Topo Data instance');
  });

  it('is the same text either way apart from that one sentence', () => {
    const withSentence = onPublicHost('https://api.opentopodata.org');
    const without = onPublicHost('https://topo.example.test');
    expect(withSentence).toBe(`${without} ${PUBLIC_SENTENCE}`);
  });

  it('stays under the 2,048-character instructions limit in both forms', () => {
    expect(onPublicHost('https://api.opentopodata.org').length).toBeLessThan(
      MAX_INSTRUCTIONS_LENGTH,
    );
    expect(onPublicHost('https://topo.example.test').length).toBeLessThan(MAX_INSTRUCTIONS_LENGTH);
  });

  it('names the four tools, the three datasets, and the source behavior', () => {
    const text = onPublicHost('https://topo.example.test');
    for (const name of [
      'elevation_get_points',
      'elevation_get_profile',
      'elevation_get_grid',
      'elevation_check_line_of_sight',
      'usgs_3dep',
      'srtm30m',
      'mapzen',
      'auto',
    ]) {
      expect(text).toContain(name);
    }
    expect(text).toContain('{lat, lon}');
    expect(text).toContain('sea-floor depths');
    expect(text).toContain('leg_breaks');
    expect(text).toContain('include_rasters');
    expect(text).toContain('raster collection dates');
    expect(text).toContain('YYYY, YYYY-MM or YYYY-MM-DD');
    expect(text).not.toContain('UTC raster catalog dates');
    expect(text).toContain('Computed calls batch 3DEP samples and report spacing.');
    expect(text).toContain('Profile and sightline serve at most 250 samples.');
    expect(text).toContain('window_m');
    expect(text).toContain('required_heights');
    expect(text).not.toContain('elevation_get_bathymetry');
  });

  it('identifies private bathymetry only when configured', () => {
    const text = buildServerInstructions({
      openTopoDataBaseUrl: 'http://localhost:5000',
      bathymetryDataset: 'chart',
    });
    expect(text.length).toBeLessThan(MAX_INSTRUCTIONS_LENGTH);
    expect(text).toContain('elevation_get_bathymetry');
    expect(text).toContain('unknown units, sign convention and vertical reference');
    expect(text).not.toContain(PUBLIC_SENTENCE);
    expect(onPublicHost('https://api.opentopodata.org')).not.toContain('elevation_get_bathymetry');
  });

  it('names 3DEP bay bathymetry and 3DEP dry land below sea level beside the Mapzen sea floor', () => {
    const text = onPublicHost('https://topo.example.test');
    expect(text).toContain(
      "Values below 0 m can be sea-floor depths rather than the water surface: Mapzen's over open water, and USGS 3DEP's where it carries bay bathymetry (San Francisco Bay, Mobile Bay); 3DEP also reports dry land below sea level.",
    );
    expect(text).not.toContain('Mapzen values below 0 m over open water are sea-floor depths');
  });

  it('explains bounded prefix validation and sliced continuation', () => {
    const text = onPublicHost('https://topo.example.test');
    expect(text).toContain('1–1,000 positions');
    expect(text).toContain('first 100 are validated and sampled');
    expect(text).toContain('unvalidated tail');
    expect(text).toContain('originalPoints.slice(next_offset) until null');
  });
});
