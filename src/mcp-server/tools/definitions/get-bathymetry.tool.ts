/**
 * @fileoverview Bilinear point samples from the operator's bathymetry raster.
 * @module mcp-server/tools/definitions/get-bathymetry
 */
import { disabledTool, tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getServerConfig } from '@/config/server-config.js';
import { inlineText } from '@/mcp-server/tools/shared/format.js';
import {
  formatProgress,
  PointsSchema,
  pointProgress,
  progressSchema,
  servedPoints,
} from '@/mcp-server/tools/shared/point-page.js';
import { getElevationSampler } from '@/services/elevation/elevation-sampler.js';

const coordinate = {
  lat: z.number().describe('Input latitude in degrees, rounded to six decimals.'),
  lon: z.number().describe('Input longitude in degrees, rounded to six decimals.'),
};

const reading = z
  .discriminatedUnion('status', [
    z
      .object({
        ...coordinate,
        status: z
          .literal('ok')
          .describe(
            'Open Topo Data returned a numeric bilinear sample, rounded for integer rasters.',
          ),
        value: z
          .number()
          .describe(
            'Signed bilinear sample in native units, preserved as returned. Open Topo Data rounds results for integer rasters.',
          ),
        dataset: z
          .string()
          .describe('Dataset that supplied the value, including the child name for a composite.'),
      })
      .describe('A bilinear sample and its source raster. Integer rasters yield rounded samples.'),
    z
      .object({
        ...coordinate,
        status: z.literal('no_data').describe('No value at this location.'),
      })
      .describe('A point outside coverage or in a NODATA cell.'),
  ])
  .describe('One sampled point. no_data means the raster returned null.');

const definition = tool('elevation_get_bathymetry', {
  title: 'Get Bathymetry Values',
  description:
    'Sample the operator’s private bathymetry raster. Open Topo Data uses bilinear interpolation and rounds results for integer rasters. Samples can miss shallow spots. Submit 1–1,000 positions and continue with originalPoints.slice(next_offset) until next_offset is null. Only the first 100 are validated and sampled. Values retain their native sign and units. A null reading returns no_data. These samples cannot establish water coverage, regulatory depth or navigational clearance.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  auth: ['tool:elevation_get_bathymetry:read'],
  input: z.object({ points: PointsSchema }),
  output: z.object({
    requested_dataset: z
      .string()
      .describe('Name configured on the self-hosted Open Topo Data instance.'),
    points: z
      .array(reading)
      .describe('One entry per processed position in input order, at most 100.'),
    ...progressSchema,
    units: z.literal('unknown').describe('Open Topo Data does not identify the raster units.'),
    sign_convention: z
      .literal('unknown')
      .describe('The raster may use positive or negative values for depth.'),
    vertical_reference: z.literal('unknown').describe('The raster datum is unverified.'),
  }),
  enrichment: {
    notice: z.string().describe('Limits on interpretation and guidance on missing readings.'),
    attribution: z.string().describe('Source of the raster values and where to check licensing.'),
  },
  enrichmentTrailer: { attribution: { label: 'Sources' } },
  errors: [
    {
      reason: 'opentopodata_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'Open Topo Data failed, returned an invalid response or could not supply the dataset listing.',
      recovery:
        'Retry elevation_get_bathymetry in a minute if marked retryable. Otherwise ask the operator to check the instance and its dataset listing.',
      thrownBy: 'service',
    },
    {
      reason: 'opentopodata_rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      when: 'Open Topo Data kept answering HTTP 429 or requested a wait over 8 seconds.',
      recovery:
        'Retry elevation_get_bathymetry after retryAfter seconds if provided, or in a few minutes.',
      retryable: true,
      severity: 'warning',
      thrownBy: 'service',
    },
    {
      reason: 'opentopodata_config_rejected',
      code: JsonRpcErrorCode.ConfigurationError,
      when: 'The private instance refused the request, redirected it or returned an unrelated dataset.',
      recovery:
        'Before retrying elevation_get_bathymetry, ask the operator to check OPENTOPODATA_BATHYMETRY_BASE_URL (OPENTOPODATA_BASE_URL when unset), OPENTOPODATA_BATHYMETRY_DATASET, the location limit and any child names in /datasets.',
      retryable: false,
      thrownBy: 'service',
    },
    {
      reason: 'sampling_deadline_exceeded',
      code: JsonRpcErrorCode.Timeout,
      when: 'The 45 s sampling budget expired waiting on the private instance.',
      recovery: 'Retry elevation_get_bathymetry in a minute with fewer points.',
      thrownBy: 'service',
    },
  ],
  async handler(input, ctx) {
    const { points, requested_dataset } = await getElevationSampler().sampleBathymetry(
      servedPoints(input.points),
      ctx,
    );
    const progress = pointProgress(input.points.length, points);
    const missing =
      progress.points_with_data < points.length
        ? ' A no_data point may be outside coverage or in a NODATA cell. Check the raster coverage with the operator.'
        : '';
    ctx.enrich({
      attribution: progress.points_with_data
        ? 'Self-hosted Open Topo Data. See each point’s dataset and consult the operator for the original source and credit requirements.'
        : 'Self-hosted Open Topo Data returned no raster values.',
      notice: `Bilinear interpolation blends neighboring cells and can miss shallow spots. Open Topo Data rounds results for integer rasters. A sample can differ from the nearest cell and cannot establish minimum depth. Check the raster metadata for units, sign convention, vertical reference and numeric NODATA codes. Values alone cannot establish water coverage, regulatory depth or navigational clearance.${missing}`,
    });
    return {
      points,
      requested_dataset,
      ...progress,
      units: 'unknown' as const,
      sign_convention: 'unknown' as const,
      vertical_reference: 'unknown' as const,
    };
  },
  format(result) {
    const rows = result.points.map((point, index) => {
      const fields =
        point.status === 'ok' ? `${point.value} | ${inlineText(point.dataset)}` : '— | —';
      return `| ${index + 1} | ${point.lat}, ${point.lon} | ${point.status} | ${fields} |`;
    });
    return [
      {
        type: 'text',
        text: [
          `**${result.points_with_data} of ${result.points.length} points have data** (requested dataset: ${inlineText(result.requested_dataset)})`,
          ...formatProgress(result),
          `Units: ${result.units}. Sign convention: ${result.sign_convention}. Vertical reference: ${result.vertical_reference}.`,
          '',
          '| # | Lat, Lon | Status | Native value | Dataset |',
          '|--:|:--|:--|--:|:--|',
          ...rows,
        ].join('\n'),
      },
    ];
  },
});

/** Listed for operators but absent from tools/list until the private dataset is configured. */
export const getBathymetryTool = getServerConfig().bathymetryDataset
  ? definition
  : disabledTool(definition, {
      reason: 'No private bathymetry raster is configured.',
      hint: 'Set OPENTOPODATA_BATHYMETRY_DATASET to one installed dataset name. Set OPENTOPODATA_BATHYMETRY_BASE_URL if the survey uses a separate instance or OPENTOPODATA_BASE_URL is public.',
    });
