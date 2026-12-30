/**
 * @fileoverview USGS raster collection coverage for computed terrain tools.
 * @module mcp-server/tools/shared/raster-summary
 */

import { z } from '@cyanheads/mcp-ts-core';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import type { Sample } from '@/services/elevation/types.js';
import { countOf } from './format.js';

const RasterSchema = z
  .object({
    name: z.string().describe('3DEP project or tile label.'),
    start_date: z.string().optional().describe('Collection start, when available.'),
    end_date: z.string().optional().describe('Collection end, when available.'),
    samples: z.number().int().describe('Sampled positions from this raster, including repeats.'),
  })
  .describe('A 3DEP project or tile and its collection dates.');

/** Dates describe the entire raster, independent of the sample location. */
export const rasterFields = {
  acquisition_range: z
    .object({
      earliest: z
        .string()
        .optional()
        .describe('Earliest collection start, using the end where the start is unknown.'),
      latest: z.string().optional().describe('Latest collection end.'),
      samples_without_dates: z
        .number()
        .int()
        .describe('3DEP samples without a valid collection end, excluded from both bounds.'),
    })
    .optional()
    .describe(
      'Collection coverage of USGS 3DEP rasters (YYYY, YYYY-MM or YYYY-MM-DD), absent without 3DEP samples. Individual locations may have different observation dates.',
    ),
  rasters: z
    .array(RasterSchema)
    .optional()
    .describe(
      'Named 3DEP rasters grouped by label and dates, most samples first. Only present when requested and at least one name is known.',
    ),
};

type Raster = z.infer<typeof RasterSchema>;
type RasterSummary = z.infer<z.ZodObject<typeof rasterFields>>;

/** Count positions after the sampler expands duplicates, including any outside-window endpoints. */
export function summarizeRasters(
  samples: readonly Sample[],
  include: boolean,
): {
  fields: RasterSummary;
  notice?: string;
} {
  let earliest: string | undefined;
  let latest: string | undefined;
  let undated = 0;
  let unnamed = 0;
  const groups = new Map<string, Raster>();
  for (const {
    dataset,
    raster_name: name,
    acquisition_start_date: start,
    acquisition_date: end,
  } of samples) {
    if (dataset !== 'usgs_3dep') continue;
    if (end) {
      // ISO prefixes sort first for starts. For ends, the whole month/year extends through its last day.
      const from = start ?? end;
      if (!earliest || from < earliest) earliest = from;
      if (!latest || end.padEnd(10, '~') > latest.padEnd(10, '~')) latest = end;
    } else {
      undated++;
    }
    if (!include) continue;
    if (!name) {
      unnamed++;
      continue;
    }
    const key = JSON.stringify([name, start, end]);
    const raster = groups.get(key);
    if (raster) raster.samples++;
    else
      groups.set(key, {
        name,
        ...(start && { start_date: start }),
        ...(end && { end_date: end }),
        samples: 1,
      });
  }
  if (!latest && !undated) return { fields: {} };
  const rasters = [...groups.values()].sort(
    (a, b) =>
      b.samples - a.samples ||
      compare(a.name, b.name) ||
      compare(a.start_date, b.start_date) ||
      compare(a.end_date, b.end_date),
  );
  return {
    fields: {
      acquisition_range: {
        ...(earliest && { earliest }),
        ...(latest && { latest }),
        samples_without_dates: undated,
      },
      ...(rasters.length > 0 && { rasters }),
    },
    ...(unnamed > 0 && {
      notice: `Raster name unavailable for ${countOf(unnamed, 'USGS 3DEP sample')}.`,
    }),
  };
}

function compare(a = '', b = ''): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Markdown list entries for the collection bounds and any requested raster groups. */
export function formatRasters({ acquisition_range: range, rasters }: RasterSummary): string[] {
  if (!range) return [];
  const dates = range.latest ? `${range.earliest} to ${range.latest}` : 'unknown';
  const lines = [
    `- **3DEP raster collection:** ${dates} (${countOf(range.samples_without_dates, 'sample')} without end dates)`,
  ];
  for (const raster of rasters ?? []) {
    lines.push(
      `- **3DEP raster:** ${escapeMarkdownInline(raster.name)} (start ${raster.start_date ?? 'unknown'}, end ${raster.end_date ?? 'unknown'}, ${countOf(raster.samples, 'sample')})`,
    );
  }
  return lines;
}
