/**
 * @fileoverview `elevation_check_line_of_sight`: decides whether terrain
 * blocks the sightline between an observer and a target, with earth
 * curvature and refraction, and reports the limiting terrain point.
 * @module mcp-server/tools/definitions/check-line-of-sight
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { agree, countOf, formatLength, reportMeters } from '@/mcp-server/tools/shared/format.js';
import {
  blankAsUnset,
  includeRastersInput,
  PointSchema,
  SourceSchema,
} from '@/mcp-server/tools/shared/inputs.js';
import {
  DatasetsUsedSchema,
  formatDatasetsUsed,
  providerSplit,
  summarizeProvenance,
  VerticalReferenceSchema,
} from '@/mcp-server/tools/shared/outputs.js';
import {
  formatRasters,
  rasterFields,
  summarizeRasters,
} from '@/mcp-server/tools/shared/raster-summary.js';
import {
  clampSampleCount,
  MAX_SAMPLES,
  sampleCountInput,
} from '@/mcp-server/tools/shared/sample-count.js';
import { attributionFor, verticalReferenceFor } from '@/services/elevation/attribution.js';
import { getElevationSampler } from '@/services/elevation/elevation-sampler.js';
import {
  type ClearancePoint,
  EARTH_MODELS,
  effectiveEarthRadius,
  FRESNEL_CLEARANCE_FRACTION,
  FRESNEL_VERDICTS,
  type FresnelClearance,
  fresnelClearance,
  lineOfSight,
  MAX_SIGHTLINE_LENGTH_M,
  type PathSample,
  refractionCoefficient,
  requiredHeights,
  type SightlineEndpoint,
  type SightlineSample,
  sampleSightline,
} from '@/services/elevation/geometry.js';
import { DATASETS, type Sample, SOURCE_MODES } from '@/services/elevation/types.js';
import { METERS_PER_FOOT, roundTo } from '@/services/elevation/units.js';

/** Clearance under which a `clear` verdict carries a margin notice, meters. */
const THIN_MARGIN_M = 2;
const MAX_HEIGHT_M = 10_000;

const WindowSchema = z.strictObject({
  start_m: z
    .number()
    .nonnegative()
    .describe('Start distance from the observer in meters, inclusive.'),
  end_m: z
    .number()
    .nonnegative()
    .describe(
      'End distance from the observer in meters, inclusive. Use distance_m for the target.',
    ),
});

const sightlineNumber = <T extends z.ZodType>(schema: T, field: string) =>
  blankAsUnset(schema, { kind: 'number', tool: 'elevation_check_line_of_sight', field });

/** Blank → unset (so the default applies); otherwise trim and lowercase. */
function normalizeEarthModel(value: unknown): unknown {
  if (value === '') return;
  return typeof value === 'string' ? value.trim().toLowerCase() : value;
}

/** Field labels only; the facts they share are stated once on `observer` at its use site. */
const EndpointSchema = z.object({
  lat: z.number().describe('Latitude.'),
  lon: z.number().describe('Longitude.'),
  ground_elevation_m: z.number().describe('Ground elevation.'),
  surface_elevation_m: z.number().describe('Surface elevation.'),
  height_above_ground_m: z.number().describe('Requested height above the surface.'),
  sightline_elevation_m: z.number().describe('Sightline elevation.'),
  dataset: z.enum(DATASETS).describe('Answering dataset.'),
  resolution_m: z.number().optional().describe('Raster resolution.'),
});

/** Field labels only; the facts they share are stated once on `limiting_point` at its use site. */
const TerrainPointSchema = z.object({
  lat: z.number().describe('Latitude.'),
  lon: z.number().describe('Longitude.'),
  distance_from_observer_m: z.number().describe('Distance from the observer.'),
  terrain_elevation_m: z.number().describe('Terrain elevation.'),
  surface_elevation_m: z.number().describe('Surface elevation.'),
  curvature_bulge_m: z.number().describe('Curvature bulge.'),
  sightline_elevation_m: z.number().describe('Sightline elevation.'),
  clearance_m: z.number().describe('Clearance.'),
  dataset: z.enum(DATASETS).describe('Answering dataset.'),
  resolution_m: z.number().optional().describe('Raster resolution.'),
});

type TerrainPoint = z.infer<typeof TerrainPointSchema>;

export const checkLineOfSightTool = tool('elevation_check_line_of_sight', {
  title: 'Check Terrain Line of Sight',
  description:
    'Check whether terrain blocks a sightline with earth curvature and refraction. Returns clear, blocked or indeterminate (when missing data prevents confirmation), minimum clearance, the limiting point, first obstruction and minimum heights needed at either end with the other fixed. Use window_m to check only a stretch at finer spacing on the original line. With frequency_mhz, it also reports first Fresnel zone clearance against the 60% free-space bar. Where Mapzen reports sea-floor depth over open water, clearance is measured to the sea surface; USGS 3DEP values below 0 m (bay floor in some bays, or dry land) count as received unless water_surface_m sets a water level. Buildings and vegetation count only where the source captures them. Ridges narrower than the spacing can be missed. For terrain along the line use elevation_get_profile.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  auth: ['tool:elevation_check_line_of_sight:read'],
  input: z.object({
    observer: PointSchema.describe('Observer location as {lat, lon} in decimal degrees (WGS84).'),
    target: PointSchema.describe('Target location as {lat, lon} in decimal degrees (WGS84).'),
    observer_height_m: sightlineNumber(
      z.number().min(0).max(MAX_HEIGHT_M).default(1.7),
      'observer_height_m',
    ).describe(
      'Observer eye or antenna height above ground, meters (default 1.7, standing eye height).',
    ),
    target_height_m: sightlineNumber(
      z.number().min(0).max(MAX_HEIGHT_M).default(0),
      'target_height_m',
    ).describe(
      'Target height above ground, meters (default 0, the ground itself). Set it for a tower, building top, or second antenna.',
    ),
    earth_model: z
      .preprocess(normalizeEarthModel, z.enum(EARTH_MODELS).default('optical'))
      .describe(
        'Earth model: flat ignores curvature; geometric applies curvature without refraction; optical applies standard visible-light refraction (coefficient 0.13, default); radio applies the standard 4/3-earth radio refraction (coefficient 0.25).',
      ),
    samples: sampleCountInput(3, 'elevation_check_line_of_sight').describe(
      'Total samples including both original endpoints (3–250, default 100). Samples inside the window are evenly spaced.',
    ),
    window_m: blankAsUnset(
      z.preprocess(
        (value) =>
          typeof value === 'object' &&
          value !== null &&
          'start_m' in value &&
          value.start_m === '' &&
          'end_m' in value &&
          value.end_m === ''
            ? undefined
            : value,
        WindowSchema.optional(),
      ),
    ).describe(
      'Evaluate only this range on the original sightline, 0 ≤ start_m < end_m ≤ distance_m. Each endpoint outside the window costs one sample. Use at least 4 samples if both are outside.',
    ),
    water_surface_m: sightlineNumber(
      z.number().min(-500).max(9_000).optional(),
      'water_surface_m',
    ).describe(
      "Water level in meters (-500 to 9,000). When set, each sample's surface, endpoints included, is the higher of its elevation and this level, replacing the default that lifts only Mapzen sea-floor values to 0 m. Requires a vertical reference compatible with the sampled terrain; choosing zero or source opentopodata alone does not establish compatibility. No datum conversion is performed.",
    ),
    frequency_mhz: sightlineNumber(
      z.number().min(30).max(300_000).optional(),
      'frequency_mhz',
    ).describe(
      'Radio frequency in MHz (30–300,000; 5800 for 5.8 GHz). When set, the result adds first Fresnel zone clearance against the 60% free-space bar; pair it with earth_model radio.',
    ),
    include_rasters: includeRastersInput('elevation_check_line_of_sight'),
    source: SourceSchema,
  }),
  output: z.object({
    verdict: z
      .enum(['clear', 'blocked', 'indeterminate'])
      .describe(
        'blocked when terrain reaches the sightline at any sample; clear when every sample between the endpoints has data and lies below it; indeterminate when samples without data leave the line unconfirmed.',
      ),
    distance_m: z.number().describe('Great-circle distance from observer to target, meters.'),
    window_m: WindowSchema.optional().describe(
      'Requested bounds. Only interior samples in this window contribute to verdicts, obstructions, clearance and required heights.',
    ),
    required_heights: z
      .object({
        observer_height_m: z
          .number()
          .describe('Observer height for strictly positive terrain clearance.'),
        target_height_m: z
          .number()
          .describe('Target height for strictly positive terrain clearance.'),
        fresnel_observer_height_m: z
          .number()
          .optional()
          .describe('Observer height for at least 60% first Fresnel clearance with frequency_mhz.'),
        fresnel_target_height_m: z
          .number()
          .optional()
          .describe('Target height for at least 60% first Fresnel clearance with frequency_mhz.'),
      })
      .optional()
      .describe(
        'Smallest passing heights in 0.01 m steps above each modeled surface, holding the opposite end fixed. Only known interior samples count. Absent if none have data.',
      ),
    observer: EndpointSchema.describe(
      "The observer's end of the sightline, in decimal degrees and meters. Ground elevation is as the dataset reports it; surface is the higher of the ground and water_surface_m when set, otherwise the ground, or 0 where a Mapzen value below 0 marks open water; sightline = surface + height. resolution_m is absent for mapzen.",
    ),
    target: EndpointSchema.describe("The target's end of the sightline; fields as on observer."),
    min_clearance_m: z
      .number()
      .optional()
      .describe(
        'Smallest clearance over samples between the endpoints, meters (negative means terrain above the sightline). Absent when none of them has data.',
      ),
    min_clearance_ft: z
      .number()
      .optional()
      .describe('Smallest clearance in international feet. Absent with min_clearance_m.'),
    limiting_point: TerrainPointSchema.optional().describe(
      'The sample between the endpoints with the smallest clearance (first on ties); absent when none of them has data. Units, surface, and resolution_m as on observer, with terrain in place of its ground; bulge is the rise of the curved surface above the straight observer-target chord (0 for flat); clearance = sightline − (surface + bulge), and 0 or below means blocked.',
    ),
    first_obstruction: TerrainPointSchema.optional().describe(
      'The obstructing sample nearest the observer; present only when the verdict is blocked. Fields as on limiting_point.',
    ),
    obstructed_samples: z
      .number()
      .int()
      .describe('Samples between the endpoints with clearance 0 or below.'),
    fresnel: z
      .object({
        frequency_mhz: z.number().describe('Frequency evaluated.'),
        verdict: z
          .enum(FRESNEL_VERDICTS)
          .describe(
            'sufficient when every sample between the endpoints has data and clears at least 0.6 of the zone radius; insufficient when any sample with data clears less, terrain blocking the line included; indeterminate when samples without data leave it unconfirmed.',
          ),
        min_clearance_ratio: z
          .number()
          .optional()
          .describe(
            'Smallest clearance_m / zone radius over samples between the endpoints. Absent when none of them has data.',
          ),
        limiting_point: TerrainPointSchema.extend({
          fresnel_radius_m: z.number().describe('Zone radius.'),
        })
          .optional()
          .describe(
            'The sample with the smallest ratio (first on ties), often not limiting_point; absent with min_clearance_ratio. Fields as on limiting_point, plus the zone radius there.',
          ),
      })
      .optional()
      .describe(
        'First Fresnel zone clearance; present only when frequency_mhz is set. Zone radius = √(λ·d₁·d₂/D) m, with λ = 299.792458 / frequency_mhz, d₁ and d₂ the distances to each end, and D the line length.',
      ),
    earth_model: z.enum(EARTH_MODELS).describe('The earth model applied.'),
    refraction_coefficient: z
      .number()
      .optional()
      .describe('Refraction coefficient applied. Absent for the flat model.'),
    effective_earth_radius_m: z
      .number()
      .optional()
      .describe(
        'Earth radius divided by (1 − refraction coefficient), meters. Absent for the flat model.',
      ),
    sample_interval_m: z
      .number()
      .describe(
        'Spacing in meters within the evaluated range, excluding gaps to outside endpoints.',
      ),
    samples: z.number().int().describe('Samples along the line, endpoints included.'),
    samples_with_data: z.number().int().describe('Samples with an elevation, endpoints included.'),
    missing_samples: z.number().int().describe('Samples no queried dataset answered.'),
    datasets_used: DatasetsUsedSchema,
    ...rasterFields,
    source_mode: z
      .enum(SOURCE_MODES)
      .describe('The source the call used (auto unless the caller chose one).'),
  }),
  enrichment: {
    vertical_reference: VerticalReferenceSchema,
    notice: z
      .string()
      .optional()
      .describe(
        'Guidance on window coverage, required heights above the input limit, clamped counts, spacing, missing data, thin margins, Fresnel clearance, dataset changes, water levels and USGS 3DEP values below 0 m.',
      ),
    attribution: z
      .string()
      .describe('Sources to credit for the returned values, one line per dataset that answered.'),
  },
  enrichmentTrailer: {
    attribution: { label: 'Sources' },
    vertical_reference: { label: 'Vertical reference' },
  },
  errors: [
    {
      reason: 'same_endpoints',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Observer and target are under 1 m apart.',
      recovery:
        'Observer and target are the same point or under 1 m apart. Move one so the two points are at least a meter apart, or use elevation_get_points for a single location.',
      severity: 'notice',
    },
    {
      reason: 'sightline_too_long',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Observer and target are more than 1,000 km apart.',
      recovery:
        'Observer and target are more than 1,000 km apart, past the longest sightline this tool evaluates. Re-call elevation_check_line_of_sight with points under 1,000 km apart, or call elevation_get_profile on the same two points for the terrain along a longer route.',
      severity: 'notice',
    },
    {
      reason: 'invalid_window',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The window is reversed, empty, beyond the target, too narrow for distinct samples or too close to an endpoint for centimeter precision, or both endpoints lie outside a three-sample window.',
      recovery:
        'Re-call elevation_check_line_of_sight with 0 ≤ start_m < end_m ≤ distance_m and at least 4 samples for an internal window. Widen very short windows or snap bounds near an endpoint to 0 or distance_m.',
      severity: 'notice',
    },
    {
      reason: 'endpoint_no_data',
      code: JsonRpcErrorCode.NotFound,
      when: "The observer's or target's own sample has no data, so its sightline height is unknown.",
      recovery:
        'The observer or target has no elevation data in any queried dataset. If the call used source usgs_3dep or opentopodata, re-call elevation_check_line_of_sight with source auto to query both providers; under auto, no dataset this server queries covers that endpoint, so check it with elevation_get_points to confirm.',
      severity: 'notice',
    },
    {
      reason: 'usgs_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'USGS 3DEP failed: a server error, rate limit, network error, or timeout that outlasted the retries (retryable), or a client error or unexpected status that retrying cannot fix (not retryable).',
      recovery:
        'USGS 3DEP did not answer or rejected the request. If the error is marked retryable, retry elevation_check_line_of_sight in a minute; either way, re-call it with source opentopodata to use SRTM and Mapzen data (about 30 m) instead.',
      thrownBy: 'service',
    },
    {
      reason: 'opentopodata_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'Open Topo Data failed: a server error, network error, timeout, or unreadable response that outlasted the retries (retryable), or an unexpected status that retrying cannot fix (not retryable).',
      recovery:
        'Open Topo Data did not answer or rejected the request. If the error is marked retryable, retry elevation_check_line_of_sight in a minute; either way, re-call it with source usgs_3dep when both points lie inside USGS 3DEP coverage.',
      thrownBy: 'service',
    },
    {
      reason: 'opentopodata_rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      when: 'Open Topo Data kept answering HTTP 429 through the retries, or asked for a wait over 8 s.',
      recovery:
        "Open Topo Data is refusing this server's requests as rate limited. The public instance allows 1 request per second and 1,000 per day per network address, shared with any other client at that address; a self-hosted instance sets its own limits. Retry elevation_check_line_of_sight in a few minutes, or re-call it with source usgs_3dep for lines inside USGS 3DEP coverage.",
      retryable: true,
      severity: 'warning',
      thrownBy: 'service',
    },
    {
      reason: 'opentopodata_daily_limit',
      code: JsonRpcErrorCode.RateLimited,
      when: 'Only on the public Open Topo Data instance: this server has sent it 1,000 requests in the trailing 24 hours, so no request was sent.',
      recovery:
        "This server has used the public Open Topo Data instance's 1,000 requests for the past 24 hours; capacity returns as those requests age out (see retryAfter). Re-call elevation_check_line_of_sight with source usgs_3dep for lines inside USGS 3DEP coverage, or ask the server operator to set OPENTOPODATA_BASE_URL to a self-hosted Open Topo Data instance.",
      retryable: false,
      severity: 'warning',
      thrownBy: 'service',
    },
    {
      reason: 'opentopodata_config_rejected',
      code: JsonRpcErrorCode.ConfigurationError,
      when: 'The Open Topo Data instance answered 401, 403, or 404, a redirect from a self-hosted instance, a 400 naming a dataset it lacks or a location limit below 100, or a 200 naming a dataset this server did not request.',
      recovery:
        "The Open Topo Data instance at OPENTOPODATA_BASE_URL cannot serve this server's requests (a wrong or redirecting URL, a missing or misconfigured srtm30m or mapzen dataset, or a per-request location limit under 100), which the server operator must fix. Meanwhile re-call elevation_check_line_of_sight with source usgs_3dep for lines inside USGS 3DEP coverage.",
      retryable: false,
      thrownBy: 'service',
    },
    {
      reason: 'sampling_deadline_exceeded',
      code: JsonRpcErrorCode.Timeout,
      when: "The call's 45 s sampling budget ran out, or its individual USGS 3DEP lookups could not fit within the remaining budget alongside queued lookups. When data.retryAfter is present, it gives the seconds until the queued lookups drain.",
      recovery:
        'If the budget ran out waiting on USGS 3DEP, re-call elevation_check_line_of_sight with fewer samples, or retry after the indicated number of seconds when the error carries retryAfter. If it ran out waiting on Open Topo Data, retry in a minute or re-call with source usgs_3dep for a line inside USGS 3DEP coverage.',
      thrownBy: 'service',
    },
  ],

  async handler(input, ctx) {
    const { count, notice: clampNotice } = clampSampleCount(
      input.samples,
      'elevation_check_line_of_sight',
      ctx,
    );
    const line = sampleSightline(input.observer, input.target, count, input.window_m);
    if (line.kind === 'degenerate') {
      throw ctx.fail(
        'same_endpoints',
        `Observer and target are ${roundTo(line.total_distance_m, 2)} m apart; a sightline needs at least 1 m.`,
        { distance_m: roundTo(line.total_distance_m, 2) },
      );
    }
    if (line.kind === 'antipodal' || line.total_distance_m > MAX_SIGHTLINE_LENGTH_M) {
      throw ctx.fail(
        'sightline_too_long',
        `Observer and target are ${roundTo(line.total_distance_m / 1_000, 3)} km apart; a sightline can be at most 1,000 km.`,
        { distance_m: roundTo(line.total_distance_m, 1) },
      );
    }

    if (line.kind === 'invalid_window') {
      throw ctx.fail(
        'invalid_window',
        `Cannot place ${count} samples including the window bounds and both endpoints on a ${roundTo(line.total_distance_m, 1)} m sightline.`,
      );
    }
    const { partial } = line;
    const fine = line.sample_interval_m < 0.1;
    const exactPositions = partial || fine;
    const sampled = await getElevationSampler().sample(line.samples, input.source, ctx, 'computed');
    ctx.enrich({
      attribution: attributionFor(sampled),
      vertical_reference: verticalReferenceFor(sampled, getElevationSampler().publicOpenTopoData),
    });

    const los = lineOfSight({
      distance_m: line.total_distance_m,
      earth_model: input.earth_model,
      observer_height_m: input.observer_height_m,
      target_height_m: input.target_height_m,
      water_surface_m: input.water_surface_m,
      samples: sampled.map((sample, index) =>
        toSightlineSample(sample, (line.samples[index] as PathSample).distance_m),
      ),
    });
    if (los.kind === 'endpoint_no_data') {
      const which =
        los.observer_missing && los.target_missing
          ? 'Neither the observer nor the target has'
          : los.observer_missing
            ? 'The observer has no'
            : 'The target has no';
      throw ctx.fail(
        'endpoint_no_data',
        `${which} elevation data in any queried dataset (source: ${input.source}), so the sightline height there is unknown.`,
        { observer_missing: los.observer_missing, target_missing: los.target_missing },
      );
    }

    const kappa = refractionCoefficient(input.earth_model);
    const radius = effectiveEarthRadius(input.earth_model);
    const fresnel =
      input.frequency_mhz === undefined
        ? undefined
        : toFresnelResult(
            fresnelClearance({
              clearances: los.clearances,
              distance_m: line.total_distance_m,
              frequency_mhz: input.frequency_mhz,
              missing_interior: los.missing_interior,
            }),
            input.frequency_mhz,
            exactPositions,
          );
    const heights = requiredHeights(los, line.total_distance_m, input.frequency_mhz);
    const { datasets_used, resolution_m_range } = summarizeProvenance(sampled);
    const rasterSummary = summarizeRasters(sampled, input.include_rasters);
    const result = {
      ...rasterSummary.fields,
      verdict: los.verdict,
      // The displayed endpoint must remain a valid window bound.
      distance_m: fine && !partial ? line.total_distance_m : roundTo(line.total_distance_m, 1),
      ...(input.window_m && { window_m: input.window_m }),
      ...(heights && { required_heights: heights }),
      observer: toEndpointResult(los.observer, input.observer_height_m),
      target: toEndpointResult(los.target, input.target_height_m),
      ...(los.limiting && {
        min_clearance_m: roundKeepingSide(los.limiting.clearance_m, 2, 0, 'above'),
        min_clearance_ft: roundKeepingSide(
          los.limiting.clearance_m / METERS_PER_FOOT,
          1,
          0,
          'above',
        ),
        limiting_point: toTerrainPoint(los.limiting, exactPositions),
      }),
      ...(los.first_obstruction && {
        first_obstruction: toTerrainPoint(los.first_obstruction, exactPositions),
      }),
      obstructed_samples: los.obstructed_samples,
      ...(fresnel && { fresnel }),
      earth_model: input.earth_model,
      ...(kappa !== undefined && { refraction_coefficient: kappa }),
      ...(radius !== undefined && { effective_earth_radius_m: roundTo(radius, 1) }),
      sample_interval_m: reportMeters(line.sample_interval_m, exactPositions),
      samples: sampled.length,
      samples_with_data: sampled.length - los.missing_interior,
      missing_samples: los.missing_interior,
      datasets_used,
      source_mode: input.source,
    };

    const fragments: string[] = clampNotice ? [clampNotice] : [];
    if (partial)
      fragments.push(
        'Terrain outside the window was not evaluated. Verdicts and required heights apply only within the window.',
      );
    if (
      partial &&
      sampled.some(
        (sample, i) => sample.lat === sampled[i - 1]?.lat && sample.lon === sampled[i - 1]?.lon,
      )
    ) {
      fragments.push(
        'Some samples round to the same coordinates at six decimal places and share an elevation lookup.',
      );
    }
    if (heights) {
      const over = Object.entries(heights)
        .filter(([, height]) => height > MAX_HEIGHT_M)
        .map(([field]) => field);
      if (over.length)
        fragments.push(
          `Required heights above the ${MAX_HEIGHT_M} m input limit: ${over.join(', ')}.`,
        );
    }
    const spacing = result.sample_interval_m;
    const finestResolution = resolution_m_range?.min_m;
    if (
      los.verdict !== 'blocked' &&
      finestResolution !== undefined &&
      spacing > 30 &&
      spacing > 20 * finestResolution
    ) {
      const risk = `Samples are ${spacing} m apart${partial ? ' within the window' : ''} against a ${finestResolution} m source; a ridge can fall between samples.`;
      fragments.push(
        count < MAX_SAMPLES
          ? `${risk} To check more densely, increase samples up to ${MAX_SAMPLES}.`
          : `${risk} At the ${MAX_SAMPLES}-sample cap, the terrain verdict applies at the sampled points. Use a narrower window_m for finer spacing.`,
      );
    }
    if (los.verdict === 'blocked' && los.missing_interior > 0) {
      fragments.push(
        `${countOf(los.missing_interior, 'interior sample')} ${agree(los.missing_interior, 'has', 'have')} no data.`,
      );
    }
    if (los.verdict === 'indeterminate') {
      const reroute =
        input.source === 'auto'
          ? ''
          : ', or re-call elevation_check_line_of_sight with source auto to query both providers';
      const gap = partial
        ? 'check coverage within the window with elevation_get_points'
        : 'check the gap with elevation_get_profile on the same two points';
      fragments.push(
        `${countOf(los.missing_interior, 'interior sample')} ${agree(los.missing_interior, 'has', 'have')} no data and no sample with data blocks the line, so the sightline cannot be confirmed clear; ${gap}${reroute}.`,
      );
    }
    if (heights && los.missing_interior)
      fragments.push('Required heights cover only samples with data.');
    if (los.verdict === 'clear' && los.limiting && los.limiting.clearance_m < THIN_MARGIN_M) {
      fragments.push(
        `Minimum clearance is under ${THIN_MARGIN_M} m at ${result.limiting_point?.distance_from_observer_m} m from the observer; DEM vertical error, vegetation, and structures can close a margin that small.`,
      );
    }
    if (los.verdict === 'clear' && fresnel?.verdict === 'insufficient' && fresnel.limiting_point) {
      fragments.push(
        `The sightline clears the terrain but not 60% of the first Fresnel zone at ${fresnel.frequency_mhz} MHz: at ${fresnel.limiting_point.distance_from_observer_m} m from the observer it clears ${fresnel.min_clearance_ratio} of the zone's ${fresnel.limiting_point.fresnel_radius_m} m radius, so expect diffraction loss.`,
      );
    }
    const { usgs, openTopoData } = providerSplit(result.datasets_used);
    if (usgs > 0 && openTopoData > 0) {
      fragments.push(
        `The line crosses the USGS 3DEP coverage edge (${countOf(usgs, 'sample')} from USGS 3DEP, ${openTopoData} from Open Topo Data); clearances compare terrain of different resolution and surface model.`,
      );
    }
    const raised = los.sea_surface_samples;
    if (raised > 0) {
      const samplesLie = `${countOf(raised, 'sample')} ${agree(raised, 'lies', 'lie')}`;
      fragments.push(
        input.water_surface_m === undefined
          ? `${samplesLie} over open water, where Mapzen reports sea-floor depth, so clearance there is measured to the sea surface at 0 m.`
          : `${samplesLie} below the ${input.water_surface_m} m water surface set by water_surface_m, so clearance there is measured to it.`,
      );
    }
    const belowZero = los.usgs_below_zero_samples;
    if (input.water_surface_m === undefined && belowZero > 0) {
      fragments.push(
        `${countOf(belowZero, 'USGS 3DEP sample')} ${agree(belowZero, 'lies', 'lie')} below 0 m and ${agree(belowZero, 'is', 'are')} measured as received: bay-floor bathymetry where 3DEP carries it, or land or water below sea level. If the line crosses water, re-call elevation_check_line_of_sight with water_surface_m set to the water level.`,
      );
    }
    if (rasterSummary.notice) fragments.push(rasterSummary.notice);
    if (fragments.length > 0) ctx.enrich.notice(fragments.join(' '));

    return result;
  },

  format: (result) => {
    const describeEndpoint = (label: string, endpoint: z.infer<typeof EndpointSchema>) =>
      `- **${label}:** ${endpoint.lat}, ${endpoint.lon}; ground ${endpoint.ground_elevation_m} m, surface ${endpoint.surface_elevation_m} m, height ${endpoint.height_above_ground_m} m above it, sightline ${endpoint.sightline_elevation_m} m (${endpoint.dataset}, resolution ${endpoint.resolution_m === undefined ? 'varies' : `${endpoint.resolution_m} m`})`;
    const describePoint = (label: string, point: TerrainPoint, extra = '') =>
      `- **${label}:** ${point.lat}, ${point.lon} at ${point.distance_from_observer_m} m from the observer; terrain ${point.terrain_elevation_m} m, surface ${point.surface_elevation_m} m, curvature bulge ${point.curvature_bulge_m} m, sightline ${point.sightline_elevation_m} m, clearance ${point.clearance_m} m${extra} (${point.dataset}, resolution ${point.resolution_m === undefined ? 'varies' : `${point.resolution_m} m`})`;

    const lines = [
      `## Line of sight: ${result.verdict}${result.window_m ? ` (window ${result.window_m.start_m} to ${result.window_m.end_m} m from the observer)` : ''}`,
      '',
      describeEndpoint('Observer', result.observer),
      describeEndpoint('Target', result.target),
      `- **Distance:** ${formatLength(result.distance_m)}`,
      result.min_clearance_m === undefined
        ? '- **Minimum clearance:** not measured (no sample between the endpoints has data)'
        : `- **Minimum clearance:** ${result.min_clearance_m} m (${result.min_clearance_ft} ft)`,
    ];
    if (result.limiting_point) lines.push(describePoint('Limiting point', result.limiting_point));
    if (result.first_obstruction) {
      lines.push(describePoint('First obstruction', result.first_obstruction));
    }
    lines.push(`- **Obstructed samples:** ${result.obstructed_samples}`);
    const heights = result.required_heights;
    if (heights) {
      lines.push(
        `- **Required heights** above each surface at samples with data, holding the other end fixed: observer ${heights.observer_height_m} m, target ${heights.target_height_m} m.`,
      );
      if (heights.fresnel_observer_height_m !== undefined)
        lines.push(
          `- **Required for 60% Fresnel clearance:** observer ${heights.fresnel_observer_height_m} m, target ${heights.fresnel_target_height_m} m.`,
        );
    }
    const { fresnel } = result;
    if (fresnel) {
      lines.push(
        `- **Fresnel zone at ${fresnel.frequency_mhz} MHz:** ${fresnel.verdict} against the 60% free-space bar; ${
          fresnel.min_clearance_ratio === undefined
            ? 'clearance ratio not measured (no sample between the endpoints has data)'
            : `minimum clearance ratio ${fresnel.min_clearance_ratio}`
        }`,
      );
      if (fresnel.limiting_point) {
        lines.push(
          describePoint(
            'Fresnel limiting point',
            fresnel.limiting_point,
            `, first Fresnel zone radius ${fresnel.limiting_point.fresnel_radius_m} m`,
          ),
        );
      }
    }
    lines.push(
      `- **Earth model:** ${result.earth_model}${
        result.refraction_coefficient === undefined
          ? ' (no curvature)'
          : ` (refraction coefficient ${result.refraction_coefficient}, effective earth radius ${result.effective_earth_radius_m ?? 'n/a'} m)`
      }`,
      `- **Sampling:** ${result.samples} samples, ${result.sample_interval_m} m apart${result.window_m ? ' within the window' : ''}; ${result.samples_with_data} with data, ${result.missing_samples} missing`,
      `- **Datasets:** ${formatDatasetsUsed(result.datasets_used)} (source: ${result.source_mode})`,
      ...formatRasters(result),
    );
    return [{ type: 'text', text: lines.join('\n') }];
  },
});

/** A sampler result as a sightline sample: elevation and dataset travel together. */
function toSightlineSample(sample: Sample, distance_m: number): SightlineSample {
  const base = {
    lat: sample.lat,
    lon: sample.lon,
    distance_m,
    ...(sample.resolution_m !== undefined && { resolution_m: sample.resolution_m }),
  };
  return sample.elevation_m !== undefined && sample.dataset !== undefined
    ? { ...base, elevation_m: sample.elevation_m, dataset: sample.dataset }
    : base;
}

function toEndpointResult(endpoint: SightlineEndpoint, height_m: number) {
  return {
    lat: endpoint.lat,
    lon: endpoint.lon,
    ground_elevation_m: endpoint.ground_elevation_m,
    surface_elevation_m: endpoint.surface_elevation_m,
    height_above_ground_m: height_m,
    sightline_elevation_m: roundTo(endpoint.sightline_elevation_m, 2),
    dataset: endpoint.dataset,
    ...(endpoint.resolution_m !== undefined && { resolution_m: endpoint.resolution_m }),
  };
}

/**
 * `value` rounded to `decimals` for display, except that a value strictly on
 * `side` of a verdict's `bar` never rounds onto or past it: it shows at least
 * one step beyond the bar on that side. `side` is the side the bar itself does
 * not belong to: above for the 0 m clearance bar (0 is blocked), below for the
 * Fresnel ratio bar (the bar is sufficient). Values on the bar's own side round
 * as usual.
 */
function roundKeepingSide(
  value: number,
  decimals: number,
  bar: number,
  side: 'above' | 'below',
): number {
  const rounded = roundTo(value, decimals);
  const step = 10 ** -decimals;
  if (side === 'above' && value > bar) return Math.max(rounded, roundTo(bar + step, decimals));
  if (side === 'below' && value < bar) return Math.min(rounded, roundTo(bar - step, decimals));
  return rounded;
}

/** The output's `fresnel` object: ratio and radius to 2 decimals, the verdict from unrounded ratios. */
function toFresnelResult(
  fresnel: FresnelClearance,
  frequency_mhz: number,
  exactPositions: boolean,
) {
  return {
    frequency_mhz,
    verdict: fresnel.verdict,
    ...(fresnel.limiting && {
      min_clearance_ratio: roundKeepingSide(
        fresnel.limiting.clearance_ratio,
        2,
        FRESNEL_CLEARANCE_FRACTION,
        'below',
      ),
      limiting_point: {
        ...toTerrainPoint(fresnel.limiting, exactPositions),
        fresnel_radius_m:
          roundTo(fresnel.limiting.fresnel_radius_m, 2) || fresnel.limiting.fresnel_radius_m,
      },
    }),
  };
}

function toTerrainPoint(point: ClearancePoint, exactPositions: boolean): TerrainPoint {
  return {
    lat: point.lat,
    lon: point.lon,
    distance_from_observer_m: exactPositions ? point.distance_m : roundTo(point.distance_m, 1),
    terrain_elevation_m: point.terrain_elevation_m,
    surface_elevation_m: point.surface_elevation_m,
    curvature_bulge_m: roundTo(point.curvature_bulge_m, 2),
    sightline_elevation_m: roundTo(point.sightline_elevation_m, 2),
    clearance_m: roundKeepingSide(point.clearance_m, 2, 0, 'above'),
    dataset: point.dataset,
    ...(point.resolution_m !== undefined && { resolution_m: point.resolution_m }),
  };
}
