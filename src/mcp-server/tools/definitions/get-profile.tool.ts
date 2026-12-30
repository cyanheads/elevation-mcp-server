/**
 * @fileoverview `elevation_get_profile`: samples terrain along a route and
 * summarizes distance, ascent, descent, elevation range, grades, and optional legs.
 * @module mcp-server/tools/definitions/get-profile
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  agree,
  countOf,
  formatLength,
  reportMeters,
  signed,
} from '@/mcp-server/tools/shared/format.js';
import {
  blankAsUnset,
  boundedArray,
  includeRastersInput,
  PointSchema,
  SourceSchema,
} from '@/mcp-server/tools/shared/inputs.js';
import {
  DatasetsUsedSchema,
  formatDatasetsUsed,
  formatResolutionRange,
  providerSplit,
  ResolutionRangeSchema,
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
  type PathResampling,
  type PathSample,
  profileStats,
  resamplePath,
} from '@/services/elevation/geometry.js';
import {
  DATASETS,
  type Sample,
  SOURCE_MODES,
  type SourceMode,
} from '@/services/elevation/types.js';
import { metersToFeet, roundTo } from '@/services/elevation/units.js';

const ProfileSampleSchema = z
  .object({
    vertex_index: z
      .number()
      .int()
      .optional()
      .describe(
        'Zero-based path index when this sample is a vertex. Consecutive duplicates use the first index.',
      ),
    distance_m: z
      .number()
      .describe('Cumulative distance along the route from the first vertex, meters.'),
    lat: z.number().describe('Sample latitude, decimal degrees.'),
    lon: z.number().describe('Sample longitude, decimal degrees.'),
    elevation_m: z
      .number()
      .optional()
      .describe('Terrain elevation in meters. Absent when no queried dataset had data.'),
    grade_pct: z
      .number()
      .optional()
      .describe(
        'Grade in percent from the previous sample with data to this one (negative downhill). Absent on the first sample with data and on samples without data.',
      ),
    dataset: z
      .enum(DATASETS)
      .optional()
      .describe('Dataset that answered this sample. Absent when no dataset had data.'),
    resolution_m: z
      .number()
      .optional()
      .describe(
        'Approximate ground spacing of the answering raster, meters. Absent without data and for mapzen.',
      ),
  })
  .describe('One sample along the route, in route order.');

const RoutePointSchema = z
  .object({
    lat: z.number().describe('Latitude, decimal degrees.'),
    lon: z.number().describe('Longitude, decimal degrees.'),
    distance_m: z.number().describe('Distance along the route from the first vertex, meters.'),
    elevation_m: z.number().describe('Elevation in meters.'),
  })
  .describe('A sample along the route.');

type ProfileSample = z.infer<typeof ProfileSampleSchema>;

/** A sampled location with its distance along the route. */
type LocatedSample = Sample & PathSample;

/** Narrows a located sample to one with an elevation. */
const withElevation = (sample: LocatedSample | undefined) =>
  sample?.elevation_m === undefined ? undefined : { ...sample, elevation_m: sample.elevation_m };

export const getProfileTool = tool('elevation_get_profile', {
  title: 'Get Route Elevation Profile',
  description:
    "Sample terrain along a route of 2–1,000 vertices. Returns distance, cumulative ascent and descent, start, end, minimum and maximum elevation, extreme grades and each sample's dataset unless include_samples is false. Use leg_breaks for totals between waypoints. Sampling favors route vertices while keeping gaps within half to twice the mean interval. Denser sampling captures more small climbs down to the source's resolution. Over open water, Mapzen samples are sea-floor depths.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  auth: ['tool:elevation_get_profile:read'],
  input: z
    .object({
      path: boundedArray(PointSchema, 2, 1_000).describe(
        'Route vertices in travel order, 2–1,000 {lat, lon} objects in decimal degrees (WGS84). Consecutive duplicate vertices are ignored. Antipodal retained segments require an intermediate waypoint, even with endpoint-only sampling; errors identify zero-based submitted vertex indices.',
      ),
      samples: sampleCountInput(2, 'elevation_get_profile').describe(
        'Number of samples along the route, endpoints included (2–250, default 100). More samples catch more relief and take longer. For a large count where only the summary matters, set include_samples to false.',
      ),
      leg_breaks: blankAsUnset(
        z
          .array(
            z.number().meta({ type: 'integer', minimum: 0 }).describe('Zero-based path index.'),
          )
          .optional(),
      ).describe(
        'Optional path indices to prioritize and split the route into legs, in travel order. Endpoints and repeated breaks are ignored. Unsampled breaks merge adjacent legs.',
      ),
      include_samples: blankAsUnset(z.boolean().default(true), {
        kind: 'boolean',
        tool: 'elevation_get_profile',
        field: 'include_samples',
      }).describe(
        'Return the per-sample profile (default true). false omits samples and the sample table; the summary, spacing, coverage counts, datasets, notices, and attribution are unchanged, still computed from every sample.',
      ),
      include_rasters: includeRastersInput('elevation_get_profile'),
      source: SourceSchema,
    })
    .superRefine(({ path, leg_breaks }, ctx) => {
      const invalid = leg_breaks?.findIndex(
        (i) => !Number.isInteger(i) || i < 0 || i >= path.length,
      );
      if (invalid !== undefined && invalid >= 0)
        ctx.addIssue({
          code: 'custom',
          path: ['leg_breaks', invalid],
          message: `Use integer indices from 0 to ${path.length - 1} in the submitted path.`,
        });
    }),
  output: z.object({
    legs: z
      .array(
        z
          .object({
            from_vertex: z
              .number()
              .int()
              .describe('Zero-based submitted path index at the start of this leg.'),
            to_vertex: z
              .number()
              .int()
              .describe('Zero-based submitted path index at the end of this leg.'),
            distance_m: z.number().describe('Length along the route, meters.'),
            missing_samples: z
              .number()
              .int()
              .describe('Samples without data. Shared boundaries count toward the ending leg.'),
            ascent_m: z
              .number()
              .optional()
              .describe('Climb in meters. Absent without a measured pair ending in this leg.'),
            descent_m: z
              .number()
              .optional()
              .describe(
                'Drop in meters, reported positive. Absent without a measured pair ending in this leg.',
              ),
          })
          .describe(
            'One route leg. Each elevation change counts where the later sample falls, even across gaps.',
          ),
      )
      .optional()
      .describe(
        'Legs in travel order when at least one interior break was requested, even with include_samples false.',
      ),
    samples: z
      .array(ProfileSampleSchema)
      .optional()
      .describe(
        'Every sample in route order, endpoints included. Absent when include_samples is false.',
      ),
    summary: z
      .object({
        total_distance_m: z
          .number()
          .describe('Route length along its great-circle segments, meters.'),
        start_elevation_m: z.number().describe('Elevation of the first sample with data, meters.'),
        end_elevation_m: z.number().describe('Elevation of the last sample with data, meters.'),
        net_change_m: z.number().describe('End minus start elevation, meters.'),
        ascent_m: z.number().describe('Cumulative climb between samples with data, meters.'),
        descent_m: z
          .number()
          .describe('Cumulative drop between samples with data, meters, reported positive.'),
        ascent_ft: z.number().describe('Cumulative climb, international feet.'),
        descent_ft: z.number().describe('Cumulative drop, international feet, reported positive.'),
        min_elevation_m: z.number().describe('Lowest sampled elevation, meters.'),
        max_elevation_m: z.number().describe('Highest sampled elevation, meters.'),
        min_elevation_ft: z.number().describe('Lowest sampled elevation, international feet.'),
        max_elevation_ft: z.number().describe('Highest sampled elevation, international feet.'),
        highest_point: RoutePointSchema.describe('The highest sample (first occurrence on ties).'),
        lowest_point: RoutePointSchema.describe('The lowest sample (first occurrence on ties).'),
        max_grade_pct: z
          .number()
          .optional()
          .describe(
            'Largest grade in percent: the steepest climb, or the gentlest descent (negative) on a route that only descends. Absent with fewer than 2 samples with data.',
          ),
        max_grade_distance_m: z
          .number()
          .optional()
          .describe(
            'Distance along the route of the sample max_grade_pct leads to (first on ties), meters; the grade runs from the previous sample with data. Present with max_grade_pct.',
          ),
        min_grade_pct: z
          .number()
          .optional()
          .describe(
            'Smallest grade in percent: the steepest descent (negative), or the gentlest climb on a route that only climbs. Absent with fewer than 2 samples with data.',
          ),
        min_grade_distance_m: z
          .number()
          .optional()
          .describe(
            'Distance along the route of the sample min_grade_pct leads to (first on ties), meters; the grade runs from the previous sample with data. Present with min_grade_pct.',
          ),
      })
      .describe('Route statistics over the samples with data, bridging samples without data.'),
    sample_interval_m: z
      .number()
      .describe('Mean interval in meters, route length / (samples − 1). Individual gaps can vary.'),
    vertices: z.number().int().describe('Route vertices after dropping consecutive duplicates.'),
    samples_with_data: z.number().int().describe('Samples with an elevation.'),
    missing_samples: z.number().int().describe('Samples no queried dataset answered.'),
    datasets_used: DatasetsUsedSchema,
    ...rasterFields,
    resolution_m_range: ResolutionRangeSchema.optional(),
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
        'Guidance on clamped counts, skipped vertices, merged legs, samples without data, routes crossing the USGS 3DEP coverage edge, Mapzen sea-floor values, and sample spacing against the source resolution.',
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
      reason: 'antipodal_path',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A retained path segment has antipodal endpoints after dropping consecutive duplicates, so its shorter arc is ambiguous.',
      recovery:
        'Re-call elevation_get_profile with an intermediate waypoint between the identified path vertices to choose the intended route.',
      severity: 'notice',
    },
    {
      reason: 'degenerate_path',
      code: JsonRpcErrorCode.ValidationError,
      when: 'After dropping consecutive duplicate vertices, fewer than 2 vertices remain, or the route is under 1 m long.',
      recovery:
        'The path has no usable length because its vertices are the same point or under 1 m apart. Supply vertices spanning at least 1 m, or use elevation_get_points for a single location.',
      severity: 'notice',
    },
    {
      reason: 'no_coverage',
      code: JsonRpcErrorCode.NotFound,
      when: 'No sample along the route returned an elevation.',
      recovery:
        'No sample along the route returned an elevation. If the call used source usgs_3dep or opentopodata, re-call elevation_get_profile with source auto to query both providers; under auto, no dataset this server queries covers the route, so check one vertex with elevation_get_points to confirm.',
      severity: 'notice',
    },
    {
      reason: 'usgs_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'USGS 3DEP failed: a server error, rate limit, network error, or timeout that outlasted the retries (retryable), or a client error or unexpected status that retrying cannot fix (not retryable).',
      recovery:
        'USGS 3DEP did not answer or rejected the request. If the error is marked retryable, retry elevation_get_profile in a minute; either way, re-call it with source opentopodata to use SRTM and Mapzen data (about 30 m) instead.',
      thrownBy: 'service',
    },
    {
      reason: 'opentopodata_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'Open Topo Data failed: a server error, network error, timeout, or unreadable response that outlasted the retries (retryable), or an unexpected status that retrying cannot fix (not retryable).',
      recovery:
        'Open Topo Data did not answer or rejected the request. If the error is marked retryable, retry elevation_get_profile in a minute; either way, re-call it with source usgs_3dep when the route lies inside USGS 3DEP coverage.',
      thrownBy: 'service',
    },
    {
      reason: 'opentopodata_rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      when: 'Open Topo Data kept answering HTTP 429 through the retries, or asked for a wait over 8 s.',
      recovery:
        "Open Topo Data is refusing this server's requests as rate limited. The public instance allows 1 request per second and 1,000 per day per network address, shared with any other client at that address; a self-hosted instance sets its own limits. Retry elevation_get_profile in a few minutes, or re-call it with source usgs_3dep for routes inside USGS 3DEP coverage.",
      retryable: true,
      severity: 'warning',
      thrownBy: 'service',
    },
    {
      reason: 'opentopodata_daily_limit',
      code: JsonRpcErrorCode.RateLimited,
      when: 'Only on the public Open Topo Data instance: this server has sent it 1,000 requests in the trailing 24 hours, so no request was sent.',
      recovery:
        "This server has used the public Open Topo Data instance's 1,000 requests for the past 24 hours; capacity returns as those requests age out (see retryAfter). Re-call elevation_get_profile with source usgs_3dep for routes inside USGS 3DEP coverage, or ask the server operator to set OPENTOPODATA_BASE_URL to a self-hosted Open Topo Data instance.",
      retryable: false,
      severity: 'warning',
      thrownBy: 'service',
    },
    {
      reason: 'opentopodata_config_rejected',
      code: JsonRpcErrorCode.ConfigurationError,
      when: 'The Open Topo Data instance answered 401, 403, or 404, a redirect from a self-hosted instance, a 400 naming a dataset it lacks or a location limit below 100, or a 200 naming a dataset this server did not request.',
      recovery:
        "The Open Topo Data instance at OPENTOPODATA_BASE_URL cannot serve this server's requests (a wrong or redirecting URL, a missing or misconfigured srtm30m or mapzen dataset, or a per-request location limit under 100), which the server operator must fix. Meanwhile re-call elevation_get_profile with source usgs_3dep for routes inside USGS 3DEP coverage.",
      retryable: false,
      thrownBy: 'service',
    },
    {
      reason: 'sampling_deadline_exceeded',
      code: JsonRpcErrorCode.Timeout,
      when: "The call's 45 s sampling budget ran out, or its individual USGS 3DEP lookups could not fit within the remaining budget alongside queued lookups. When data.retryAfter is present, it gives the seconds until the queued lookups drain.",
      recovery:
        'If the budget ran out waiting on USGS 3DEP, re-call elevation_get_profile with fewer samples or a shorter route, or retry after the indicated number of seconds when the error carries retryAfter. If it ran out waiting on Open Topo Data, retry in a minute or re-call with source usgs_3dep for a route inside USGS 3DEP coverage.',
      thrownBy: 'service',
    },
  ],

  async handler(input, ctx) {
    const { count, notice: clampNotice } = clampSampleCount(
      input.samples,
      'elevation_get_profile',
      ctx,
    );
    const route = resamplePath(input.path, count, input.leg_breaks);
    if (route.kind === 'antipodal') {
      throw ctx.fail(
        'antipodal_path',
        `Path vertices ${route.start_index} and ${route.end_index} are antipodal; add an intermediate waypoint.`,
        { start_index: route.start_index, end_index: route.end_index },
      );
    }
    if (route.kind === 'degenerate') {
      throw ctx.fail(
        'degenerate_path',
        `After dropping consecutive duplicate vertices the path has ${countOf(route.vertices, 'distinct vertex', 'distinct vertices')} and is ${roundTo(route.total_distance_m, 2)} m long; a profile needs at least 2 distinct vertices and 1 m of length.`,
        { vertices: route.vertices, total_distance_m: roundTo(route.total_distance_m, 2) },
      );
    }

    const sampled = await getElevationSampler().sample(
      route.samples,
      input.source,
      ctx,
      'computed',
    );
    ctx.enrich({
      attribution: attributionFor(sampled),
      vertical_reference: verticalReferenceFor(sampled, getElevationSampler().publicOpenTopoData),
    });

    // A waypoint can bring two samples closer than the mean interval.
    let fine = route.sample_interval_m < 0.1;
    const located: LocatedSample[] = route.samples.map((sample, index) => {
      const previous = route.samples[index - 1];
      if (route.variable_spacing && previous && sample.distance_m - previous.distance_m < 0.1)
        fine = true;
      return { ...sample, ...sampled[index] };
    });
    const stats = profileStats(located, route.leg_ends);
    const at = (index: number | undefined) =>
      index === undefined ? undefined : withElevation(located[index]);
    const first = at(stats.first_index);
    const last = at(stats.last_index);
    const highest = at(stats.highest_index);
    const lowest = at(stats.lowest_index);
    if (!first || !last || !highest || !lowest) {
      throw ctx.fail(
        'no_coverage',
        `None of the ${located.length} samples along the route returned an elevation (source: ${input.source}).`,
      );
    }

    const distance = (meters: number) => reportMeters(meters, fine);
    const toRoutePoint = (sample: LocatedSample & { elevation_m: number }) => ({
      lat: sample.lat,
      lon: sample.lon,
      distance_m: distance(sample.distance_m),
      elevation_m: sample.elevation_m,
    });
    const samples = located.map((sample, index): ProfileSample => {
      const grade = stats.grades_pct[index];
      return {
        ...(sample.vertex_index !== undefined && { vertex_index: sample.vertex_index }),
        distance_m: distance(sample.distance_m),
        lat: sample.lat,
        lon: sample.lon,
        ...(sample.elevation_m !== undefined && { elevation_m: sample.elevation_m }),
        ...(grade !== undefined && { grade_pct: roundTo(grade, 1) }),
        ...(sample.dataset !== undefined && { dataset: sample.dataset }),
        ...(sample.resolution_m !== undefined && { resolution_m: sample.resolution_m }),
      };
    });
    const ascent = roundTo(stats.ascent_m, 2);
    const descent = roundTo(stats.descent_m, 2);
    const samplesWithData = samples.filter((sample) => sample.elevation_m !== undefined).length;
    const provenance = summarizeProvenance(sampled);

    const rasterSummary = summarizeRasters(sampled, input.include_rasters);
    const result = {
      ...rasterSummary.fields,
      ...(input.include_samples && { samples }),
      ...(stats.legs && {
        legs: stats.legs.map((leg) => ({
          ...leg,
          distance_m: distance(leg.distance_m),
          ...(leg.ascent_m !== undefined && { ascent_m: roundTo(leg.ascent_m, 2) }),
          ...(leg.descent_m !== undefined && { descent_m: roundTo(leg.descent_m, 2) }),
        })),
      }),
      summary: {
        total_distance_m: distance(route.total_distance_m),
        start_elevation_m: first.elevation_m,
        end_elevation_m: last.elevation_m,
        net_change_m: roundTo(last.elevation_m - first.elevation_m, 2),
        ascent_m: ascent,
        descent_m: descent,
        ascent_ft: metersToFeet(ascent),
        descent_ft: metersToFeet(descent),
        min_elevation_m: lowest.elevation_m,
        max_elevation_m: highest.elevation_m,
        min_elevation_ft: metersToFeet(lowest.elevation_m),
        max_elevation_ft: metersToFeet(highest.elevation_m),
        highest_point: toRoutePoint(highest),
        lowest_point: toRoutePoint(lowest),
        ...(stats.max_grade_index !== undefined &&
          stats.max_grade_pct !== undefined && {
            max_grade_pct: roundTo(stats.max_grade_pct, 1),
            max_grade_distance_m: (samples[stats.max_grade_index] as ProfileSample).distance_m,
          }),
        ...(stats.min_grade_index !== undefined &&
          stats.min_grade_pct !== undefined && {
            min_grade_pct: roundTo(stats.min_grade_pct, 1),
            min_grade_distance_m: (samples[stats.min_grade_index] as ProfileSample).distance_m,
          }),
      },
      sample_interval_m: distance(route.sample_interval_m),
      vertices: route.vertices,
      samples_with_data: samplesWithData,
      missing_samples: samples.length - samplesWithData,
      ...provenance,
      source_mode: input.source,
    };

    const notice = buildNotice(result, samples, route, clampNotice, rasterSummary.notice);
    if (notice) ctx.enrich.notice(notice);
    return result;
  },

  format: (result) => {
    const summary = result.summary;
    const describeGrade = (label: string, grade: number, at: number | undefined) =>
      `${label} ${grade}%${at === undefined ? '' : ` at ${at} m`}`;
    const grades =
      summary.max_grade_pct === undefined || summary.min_grade_pct === undefined
        ? 'not available (fewer than 2 samples with data)'
        : `${describeGrade('max', summary.max_grade_pct, summary.max_grade_distance_m)}; ${describeGrade('min', summary.min_grade_pct, summary.min_grade_distance_m)}`;
    const describePoint = (point: z.infer<typeof RoutePointSchema>) =>
      `${point.elevation_m} m at ${point.distance_m} m along the route (${point.lat}, ${point.lon})`;

    const legs = result.legs
      ? [
          '### Legs (zero-based path indices)',
          '',
          '| From | To | Dist (m) | Missing | Ascent (m) | Descent (m) |',
          '|--:|--:|--:|--:|--:|--:|',
          ...result.legs.map(
            (leg) =>
              `| ${leg.from_vertex} | ${leg.to_vertex} | ${leg.distance_m} | ${leg.missing_samples} | ${leg.ascent_m ?? '—'} | ${leg.descent_m ?? '—'} |`,
          ),
          '',
        ]
      : [];
    const table = result.samples
      ? [
          '| # | Dist (m) | Lat, Lon | Elev (m) | Grade (%) | Dataset | Res (m) | Vertex index |',
          '|--:|--:|:--|--:|--:|:--|--:|--:|',
          ...result.samples.map((sample, index) => {
            const resolution =
              sample.resolution_m !== undefined
                ? String(sample.resolution_m)
                : sample.dataset === 'mapzen'
                  ? 'varies'
                  : '—';
            return `| ${index + 1} | ${sample.distance_m} | ${sample.lat}, ${sample.lon} | ${sample.elevation_m ?? 'no data'} | ${sample.grade_pct ?? '—'} | ${sample.dataset ?? 'no data'} | ${resolution} | ${sample.vertex_index ?? '—'} |`;
          }),
        ]
      : ['Per-sample rows omitted (include_samples: false).'];
    const sampleCount = result.samples_with_data + result.missing_samples;
    const text = [
      `## Route profile: ${formatLength(summary.total_distance_m)}`,
      '',
      `- **Ascent / descent:** ${summary.ascent_m} m / ${summary.descent_m} m (${summary.ascent_ft} ft / ${summary.descent_ft} ft)`,
      `- **Start → end:** ${summary.start_elevation_m} m → ${summary.end_elevation_m} m (net ${signed(summary.net_change_m)} m)`,
      `- **Elevation range:** ${summary.min_elevation_m} to ${summary.max_elevation_m} m (${summary.min_elevation_ft} to ${summary.max_elevation_ft} ft)`,
      `- **Highest point:** ${describePoint(summary.highest_point)}`,
      `- **Lowest point:** ${describePoint(summary.lowest_point)}`,
      `- **Grades:** ${grades}`,
      `- **Sampling:** ${sampleCount} samples, mean interval ${result.sample_interval_m} m, over ${result.vertices} route vertices`,
      `- **Coverage:** ${result.samples_with_data} of ${sampleCount} samples with data (${result.missing_samples} missing)`,
      `- **Datasets:** ${formatDatasetsUsed(result.datasets_used)}; resolution ${formatResolutionRange(result.resolution_m_range)} (source: ${result.source_mode})`,
      ...formatRasters(result),
      '',
      ...legs,
      ...table,
    ].join('\n');
    return [{ type: 'text', text }];
  },
});

interface NoticeInput {
  datasets_used: z.infer<typeof DatasetsUsedSchema>;
  missing_samples: number;
  resolution_m_range?: z.infer<typeof ResolutionRangeSchema>;
  sample_interval_m: number;
  source_mode: SourceMode;
}

/**
 * Joins the notice fragments that apply, in the design's listed order. Reads
 * the full sample list, which the result omits under `include_samples: false`.
 */
function buildNotice(
  result: NoticeInput,
  samples: readonly ProfileSample[],
  route: Extract<PathResampling, { kind: 'ok' }>,
  clampNotice: string | undefined,
  rasterNotice: string | undefined,
): string | undefined {
  const fragments: string[] = clampNotice ? [clampNotice] : [];
  if (route.skipped_vertices)
    fragments.push(
      `Skipped ${countOf(route.skipped_vertices, 'route vertex', 'route vertices')} to maintain sample spacing. Use elevation_get_points for spot heights.`,
    );
  if (route.dropped_breaks.length)
    fragments.push(
      `Merged legs across unsampled break indices ${route.dropped_breaks.join(', ')}.`,
    );
  const total = samples.length;
  const missing = result.missing_samples;
  if (missing > 0) {
    const reroute =
      result.source_mode === 'auto'
        ? ''
        : ` Re-call elevation_get_profile with source auto to query both providers for the ${agree(missing, 'sample', 'samples')} without data.`;
    fragments.push(
      `${missing} of ${countOf(total, 'sample')} ${agree(missing, 'has', 'have')} no data; ascent, descent, and grades bridge those gaps and may be understated.${reroute}`,
    );
  }
  const { usgs, openTopoData } = providerSplit(result.datasets_used);
  if (usgs > 0 && openTopoData > 0) {
    fragments.push(
      `The route crosses the USGS 3DEP coverage edge (${countOf(usgs, 'sample')} from USGS 3DEP, ${openTopoData} from Open Topo Data), so ascent and descent mix 1–30 m lidar-derived values with 30 m SRTM-class values; re-call elevation_get_profile with source opentopodata for a profile from one provider.`,
    );
  }
  const seaFloor = samples.filter(
    (sample) => sample.dataset === 'mapzen' && (sample.elevation_m ?? 0) < 0,
  ).length;
  if (seaFloor > 0) {
    fragments.push(
      `${countOf(seaFloor, 'sample')} ${agree(seaFloor, 'comes', 'come')} from Mapzen with values below 0 m, which over open water are sea-floor depths; ascent, descent, and the lowest point include them.`,
    );
  }
  const range = result.resolution_m_range;
  const interval = result.sample_interval_m;
  if (range && interval < range.min_m) {
    fragments.push(
      route.variable_spacing
        ? `The mean interval of ${interval} m is finer than the ${range.min_m} m source resolution. Individual gaps vary. For a faster result, re-call elevation_get_profile with fewer samples.`
        : `Samples are ${interval} m apart, closer than the ${range.min_m} m source resolution, so extra samples add no detail; re-call elevation_get_profile with fewer samples for a faster result.`,
    );
  }
  if (range && interval > 20 * range.min_m && interval > 30) {
    const spacing = route.variable_spacing
      ? `The mean interval is ${interval} m against a ${range.min_m} m source`
      : `Samples are ${interval} m apart against a ${range.min_m} m source`;
    fragments.push(
      total < MAX_SAMPLES
        ? `${spacing}; raise samples (up to ${MAX_SAMPLES}) or split the route to capture more relief.`
        : `${spacing} even at the ${MAX_SAMPLES}-sample cap; split the route into shorter calls and sum their ascent and descent to capture more relief.`,
    );
  } else if (clampNotice) {
    fragments.push('For more samples, split the route into shorter calls.');
  }
  if (rasterNotice) fragments.push(rasterNotice);
  return fragments.length > 0 ? fragments.join(' ') : undefined;
}
