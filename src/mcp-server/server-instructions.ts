/**
 * @fileoverview Server-level instructions sent on every `initialize`, built from config.
 * @module mcp-server/server-instructions
 */

import type { ServerConfig } from '@/config/server-config.js';
import { isPublicOpenTopoDataInstance } from '@/services/opentopodata/opentopodata-client.js';

const BASE_INSTRUCTIONS =
  "Keyless terrain sources: USGS 3DEP for the US, its territories, and much of Canada and Mexico at 1–30 m, and Open Topo Data elsewhere: SRTM (about 30 m, land between 60°N and 56°S), then Mapzen terrain tiles (global, including high latitudes and the sea floor). Source auto uses 3DEP where it has data and Open Topo Data for the rest. Heights name their dataset (usgs_3dep, srtm30m, mapzen) and available resolution. Use {lat, lon} in WGS84 decimal degrees or south, west, north, east grid edges. Terrain uses meters plus feet in summaries. Use elevation_get_points for spot heights: submit 1–1,000 positions; only the first 100 are validated and sampled. Counts and next_offset show the unvalidated tail. Use originalPoints.slice(next_offset) until null, slicing the array just submitted each time. Use elevation_get_profile for route ascent, descent, and grades, elevation_get_grid for area high and low points, and elevation_check_line_of_sight for terrain clearance. Computed calls batch 3DEP samples and report spacing. Profile and sightline serve at most 250 samples. Check spacing before declaring clearance. Refine with window_m. required_heights varies one endpoint at a time. Values below 0 m can be sea-floor depths rather than the water surface: Mapzen's over open water, and USGS 3DEP's where it carries bay bathymetry (San Francisco Bay, Mobile Bay); 3DEP also reports dry land below sea level. Results list sources and height references without datum conversion. Acquisition dates, when available, are UTC raster catalog dates (YYYY-MM-DD).";

const PUBLIC_INSTANCE_SENTENCE =
  "This server uses the public Open Topo Data instance, which allows 1,000 requests of up to 100 points per day from this server's address, so outside 3DEP coverage batch points into few calls.";

/**
 * The public-instance limits sentence is included only when
 * `OPENTOPODATA_BASE_URL` points at the public instance; it would misstate a
 * deployment pointed at its own instance.
 */
export function buildServerInstructions(
  config: Pick<ServerConfig, 'openTopoDataBaseUrl' | 'bathymetryDataset'>,
): string {
  const instructions = [BASE_INSTRUCTIONS];
  if (config.bathymetryDataset)
    instructions.push(
      'Use elevation_get_bathymetry for the private raster with the same point limits. Native bilinear samples have unknown units, sign convention and vertical reference. Never infer regulatory depth or navigational clearance.',
    );
  if (isPublicOpenTopoDataInstance(config.openTopoDataBaseUrl))
    instructions.push(PUBLIC_INSTANCE_SENTENCE);
  return instructions.join(' ');
}
