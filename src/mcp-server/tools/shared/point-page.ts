/**
 * @fileoverview Shared prefix validation and continuation for point lookups.
 * @module mcp-server/tools/shared/point-page
 */
import { z } from '@cyanheads/mcp-ts-core';
import { boundedArray, PointSchema } from './inputs.js';

const MAX_POINTS = 100;

/** Keeps the submitted length, normalizing and validating only the served prefix in a fresh array. */
export const PointsSchema = z
  .preprocess(
    (value, ctx) => {
      const points =
        value !== null && typeof value === 'object' && !Array.isArray(value) ? [value] : value;
      if (!Array.isArray(points) || points.length > 1_000) return points;
      return points.map((point, index) => {
        if (index >= MAX_POINTS) return point;
        const parsed = PointSchema.safeParse(point);
        if (parsed.success) return parsed.data;
        for (const issue of parsed.error.issues)
          ctx.addIssue({ ...issue, path: [index, ...issue.path] });
        return point;
      });
    },
    boundedArray(
      z
        .unknown()
        .describe(
          'A {lat, lon} point: latitude -90 to 90, longitude -180 to 180 (WGS84). The first 100 positions are validated; the unserved tail is unvalidated. latitude, longitude, lng, and long aliases are accepted.',
        ),
      1,
      1_000,
    ),
  )
  .describe(
    '1–1,000 submitted positions as {lat, lon} objects in decimal degrees (WGS84), or one point object. Only the first 100 are validated and sampled; an invalid unserved tail is validated when resubmitted. Coordinate aliases latitude, longitude, lng, and long are accepted.',
  );

/** Validate only the submitted prefix. */
export const servedPoints = (points: readonly unknown[]) =>
  points.slice(0, MAX_POINTS).map((point) => PointSchema.parse(point));

/** Progress relative to the array submitted in this call. */
export const progressSchema = {
  requested_points: z
    .number()
    .int()
    .describe('Submitted positions, including duplicates and coverage misses.'),
  processed_points: z
    .number()
    .int()
    .describe('Positions validated and sampled in this call, at most 100.'),
  remaining_points: z
    .number()
    .int()
    .describe('Unprocessed, unvalidated positions remaining in this input.'),
  next_offset: z
    .number()
    .int()
    .nullable()
    .describe(
      'Zero-based index immediately after the processed prefix in this call, or null when exhausted. Continue with originalPoints.slice(next_offset), where originalPoints is the array submitted in this call; use each newly submitted array for its next slice.',
    ),
  points_with_data: z.number().int().describe('Number of points with status ok.'),
};

/** Duplicates and misses consume positions too. */
export function pointProgress(requested: number, points: readonly { status: string }[]) {
  return {
    requested_points: requested,
    processed_points: points.length,
    remaining_points: requested - points.length,
    next_offset: requested > points.length ? points.length : null,
    points_with_data: points.filter((point) => point.status === 'ok').length,
  };
}

/** Render the cursor and the next call when any positions remain. */
export function formatProgress(result: ReturnType<typeof pointProgress>) {
  return [
    `Requested: ${result.requested_points}; processed: ${result.processed_points}; remaining: ${result.remaining_points}; next_offset: ${result.next_offset === null ? 'null (exhausted)' : result.next_offset}. Sampling cap: 100 positions.`,
    ...(result.next_offset === null
      ? []
      : [
          `The remaining tail is unvalidated. Continue with originalPoints.slice(${result.next_offset}) (originalPoints.slice(next_offset)), where originalPoints is the array submitted in this call. Use the newly submitted array for the next slice.`,
        ]),
  ];
}
