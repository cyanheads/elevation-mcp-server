/**
 * @fileoverview Pure terrain geometry for the computed tools: great-circle
 * distance and interpolation, path resampling, profile statistics, grid
 * nodes, terrain line of sight with earth curvature and refraction, and first
 * Fresnel zone clearance. No I/O; every function is deterministic.
 * @module services/elevation/geometry
 */

import type { Dataset, LatLon } from './types.js';
import {
  EARTH_RADIUS_M,
  ELEVATION_CEILING_M,
  ELEVATION_FLOOR_M,
  METERS_PER_DEGREE,
  roundTo,
  SPEED_OF_LIGHT_M_PER_US,
} from './units.js';

const toRadians = (degrees: number) => (degrees * Math.PI) / 180;
const toDegrees = (radians: number) => (radians * 180) / Math.PI;

/** Great-circle distance in meters, using a vector angle stable near both zero and pi. */
export function haversineDistance(a: LatLon, b: LatLon): number {
  const { sine, cosine } = vectorAngle(toVector(a), toVector(b));
  return EARTH_RADIUS_M * Math.atan2(sine, cosine);
}

type Vector = readonly [number, number, number];

function cross(a: Vector, b: Vector): Vector {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function vectorAngle(a: Vector, b: Vector) {
  const normal = cross(a, b);
  return { normal, sine: Math.hypot(...normal), cosine: a[0] * b[0] + a[1] * b[1] + a[2] * b[2] };
}

function toVector({ lat, lon }: LatLon): Vector {
  const phi = toRadians(lat);
  const lambda = toRadians(lon);
  return [Math.cos(phi) * Math.cos(lambda), Math.cos(phi) * Math.sin(lambda), Math.sin(phi)];
}

function toLatLon([x, y, z]: Vector): LatLon {
  return { lat: toDegrees(Math.atan2(z, Math.hypot(x, y))), lon: toDegrees(Math.atan2(y, x)) };
}

/**
 * The point `fraction` (0–1) of the way from `a` to `b` along their great
 * circle (spherical linear interpolation). Longitude comes back in
 * [−180, 180]. Returns `a` or `b` exactly at the ends and `a` when the two
 * points coincide.
 */
export function interpolateGreatCircle(a: LatLon, b: LatLon, fraction: number): LatLon {
  if (fraction <= 0) return { lat: a.lat, lon: a.lon };
  if (fraction >= 1) return { lat: b.lat, lon: b.lon };
  const va = toVector(a);
  const vb = toVector(b);
  const { normal, sine, cosine } = vectorAngle(va, vb);
  const delta = Math.atan2(sine, cosine);
  if (delta < 1e-12) return { lat: a.lat, lon: a.lon };
  const tangent = cross(normal, va);
  const c = Math.cos(fraction * delta);
  const s = Math.sin(fraction * delta) / sine;
  return toLatLon([
    c * va[0] + s * tangent[0],
    c * va[1] + s * tangent[1],
    c * va[2] + s * tangent[2],
  ]);
}

/** Drops each vertex equal to its predecessor after rounding both coordinates to 6 decimals. */
export function dropConsecutiveDuplicates(path: readonly LatLon[]): LatLon[] {
  return distinctVertices(path).map(({ point }) => point);
}

interface Vertex {
  index: number;
  point: LatLon;
}

function distinctVertices(path: readonly LatLon[]): Vertex[] {
  const kept: Vertex[] = [];
  for (const [index, vertex] of path.entries()) {
    const previous = kept.at(-1)?.point;
    if (
      previous &&
      roundTo(previous.lat, 6) === roundTo(vertex.lat, 6) &&
      roundTo(previous.lon, 6) === roundTo(vertex.lon, 6)
    ) {
      continue;
    }
    kept.push({ point: { lat: vertex.lat, lon: vertex.lon }, index });
  }
  return kept;
}

/** A resampled location and its cumulative distance in meters from the first vertex. */
export interface PathSample extends LatLon {
  distance_m: number;
  vertex_index?: number;
}

/**
 * The outcome of {@link resamplePath}. `degenerate` means fewer than 2
 * distinct vertices remain after dropping consecutive duplicates, or the
 * route is under 1 m long.
 */
export type PathResampling =
  | { kind: 'degenerate'; total_distance_m: number; vertices: number }
  | { kind: 'antipodal'; start_index: number; end_index: number; total_distance_m: number }
  | {
      kind: 'ok';
      /** Sample position → retained submitted index, including the final endpoint when legs are requested. */
      leg_ends: Map<number, number>;
      dropped_breaks: number[];
      skipped_vertices: number;
      variable_spacing: boolean;
      sample_interval_m: number;
      /** `count` samples in route order; the first is the first vertex, the last the last vertex. */
      samples: PathSample[];
      total_distance_m: number;
      vertices: number;
    };

/** Shortest route, in meters, that can be resampled. */
export const MIN_PATH_LENGTH_M = 1;

/**
 * Places `count` (≥ 2) samples along a polyline. Start with even spacing,
 * then move interior samples to vertices within the spacing bounds.
 * Breaks are validated indices into the original path. Distances are unrounded.
 */
export function resamplePath(
  path: readonly LatLon[],
  count: number,
  breaks: readonly number[] = [],
): PathResampling {
  const retained = distinctVertices(path);
  const cumulative = [0];
  let total = 0;
  for (let index = 0; index + 1 < retained.length; index++) {
    const a = retained[index] as Vertex;
    const b = retained[index + 1] as Vertex;
    const { sine, cosine } = vectorAngle(toVector(a.point), toVector(b.point));
    if (cosine < 0 && sine <= 1e-12) {
      return {
        kind: 'antipodal',
        start_index: a.index,
        end_index: b.index,
        total_distance_m: Math.PI * EARTH_RADIUS_M,
      };
    }
    total += EARTH_RADIUS_M * Math.atan2(sine, cosine);
    cumulative.push(total);
  }
  const first = retained[0];
  const last = retained.at(-1);
  if (!first || !last || total < MIN_PATH_LENGTH_M) {
    return { kind: 'degenerate', total_distance_m: total, vertices: retained.length };
  }

  const interval = total / (count - 1);
  const samples: PathSample[] = [{ ...first.point, distance_m: 0, vertex_index: first.index }];
  let segment = 0;
  for (let i = 1; i < count - 1; i++) {
    const target = i * interval;
    while (segment < retained.length - 2 && (cumulative[segment + 1] ?? total) < target) segment++;
    const start = cumulative[segment] ?? 0;
    const length = (cumulative[segment + 1] ?? total) - start;
    const a = (retained[segment] as Vertex).point;
    const b = (retained[segment + 1] as Vertex).point;
    const point = length > 0 ? interpolateGreatCircle(a, b, (target - start) / length) : a;
    samples.push({ ...point, distance_m: target });
  }
  samples.push({ ...last.point, distance_m: total, vertex_index: last.index });

  const requested = new Set(breaks);
  const leg_ends = new Map<number, number>();
  const dropped_breaks: number[] = [];
  let skipped_vertices = 0;
  let variable_spacing = false;
  type Waypoint = { vertex: PathSample & { vertex_index: number }; indices: number[] };
  const exactBreaks: Waypoint[] = [];
  const otherBreaks: Waypoint[] = [];
  const exactVertices: Waypoint[] = [];
  const otherVertices: Waypoint[] = [];
  // Vector-angle roundoff scales with Earth radius, accumulation error with route length.
  const tolerance = 16 * Number.EPSILON * Math.max(EARTH_RADIUS_M, total);
  for (let k = 1; k < retained.length - 1; k++) {
    const { point, index } = retained[k] as Vertex;
    const next = retained[k + 1] as Vertex;
    const indices: number[] = [];
    for (let i = index; i < next.index; i++) if (requested.has(i)) indices.push(i);
    const distance_m = cumulative[k] as number;
    const exact = Math.abs(distance_m - Math.round(distance_m / interval) * interval) <= tolerance;
    const waypoint = { vertex: { ...point, distance_m, vertex_index: index }, indices };
    if (indices.length) (exact ? exactBreaks : otherBreaks).push(waypoint);
    else (exact ? exactVertices : otherVertices).push(waypoint);
  }
  for (const group of [exactBreaks, otherBreaks, exactVertices, otherVertices]) {
    for (const { vertex, indices } of group) {
      const slot = waypointSlot(samples, vertex.distance_m, interval, tolerance);
      if (slot === undefined) {
        skipped_vertices++;
        dropped_breaks.push(...indices);
        continue;
      }
      samples[slot] = vertex;
      if (Math.abs(slot * interval - vertex.distance_m) > tolerance) variable_spacing = true;
      if (indices.length) leg_ends.set(slot, vertex.vertex_index);
    }
  }
  if (exactBreaks.length || otherBreaks.length) leg_ends.set(count - 1, last.index);

  return {
    kind: 'ok',
    leg_ends,
    dropped_breaks: dropped_breaks.sort((a, b) => a - b),
    skipped_vertices,
    variable_spacing,
    sample_interval_m: interval,
    samples,
    total_distance_m: total,
    vertices: retained.length,
  };
}

/** Only the two slots bracketing the vertex can move without passing a neighbor. */
function waypointSlot(
  samples: PathSample[],
  distance: number,
  interval: number,
  tolerance: number,
) {
  let left = 0;
  let right = samples.length - 1;
  while (right - left > 1) {
    const mid = Math.floor((left + right) / 2);
    if ((samples[mid] as PathSample).distance_m < distance) left = mid;
    else right = mid;
  }
  const earlier = distance <= (left + 0.5) * interval + tolerance;
  const fits = (gap: number) => gap >= interval / 2 - tolerance && gap <= 2 * interval + tolerance;
  for (const i of earlier ? [left, right] : [right, left]) {
    if (samples[i]?.vertex_index !== undefined) continue;
    if (
      fits(distance - (samples[i - 1] as PathSample).distance_m) &&
      fits((samples[i + 1] as PathSample).distance_m - distance)
    )
      return i;
  }
  return;
}

/** A profile sample as {@link profileStats} reads it. */
export interface ProfileInput {
  distance_m: number;
  elevation_m?: number | undefined;
}

/**
 * Route statistics over the samples with data, in route order, bridging
 * gaps: each consecutive pair (p, q) of samples with data contributes
 * Δe = e_q − e_p to ascent (when positive) or descent (when negative, summed
 * as a positive number), and grade 100·Δe/Δd to sample q. Raw sums, no
 * smoothing. Index fields name positions in the input; ties resolve to the
 * first occurrence. Undefined fields mean too few samples with data.
 */
export interface ProfileStats {
  ascent_m: number;
  descent_m: number;
  /** Index of the first sample with data. */
  first_index?: number;
  /** Index-aligned: grade in percent from the previous sample with data; undefined on the first sample with data and on samples without data. */
  grades_pct: (number | undefined)[];
  /** Index of the first sample holding the maximum elevation. */
  highest_index?: number;
  /** Index of the last sample with data. */
  last_index?: number;
  legs?: ProfileLeg[];
  /** Index of the first sample holding the minimum elevation. */
  lowest_index?: number;
  /** Index of the sample carrying {@link ProfileStats.max_grade_pct} (first on ties). */
  max_grade_index?: number;
  /** Steepest climb, percent; undefined with fewer than 2 samples with data. */
  max_grade_pct?: number;
  /** Index of the sample carrying {@link ProfileStats.min_grade_pct} (first on ties). */
  min_grade_index?: number;
  /** Steepest descent (most negative grade), percent; undefined with fewer than 2 samples with data. */
  min_grade_pct?: number;
}

/** Changes belong to the leg of the later measured sample, even across missing boundaries. */
interface ProfileLeg {
  ascent_m?: number;
  descent_m?: number;
  distance_m: number;
  from_vertex: number;
  missing_samples: number;
  to_vertex: number;
}

/** Computes {@link ProfileStats} over samples in route order. */
export function profileStats(
  samples: readonly ProfileInput[],
  legEnds?: ReadonlyMap<number, number>,
): ProfileStats {
  const stats: ProfileStats = {
    ascent_m: 0,
    descent_m: 0,
    grades_pct: samples.map(() => undefined),
  };
  let previous: { distance_m: number; elevation_m: number } | undefined;
  let highest = Number.NEGATIVE_INFINITY;
  let lowest = Number.POSITIVE_INFINITY;
  let from = 0;
  let start = 0;
  let missing = 0;
  let changes: { ascent_m: number; descent_m: number } | undefined;
  function measure(sample: ProfileInput, index: number) {
    const elevation = sample.elevation_m;
    if (elevation === undefined) {
      missing++;
      return;
    }
    stats.first_index ??= index;
    stats.last_index = index;
    if (elevation > highest) {
      highest = elevation;
      stats.highest_index = index;
    }
    if (elevation < lowest) {
      lowest = elevation;
      stats.lowest_index = index;
    }
    if (previous) {
      const deltaElevation = elevation - previous.elevation_m;
      const grade = (100 * deltaElevation) / (sample.distance_m - previous.distance_m);
      stats.grades_pct[index] = grade;
      const field = deltaElevation > 0 ? 'ascent_m' : 'descent_m';
      const change = Math.abs(deltaElevation);
      stats[field] += change;
      if (legEnds?.size) {
        changes ??= { ascent_m: 0, descent_m: 0 };
        changes[field] += change;
      }
      if (stats.max_grade_pct === undefined || grade > stats.max_grade_pct) {
        stats.max_grade_pct = grade;
        stats.max_grade_index = index;
      }
      if (stats.min_grade_pct === undefined || grade < stats.min_grade_pct) {
        stats.min_grade_pct = grade;
        stats.min_grade_index = index;
      }
    }
    previous = { distance_m: sample.distance_m, elevation_m: elevation };
  }
  for (const [index, sample] of samples.entries()) {
    measure(sample, index);
    const to = legEnds?.get(index);
    if (to === undefined) continue;
    stats.legs ??= [];
    stats.legs.push({
      from_vertex: from,
      to_vertex: to,
      distance_m: sample.distance_m - start,
      missing_samples: missing,
      ...changes,
    });
    from = to;
    start = sample.distance_m;
    missing = 0;
    changes = undefined;
  }
  return stats;
}

/** A bounding box in decimal degrees; `south < north` and `west < east`. */
export interface GridBox {
  east: number;
  north: number;
  south: number;
  west: number;
}

/** Grid node placement from {@link gridNodes}. */
export interface GridNodes {
  /** East-west node spacing in meters at the box's center latitude. */
  col_spacing_m: number;
  /** Row latitudes, north to south; row 0 is `north`, the last is `south`. */
  latitudes_deg: number[];
  /** Column longitudes, west to east; column 0 is `west`, the last is `east`. */
  longitudes_deg: number[];
  /** Every node in row-major order (row 0 west to east, then row 1, …). */
  nodes: LatLon[];
  /** North-south node spacing in meters. */
  row_spacing_m: number;
}

/** Evenly spaced, edge-inclusive grid nodes over a box: `rows` and `cols` are each ≥ 2. */
export function gridNodes(box: GridBox, rows: number, cols: number): GridNodes {
  const latStep = (box.north - box.south) / (rows - 1);
  const lonStep = (box.east - box.west) / (cols - 1);
  const latitudes_deg = Array.from({ length: rows }, (_, r) =>
    r === rows - 1 ? box.south : box.north - r * latStep,
  );
  const longitudes_deg = Array.from({ length: cols }, (_, c) =>
    c === cols - 1 ? box.east : box.west + c * lonStep,
  );
  const centerLat = (box.north + box.south) / 2;
  return {
    col_spacing_m: lonStep * METERS_PER_DEGREE * Math.cos(toRadians(centerLat)),
    latitudes_deg,
    longitudes_deg,
    nodes: latitudes_deg.flatMap((lat) => longitudes_deg.map((lon) => ({ lat, lon }))),
    row_spacing_m: latStep * METERS_PER_DEGREE,
  };
}

/** How the line of sight treats the earth's surface. */
export type EarthModel = 'flat' | 'geometric' | 'optical' | 'radio';

/** Every earth model, in the order the input advertises them. */
export const EARTH_MODELS = [
  'flat',
  'geometric',
  'optical',
  'radio',
] as const satisfies readonly EarthModel[];

/** Every first Fresnel zone verdict, in the order the output advertises them; none reads as the geometric verdict's clear or blocked. */
export const FRESNEL_VERDICTS = ['sufficient', 'insufficient', 'indeterminate'] as const;

/** Refraction coefficient κ per curved model: none, standard visible light, standard 4/3-earth radio. */
export const REFRACTION_COEFFICIENTS: Readonly<Record<Exclude<EarthModel, 'flat'>, number>> = {
  geometric: 0,
  optical: 0.13,
  radio: 0.25,
};

/** κ for the model; undefined for `flat`. */
export function refractionCoefficient(model: EarthModel): number | undefined {
  return model === 'flat' ? undefined : REFRACTION_COEFFICIENTS[model];
}

/** Effective earth radius R/(1 − κ) in meters; undefined for `flat`. */
export function effectiveEarthRadius(model: EarthModel): number | undefined {
  const kappa = refractionCoefficient(model);
  return kappa === undefined ? undefined : EARTH_RADIUS_M / (1 - kappa);
}

/**
 * Longest sightline, in meters, that line of sight evaluates. At this length
 * the parabolic {@link curvatureBulge} overstates the true arc height above the
 * chord by about 10 m at the midpoint (D⁴/(384·R³) with κ = 0, less with
 * refraction), against a bulge of about 19.6 km; past it the error grows with
 * D⁴, and near the antipode the bulge is meaningless.
 */
export const MAX_SIGHTLINE_LENGTH_M = 1_000_000;

/**
 * Reserve outside anchors from the count before spacing the remaining samples.
 * Distances stay absolute so both window edges are ordinary clearance checks
 * unless they coincide with the observer or target.
 */
export function sampleSightline(
  observer: LatLon,
  target: LatLon,
  count: number,
  window?: { start_m: number; end_m: number },
) {
  const path = resamplePath([observer, target], window ? 2 : count);
  if (path.kind !== 'ok') return path;
  if (path.total_distance_m > MAX_SIGHTLINE_LENGTH_M || !window) return { ...path, partial: false };
  const total = path.total_distance_m;
  const start = window.start_m;
  const end = window.end_m === roundTo(total, 1) ? total : window.end_m;
  const intervals = count - 1 - Number(start > 0) - Number(end < total);
  if (start >= window.end_m || start >= end || end > total || intervals < 1) {
    return { kind: 'invalid_window', total_distance_m: total } as const;
  }

  const interval = (end - start) / intervals;
  const samples: PathSample[] = [{ ...observer, distance_m: 0 }];
  let previous = 0;
  for (let i = start === 0 ? 1 : 0; i <= intervals; i++) {
    const d = i === intervals ? end : start + i * interval;
    if (i === intervals && end === total) break;
    /**
     * At 2^46 m a double's next step exceeds a centimeter. Keep the
     * worst terrain step below half that height, leaving room for the
     * smaller curvature and Fresnel terms even on the longest link.
     */
    const weight = Math.min(d, total - d) / total;
    if (
      d <= previous ||
      d >= total ||
      (ELEVATION_CEILING_M - ELEVATION_FLOOR_M) / weight >= 2 ** 45
    ) {
      return { kind: 'invalid_window', total_distance_m: total } as const;
    }
    samples.push({ ...interpolateGreatCircle(observer, target, d / total), distance_m: d });
    previous = d;
  }
  samples.push({ ...target, distance_m: total });
  return { ...path, samples, sample_interval_m: interval, partial: start > 0 || end < total };
}

/**
 * How far the curved surface rises above the straight chord between the
 * endpoints, in meters, at `distance_m` along a line `total_m` long:
 * d·(D − d) / (2·R_eff). 0 for `flat`. The parabolic approximation holds for
 * lines much shorter than the earth's radius.
 */
export function curvatureBulge(distance_m: number, total_m: number, model: EarthModel): number {
  const radius = effectiveEarthRadius(model);
  return radius === undefined ? 0 : (distance_m * (total_m - distance_m)) / (2 * radius);
}

/**
 * The surface a sightline must clear. With a caller-set `water_surface_m`,
 * the higher of the elevation and that level, whatever the dataset. Without
 * one, 0 m over a Mapzen value below 0 m (open water, where Mapzen reports the
 * sea floor), otherwise the elevation as received.
 */
export function surfaceElevation(
  elevation_m: number,
  dataset: Dataset | undefined,
  water_surface_m?: number,
): number {
  if (water_surface_m !== undefined) return Math.max(elevation_m, water_surface_m);
  return dataset === 'mapzen' && elevation_m < 0 ? 0 : elevation_m;
}

/**
 * A terrain sample on the sightline, observer at index 0 and target at the
 * last index. A sample with data carries its elevation and dataset together;
 * one without carries neither.
 */
export type SightlineSample = LatLon & {
  distance_m: number;
  resolution_m?: number | undefined;
} & ({ dataset: Dataset; elevation_m: number } | { dataset?: undefined; elevation_m?: undefined });

/** A sightline sample with data. */
type KnownSample = Extract<SightlineSample, { elevation_m: number }>;

/** Where a measured sample sits and which dataset answered it. */
interface SampleLocation extends LatLon {
  dataset: Dataset;
  resolution_m?: number | undefined;
}

/** One interior sample with data, measured against the sightline (unrounded). */
export interface ClearancePoint extends SampleLocation {
  /** Sightline height minus (surface + curvature bulge); ≤ 0 means obstructed. */
  clearance_m: number;
  curvature_bulge_m: number;
  distance_m: number;
  index: number;
  sightline_elevation_m: number;
  surface_elevation_m: number;
  terrain_elevation_m: number;
}

/** One endpoint's ground, surface, and sightline height (unrounded). */
export interface SightlineEndpoint extends SampleLocation {
  ground_elevation_m: number;
  sightline_elevation_m: number;
  surface_elevation_m: number;
}

/** Line-of-sight inputs: samples from {@link sampleSightline}, with elevations. */
export interface LineOfSightInput {
  /** Great-circle distance observer → target, meters. */
  distance_m: number;
  earth_model: EarthModel;
  observer_height_m: number;
  /** At least 3 samples, endpoints included. */
  samples: readonly SightlineSample[];
  target_height_m: number;
  /** Water level every sample's surface is raised to, in place of the Mapzen 0 m rule ({@link surfaceElevation}). */
  water_surface_m?: number | undefined;
}

/** Terrain line-of-sight verdict and its supporting measurements. */
export type LineOfSightResult =
  | { kind: 'endpoint_no_data'; observer_missing: boolean; target_missing: boolean }
  | {
      kind: 'evaluated';
      /** Every interior sample with data, in order from the observer. */
      clearances: ClearancePoint[];
      /** Interior sample nearest the observer with clearance ≤ 0; present when blocked. */
      first_obstruction?: ClearancePoint;
      /** Interior sample with the smallest clearance (first on ties); absent when no interior sample has data. */
      limiting?: ClearancePoint;
      /** Interior samples without data. */
      missing_interior: number;
      obstructed_samples: number;
      observer: SightlineEndpoint;
      /**
       * Samples (endpoints included) whose surface was raised above the value
       * received: to 0 m over a Mapzen sea floor, or to `water_surface_m` when set.
       */
      sea_surface_samples: number;
      target: SightlineEndpoint;
      /** USGS 3DEP samples (endpoints included) with a value below 0 m. */
      usgs_below_zero_samples: number;
      verdict: 'blocked' | 'clear' | 'indeterminate';
    };

/**
 * Decides whether terrain blocks the straight sightline from the observer
 * (sample 0, raised `observer_height_m` above its surface) to the target (the
 * last sample, raised `target_height_m`). Interior sample i with data has
 * clearance z_i − (s_i + b_i), where z_i interpolates the sightline linearly
 * in distance, s_i is {@link surfaceElevation} (with `water_surface_m` when
 * set), and b_i is {@link curvatureBulge}. Verdict: `blocked` when any
 * interior clearance is ≤ 0; `clear` when every interior sample has data and
 * clears; otherwise `indeterminate`.
 */
export function lineOfSight(input: LineOfSightInput): LineOfSightResult {
  const { samples, distance_m: total, water_surface_m } = input;
  const observerSample = samples[0];
  const targetSample = samples.at(-1);
  if (observerSample?.elevation_m === undefined || targetSample?.elevation_m === undefined) {
    return {
      kind: 'endpoint_no_data',
      observer_missing: observerSample?.elevation_m === undefined,
      target_missing: targetSample?.elevation_m === undefined,
    };
  }

  const observer = toEndpoint(observerSample, input.observer_height_m, water_surface_m);
  const target = toEndpoint(targetSample, input.target_height_m, water_surface_m);
  let seaSurfaceSamples = 0;
  let usgsBelowZeroSamples = 0;
  let missingInterior = 0;
  const clearances: ClearancePoint[] = [];

  samples.forEach((sample, index) => {
    if (sample.elevation_m === undefined) {
      if (index > 0 && index < samples.length - 1) missingInterior++;
      return;
    }
    const surface = surfaceElevation(sample.elevation_m, sample.dataset, water_surface_m);
    if (surface !== sample.elevation_m) seaSurfaceSamples++;
    if (sample.dataset === 'usgs_3dep' && sample.elevation_m < 0) usgsBelowZeroSamples++;
    if (index === 0 || index === samples.length - 1) return;
    const bulge = curvatureBulge(sample.distance_m, total, input.earth_model);
    const sightline = chordHeight(
      observer.sightline_elevation_m,
      target.sightline_elevation_m,
      sample.distance_m,
      total,
      surface + bulge,
      index,
      samples.length - 1,
    );
    clearances.push({
      ...location(sample),
      clearance_m: sightline - (surface + bulge),
      curvature_bulge_m: bulge,
      distance_m: sample.distance_m,
      index,
      sightline_elevation_m: sightline,
      surface_elevation_m: surface,
      terrain_elevation_m: sample.elevation_m,
    });
  });

  const limiting = clearances.reduce<ClearancePoint | undefined>(
    (lowest, point) =>
      lowest === undefined || point.clearance_m < lowest.clearance_m ? point : lowest,
    undefined,
  );
  const obstructed = clearances.filter((point) => point.clearance_m <= 0);
  const firstObstruction = obstructed[0];
  const verdict = firstObstruction ? 'blocked' : missingInterior > 0 ? 'indeterminate' : 'clear';

  return {
    kind: 'evaluated',
    clearances,
    ...(firstObstruction && { first_obstruction: firstObstruction }),
    ...(limiting && { limiting }),
    missing_interior: missingInterior,
    obstructed_samples: obstructed.length,
    observer,
    sea_surface_samples: seaSurfaceSamples,
    target,
    usgs_below_zero_samples: usgsBelowZeroSamples,
    verdict,
  };
}

/**
 * Test contact before interpolating: the signed offsets cancel exactly
 * at a grazing point, but interpolating the chord can turn that zero into
 * a tiny positive clearance. Use integer weights on the uniform grid so
 * rounding the link length cannot move a sample off its fraction.
 * Near the target, interpolate backwards to avoid cancellation.
 */
function chordHeight(
  observer: number,
  target: number,
  d: number,
  total: number,
  obstacle: number,
  index: number,
  intervals: number,
) {
  const uniform = d === index * (total / intervals);
  const left = (observer - obstacle) * (uniform ? intervals - index : total - d);
  const right = (target - obstacle) * (uniform ? index : d);
  if (left === -right) return obstacle;
  return total - d < total / 1_000
    ? target + ((observer - target) * (total - d)) / total
    : observer + ((target - observer) * d) / total;
}

/**
 * Minimum height above each modeled endpoint surface, changing only that end.
 * Solve the linear constraint at every known interior point, then re-evaluate
 * adjacent centimeters with the same floating-point arithmetic as the verdicts.
 */
export function requiredHeights(
  line: Extract<LineOfSightResult, { kind: 'evaluated' }>,
  total: number,
  frequencyMhz?: number,
) {
  if (!line.clearances.length) return;
  const { observer, target } = line;
  const intervals = line.clearances.length + line.missing_interior + 1;
  const points = line.clearances.map((point) => ({
    d: point.distance_m,
    index: point.index,
    obstacle: point.surface_elevation_m + point.curvature_bulge_m,
    radius:
      frequencyMhz === undefined ? 0 : firstFresnelRadius(point.distance_m, total, frequencyMhz),
  }));
  function minimum(endpoint: 'observer' | 'target', criterion: 'terrain' | 'fresnel') {
    const raiseObserver = endpoint === 'observer';
    const fresnel = criterion === 'fresnel';
    const a = raiseObserver ? observer.surface_elevation_m : observer.sightline_elevation_m;
    const b = raiseObserver ? target.sightline_elevation_m : target.surface_elevation_m;
    let threshold = 0;
    for (const { d, index, obstacle, radius } of points) {
      const weight = (raiseObserver ? total - d : d) / total;
      const margin = fresnel ? FRESNEL_CLEARANCE_FRACTION * radius : 0;
      const chord = chordHeight(a, b, d, total, obstacle, index, intervals);
      threshold = Math.max(threshold, (obstacle - chord + margin) / weight);
    }
    const passes = (cm: number) => {
      const start = raiseObserver ? a + cm / 100 : a;
      const end = raiseObserver ? b : b + cm / 100;
      return points.every(({ d, index, obstacle, radius }) => {
        const clearance = chordHeight(start, end, d, total, obstacle, index, intervals) - obstacle;
        return fresnel ? clearance / radius >= FRESNEL_CLEARANCE_FRACTION : clearance > 0;
      });
    };
    /**
     * sampleSightline bounds the terrain term to 2^45 m. Even at the
     * smallest allowed weight, curvature and Fresnel add under 8e7 m.
     */
    let cm = Math.floor(threshold * 100);
    while (!passes(cm)) cm++;
    while (cm > 0 && passes(cm - 1)) cm--;
    return cm / 100;
  }
  return {
    observer_height_m: minimum('observer', 'terrain'),
    target_height_m: minimum('target', 'terrain'),
    ...(frequencyMhz !== undefined && {
      fresnel_observer_height_m: minimum('observer', 'fresnel'),
      fresnel_target_height_m: minimum('target', 'fresnel'),
    }),
  };
}

/**
 * Share of the first Fresnel zone radius a link must clear for free-space
 * propagation (ITU-R P.530-19 §2.2.2; P.526-16 §2.3 starts the diffraction
 * zone there).
 */
export const FRESNEL_CLEARANCE_FRACTION = 0.6;

/**
 * First Fresnel zone radius in meters at `distance_m` along a link `total_m`
 * long: √(λ·d₁·d₂/D) with λ = c/f (ITU-R P.526-16 §2.1, n = 1). 0 at either end.
 */
export function firstFresnelRadius(
  distance_m: number,
  total_m: number,
  frequency_mhz: number,
): number {
  const wavelength_m = SPEED_OF_LIGHT_M_PER_US / frequency_mhz;
  return Math.sqrt((wavelength_m * distance_m * (total_m - distance_m)) / total_m);
}

/** An interior sample measured against the first Fresnel zone (unrounded). */
export interface FresnelPoint extends ClearancePoint {
  /** `clearance_m / fresnel_radius_m`; negative where terrain blocks the line. */
  clearance_ratio: number;
  fresnel_radius_m: number;
}

/** First Fresnel zone inputs: a line of sight's interior clearances and its length. */
export interface FresnelInput {
  /** Every interior sample with data, as {@link lineOfSight} returns them. */
  clearances: readonly ClearancePoint[];
  /** Line length D, meters. */
  distance_m: number;
  frequency_mhz: number;
  /** Interior samples without data. */
  missing_interior: number;
}

/** First Fresnel zone verdict and the sample that limits it. */
export interface FresnelClearance {
  /** Interior sample with the smallest ratio (first on ties); absent when no interior sample has data. */
  limiting?: FresnelPoint;
  verdict: (typeof FRESNEL_VERDICTS)[number];
}

/**
 * Measures each interior clearance against the first Fresnel zone radius at
 * its position. Verdict: `insufficient` when any sample with data clears less
 * than {@link FRESNEL_CLEARANCE_FRACTION} of its radius (a terrain obstruction
 * always does); `sufficient` when every interior sample has data and clears at
 * least that; otherwise `indeterminate`.
 */
export function fresnelClearance(input: FresnelInput): FresnelClearance {
  let limiting: FresnelPoint | undefined;
  for (const point of input.clearances) {
    const fresnel_radius_m = firstFresnelRadius(
      point.distance_m,
      input.distance_m,
      input.frequency_mhz,
    );
    const clearance_ratio = point.clearance_m / fresnel_radius_m;
    if (limiting === undefined || clearance_ratio < limiting.clearance_ratio) {
      limiting = { ...point, clearance_ratio, fresnel_radius_m };
    }
  }
  const verdict =
    limiting !== undefined && limiting.clearance_ratio < FRESNEL_CLEARANCE_FRACTION
      ? 'insufficient'
      : limiting === undefined || input.missing_interior > 0
        ? 'indeterminate'
        : 'sufficient';
  return { ...(limiting && { limiting }), verdict };
}

function location(sample: KnownSample): SampleLocation {
  return {
    lat: sample.lat,
    lon: sample.lon,
    dataset: sample.dataset,
    ...(sample.resolution_m !== undefined && { resolution_m: sample.resolution_m }),
  };
}

function toEndpoint(
  sample: KnownSample,
  height_m: number,
  water_surface_m: number | undefined,
): SightlineEndpoint {
  const surface = surfaceElevation(sample.elevation_m, sample.dataset, water_surface_m);
  return {
    ...location(sample),
    ground_elevation_m: sample.elevation_m,
    sightline_elevation_m: surface + height_m,
    surface_elevation_m: surface,
  };
}
