/**
 * @fileoverview Server-level instructions sent on every `initialize`, built from config.
 * @module mcp-server/server-instructions
 */

import type { ServerConfig } from '@/config/server-config.js';
import { isPublicOpenTopoDataInstance } from '@/services/opentopodata/opentopodata-client.js';

const BASE_INSTRUCTIONS =
  "Keyless USGS 3DEP covers the US, its territories and much of Canada and Mexico at 1–30 m. Keyless Open Topo Data uses SRTM (about 30 m, land between 60°N and 56°S), then Mapzen terrain tiles (global, including high latitudes and the sea floor). Source auto uses 3DEP where it has data and Open Topo Data for the rest. Heights name their dataset (usgs_3dep, srtm30m, mapzen) and available resolution. Use {lat, lon} in WGS84 decimal degrees or south, west, north, east grid edges. Terrain uses meters plus feet in summaries. For spot heights, submit 1–1,000 positions to elevation_get_points. Only the first 100 are validated and sampled. Counts and next_offset identify the unvalidated tail. Use originalPoints.slice(next_offset) until null, slicing the array just submitted each time. Use elevation_get_profile for ascent, descent and grades, with leg_breaks for stages. Use elevation_get_grid for high and low points and elevation_check_line_of_sight for clearance. Computed calls batch 3DEP samples and report spacing. Profile and sightline serve at most 250 samples. Check spacing before declaring clearance. Refine with window_m. required_heights varies one endpoint at a time. Values below 0 m can be sea-floor depths rather than the water surface: Mapzen's over open water, and USGS 3DEP's where it carries bay bathymetry (San Francisco Bay, Mobile Bay); 3DEP also reports dry land below sea level. Results list sources and height references without datum conversion. 3DEP raster collection dates use YYYY, YYYY-MM or YYYY-MM-DD. acquisition_date is the end. Set include_rasters on computed calls for names and dates.";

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
