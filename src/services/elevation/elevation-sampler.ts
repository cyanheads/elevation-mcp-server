/**
 * @fileoverview Samples terrain elevation at a list of points: dedupes,
 * routes each point to USGS 3DEP or Open Topo Data, falls back on coverage
 * misses only, admits a call's 3DEP lookups only when the process-wide 3DEP
 * queue can drain them in time, bounds each call's outstanding 3DEP lookups,
 * enforces the per-call budget, and normalizes failures. Also
 * holds the init/accessor/dispose lifecycle for the elevation services.
 * @module services/elevation/elevation-sampler
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { McpError, timeout } from '@cyanheads/mcp-ts-core/errors';
import type { ServerConfig } from '@/config/server-config.js';
import {
  OpenTopoDataClient,
  type RasterReading,
} from '@/services/opentopodata/opentopodata-client.js';
import {
  EPQS_MAX_CONCURRENT,
  EPQS_STARTS_PER_SECOND,
  UsgsEpqsClient,
} from '@/services/usgs-epqs/usgs-epqs-client.js';
import { UsgsImageServer } from '@/services/usgs-epqs/usgs-image-server.js';
import type { Dataset, ElevationValue, LatLon, Sample, SourceMode } from './types.js';
import { roundTo } from './units.js';

/** One tool call's sampling budget: inside a 60 s client request timeout. */
export const SAMPLING_BUDGET_MS = 45_000;

/** Open Topo Data's per-request location limit. */
export const OPENTOPODATA_CHUNK_SIZE = 100;

/**
 * EPQS lookups one call keeps outstanding, the next submitted as one settles.
 * The EPQS pacer is shared by every call and serves its queue in order, so a
 * call that queued all its lookups at once would hold a later call behind every
 * one of them. Equal to the pacer's in-flight ceiling, so a call running alone
 * still fills every slot.
 */
const EPQS_CALL_WINDOW = EPQS_MAX_CONCURRENT;

/** The EPQS pacer's spacing between starts, shared by every call. */
const EPQS_MS_PER_LOOKUP = 1_000 / EPQS_STARTS_PER_SECOND;

/** One call's 3DEP phase, as the admission check sees it. */
interface EpqsLoad {
  deadlineAt: number;
  /** Lookups the call has yet to settle, submitted or not. */
  outstanding: number;
}

/** An upstream provider, named by the `source` value that selects it alone. */
type Provider = Exclude<SourceMode, 'auto'>;

const PROVIDER_NAMES: Readonly<Record<Provider, string>> = {
  usgs_3dep: 'USGS 3DEP',
  opentopodata: 'Open Topo Data',
};

interface Box {
  east: number;
  north: number;
  south: number;
  west: number;
}

/**
 * Conservative USGS 3DEP coverage envelope for `auto` mode: a point outside
 * every box has no 3DEP raster, while a point inside may still miss. Edges
 * inclusive; every edge was checked against live points.
 */
export const COVERAGE_ENVELOPE: readonly Box[] = [
  // North America: CONUS, Alaska east of 180°, Hawaii, Puerto Rico, USVI, Canada, Mexico.
  { south: 5, north: 84, west: -180, east: -50 },
  // Western Aleutians (Attu).
  { south: 50, north: 56, west: 170, east: 180 },
  // Mariana Islands and Wake (Guam, Saipan).
  { south: 10, north: 21, west: 144, east: 167 },
  // American Samoa (Pago Pago).
  { south: -15, north: -10, west: -172, east: -168 },
];

/** True when the point lies inside at least one coverage-envelope box. */
export function insideCoverageEnvelope({ lat, lon }: LatLon): boolean {
  return COVERAGE_ENVELOPE.some(
    (box) => lat >= box.south && lat <= box.north && lon >= box.west && lon <= box.east,
  );
}

/** Constructor options; every seam is injectable for tests. */
export interface ElevationSamplerOptions {
  bathymetry?: { client: OpenTopoDataClient; dataset: string } | undefined;
  /** Per-call budget in ms; defaults to {@link SAMPLING_BUDGET_MS}. */
  budgetMs?: number;
  epqs: UsgsEpqsClient;
  imageServer: UsgsImageServer;
  /** Clock for the deadline arithmetic; defaults to `Date.now`. */
  now?: () => number;
  openTopoData: OpenTopoDataClient;
}

/**
 * Samples elevations for the tools.
 *
 * `sample(points, mode, ctx)` resolves to one {@link Sample} per input point,
 * in input order. A coverage miss in every queried dataset is a sample with
 * only `lat`/`lon` (no data), never an error. It rejects, aborting any
 * outstanding upstream requests first, with:
 * - `usgs_unavailable`, `opentopodata_unavailable`, `opentopodata_rate_limited`,
 *   `opentopodata_daily_limit`, `opentopodata_config_rejected` from the clients,
 *   unchanged (`data.reason` set);
 * - `Timeout`, `reason: 'sampling_deadline_exceeded'` when the budget ran out
 *   in a retry ladder or a provider queue (cause chained), with `data.provider`
 *   (`usgs_3dep` or `opentopodata`) naming the phase it ran out in; or, before
 *   any EPQS request is sent, when the EPQS lookups other calls have outstanding
 *   plus this call's would not drain by the earliest deadline among them
 *   (`data.provider` `usgs_3dep`, `data.retryAfter` in seconds, no cause);
 * - `InternalError` for an Open Topo Data 400 this server provoked;
 * - the abort reason, unchanged, when `ctx.signal` was aborted.
 */
export class ElevationSampler {
  readonly #bathymetry: ElevationSamplerOptions['bathymetry'];
  readonly #budgetMs: number;
  readonly #epqs: UsgsEpqsClient;
  readonly #imageServer: UsgsImageServer;
  /** Every call in its 3DEP phase; one sampler serves the whole process. */
  readonly #epqsLoads = new Set<EpqsLoad>();
  readonly #now: () => number;
  readonly #openTopoData: OpenTopoDataClient;

  constructor(options: ElevationSamplerOptions) {
    this.#bathymetry = options.bathymetry;
    this.#epqs = options.epqs;
    this.#imageServer = options.imageServer;
    this.#openTopoData = options.openTopoData;
    this.#now = options.now ?? Date.now;
    this.#budgetMs = options.budgetMs ?? SAMPLING_BUDGET_MS;
  }

  /** Whether Open Topo Data results use the public instance's published rasters. */
  get publicOpenTopoData(): boolean {
    return this.#openTopoData.publicInstance;
  }

  /** One point page fits one POST. A composite's source check shares the remaining budget. */
  async sampleBathymetry(points: readonly LatLon[], ctx: Context) {
    if (!this.#bathymetry) throw new Error('Bathymetry sampling is disabled.');
    const { client, dataset: name } = this.#bathymetry;
    const startedAt = this.#now();
    const { entries, byInput } = dedupe<RasterReading>(points);
    const { signal } = ctx;
    try {
      const readings = await client.lookupBathymetry(
        entries.map((entry) => entry.point),
        name,
        () => {
          signal.throwIfAborted();
          const budgetMs = startedAt + this.#budgetMs - this.#now();
          if (budgetMs <= 0) throw this.#deadlineExceeded(startedAt, 'opentopodata');
          return { ctx, signal, budgetMs };
        },
      );
      signal.throwIfAborted();
      entries.forEach((entry, index) => {
        entry.answer = readings[index];
      });
    } catch (error) {
      if (!signal.aborted && isBudgetExpiry(error))
        throw this.#deadlineExceeded(startedAt, 'opentopodata', error);
      throw error;
    }
    return {
      requested_dataset: name,
      points: byInput.map(({ point, answer }) =>
        answer
          ? { ...point, status: 'ok' as const, ...answer }
          : { ...point, status: 'no_data' as const },
      ),
    };
  }

  /** Computed calls try batch sampling first. Point calls also look up raster dates. */
  async sample(
    points: readonly LatLon[],
    mode: SourceMode,
    ctx: Context,
    purpose: 'points' | 'computed' = 'points',
  ): Promise<Sample[]> {
    const startedAt = this.#now();
    const deadlineAt = startedAt + this.#budgetMs;
    const remainingMs = () => Math.max(0, deadlineAt - this.#now());

    const { entries, byInput } = dedupe(points);
    const failFast = new AbortController();
    const signal = AbortSignal.any([ctx.signal, failFast.signal]);
    let waitingOn: Provider = 'usgs_3dep';
    const stats = {
      imageServerHits: 0,
      epqsHits: 0,
      epqsMisses: 0,
      outsideEnvelope: 0,
      openTopoDataRequests: 0,
      openTopoDataPoints: 0,
    };

    try {
      // Phase 1: USGS 3DEP. In auto mode only points inside the envelope are queried.
      signal.throwIfAborted();
      const usgsEntries: Entry[] = [];
      for (const entry of entries) {
        if (mode === 'opentopodata') {
          entry.needsOpenTopoData = true;
        } else if (mode === 'usgs_3dep' || insideCoverageEnvelope(entry.point)) {
          usgsEntries.push(entry);
        } else {
          stats.outsideEnvelope++;
          entry.needsOpenTopoData = true;
        }
      }
      if (purpose === 'computed') {
        const hits = await this.#imageServer.sample(
          usgsEntries.map((entry) => entry.point),
          { ctx, signal, budgetMs: remainingMs() },
        );
        stats.imageServerHits = hits.size;
        usgsEntries.forEach((entry, index) => {
          const hit = hits.get(index);
          if (hit) entry.answer = hit;
        });
      }
      const epqsEntries = usgsEntries.filter((entry) => !entry.answer);
      if (epqsEntries.length > 0 && remainingMs() === 0) {
        throw this.#deadlineExceeded(startedAt, waitingOn);
      }
      const load = this.#admitEpqsLoad(epqsEntries.length, deadlineAt, startedAt);
      try {
        await forEachWindowed(epqsEntries, EPQS_CALL_WINDOW, async (entry) => {
          const budgetMs = remainingMs();
          if (budgetMs === 0) throw this.#deadlineExceeded(startedAt, waitingOn);
          const result = await this.#epqs
            .lookup(entry.point, { ctx, signal, budgetMs })
            .finally(() => {
              load.outstanding--;
            });
          if (result.kind === 'hit') {
            stats.epqsHits++;
            entry.answer = result.value;
          } else {
            stats.epqsMisses++;
            if (mode === 'auto') entry.needsOpenTopoData = true;
          }
        });
      } finally {
        this.#epqsLoads.delete(load);
      }

      // Phase 2: Open Topo Data for out-of-envelope points and 3DEP misses, in input order.
      const openTopoDataEntries = entries.filter((entry) => entry.needsOpenTopoData);
      if (openTopoDataEntries.length > 0) {
        if (remainingMs() === 0) throw this.#deadlineExceeded(startedAt, waitingOn);
        waitingOn = 'opentopodata';
        const chunks = chunk(openTopoDataEntries, OPENTOPODATA_CHUNK_SIZE);
        stats.openTopoDataRequests = chunks.length;
        stats.openTopoDataPoints = openTopoDataEntries.length;
        await Promise.all(
          chunks.map(async (batch) => {
            const results = await this.#openTopoData.lookup(
              batch.map((entry) => entry.point),
              { ctx, signal, budgetMs: remainingMs() },
            );
            batch.forEach((entry, offset) => {
              const result = results[offset];
              if (result?.kind === 'hit') entry.answer = result.value;
            });
          }),
        );
      }
      if (purpose === 'points') {
        const rasters = new Set<number>();
        for (const { answer } of entries) {
          if (answer?.dataset !== 'usgs_3dep') continue;
          const id = answer.raster_id;
          if (id !== undefined && Number.isSafeInteger(id) && id > 0) rasters.add(id);
        }
        const dates = await this.#imageServer.acquisitionDates(rasters, {
          ctx,
          signal,
          budgetMs: remainingMs(),
        });
        for (const { answer } of entries) {
          if (answer?.dataset !== 'usgs_3dep' || answer.raster_id === undefined) continue;
          const date = dates.get(answer.raster_id);
          if (date !== undefined) answer.acquisition_date = date;
        }
      }
      signal.throwIfAborted();
    } catch (error) {
      failFast.abort();
      if (ctx.signal.aborted) throw error;
      if (isBudgetExpiry(error)) throw this.#deadlineExceeded(startedAt, waitingOn, error);
      throw error;
    }

    ctx.log.info('Elevation sampling complete', {
      mode,
      inputPoints: points.length,
      uniquePoints: entries.length,
      ...stats,
      answersByDataset: countByDataset(entries),
      elapsedMs: this.#now() - startedAt,
    });
    return byInput.map(toSample);
  }

  /**
   * Admits a call's 3DEP phase, or refuses it before it sends anything. The
   * pacer starts lookups at one fixed rate for every call, so the lookups
   * already outstanding plus this call's drain at that rate in any order. The
   * call is admitted when that drain ends by the earliest deadline among the
   * calls in their 3DEP phase and this one, or when it has no lookups or no
   * other call is in its 3DEP phase.
   */
  #admitEpqsLoad(lookups: number, deadlineAt: number, startedAt: number): EpqsLoad {
    let queued = 0;
    let earliestDeadlineAt = deadlineAt;
    for (const other of this.#epqsLoads) {
      queued += other.outstanding;
      earliestDeadlineAt = Math.min(earliestDeadlineAt, other.deadlineAt);
    }
    const drainMs = (queued + lookups) * EPQS_MS_PER_LOOKUP;
    if (lookups > 0 && this.#epqsLoads.size > 0 && this.#now() + drainMs > earliestDeadlineAt) {
      throw this.#epqsBusy(startedAt, lookups, queued, drainMs);
    }
    const load: EpqsLoad = { deadlineAt, outstanding: lookups };
    this.#epqsLoads.add(load);
    return load;
  }

  /**
   * The refusal: `retryAfter` is the time the lookups already queued take to
   * drain, after which this call would be the only one in its 3DEP phase.
   */
  #epqsBusy(startedAt: number, lookups: number, queued: number, drainMs: number): McpError {
    const retryAfter = Math.max(1, Math.ceil((queued * EPQS_MS_PER_LOOKUP) / 1_000));
    return timeout(
      `USGS 3DEP (EPQS) lookups queued by other calls (${queued}) and this call's ${lookups} would take about ${Math.ceil(drainMs / 1_000)} s at ${EPQS_STARTS_PER_SECOND} a second, more than the calls involved have left of their ${this.#budgetMs / 1_000} s sampling budgets, so this call sent no EPQS requests. The queued lookups drain in about ${retryAfter} s.`,
      {
        reason: 'sampling_deadline_exceeded',
        budgetMs: this.#budgetMs,
        elapsedMs: this.#now() - startedAt,
        provider: 'usgs_3dep',
        retryAfter,
      },
    );
  }

  #deadlineExceeded(startedAt: number, provider: Provider, cause?: unknown): McpError {
    const elapsedMs = this.#now() - startedAt;
    return timeout(
      `Elevation sampling ran out of its ${this.#budgetMs / 1_000} s budget after ${elapsedMs} ms, waiting on ${PROVIDER_NAMES[provider]}.`,
      { reason: 'sampling_deadline_exceeded', budgetMs: this.#budgetMs, elapsedMs, provider },
      cause === undefined ? undefined : { cause },
    );
  }
}

/** One unique (6-decimal) coordinate and what the providers said about it. */
interface Entry<T = ElevationValue> {
  answer?: T | undefined;
  needsOpenTopoData: boolean;
  point: LatLon;
}

/**
 * Rounds coordinates to 6 decimals and dedupes. `entries` holds each unique
 * point once, in first-seen order; `byInput[i]` is the entry for input point i.
 */
function dedupe<T = ElevationValue>(
  points: readonly LatLon[],
): { byInput: Entry<T>[]; entries: Entry<T>[] } {
  const byKey = new Map<string, Entry<T>>();
  const byInput = points.map((point) => {
    const rounded = { lat: roundTo(point.lat, 6), lon: roundTo(point.lon, 6) };
    const key = `${rounded.lat},${rounded.lon}`;
    let entry = byKey.get(key);
    if (!entry) {
      entry = { point: rounded, needsOpenTopoData: false };
      byKey.set(key, entry);
    }
    return entry;
  });
  return { entries: [...byKey.values()], byInput };
}

/**
 * Runs `task` over `items` in order with at most `limit` running, starting the
 * next item as one settles. Rejects with the first failure.
 */
async function forEachWindowed<T>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await task(items[next++] as T);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let start = 0; start < items.length; start += size)
    chunks.push(items.slice(start, start + size));
  return chunks;
}

/** A retry-ladder deadline or a request-pacer shed: both mean the call's budget ran out. */
function isBudgetExpiry(error: unknown): boolean {
  if (!(error instanceof McpError)) return false;
  const reason = error.data?.reason;
  return reason === 'retry_deadline_exceeded' || reason === 'pacer_shed';
}

/** Rounds an entry's answer to output precision; a point with no answer carries only its coordinates. */
function toSample({ point, answer }: Entry): Sample {
  if (!answer) return { lat: point.lat, lon: point.lon };
  return {
    lat: point.lat,
    lon: point.lon,
    elevation_m: roundTo(answer.elevation_m, 2),
    dataset: answer.dataset,
    ...(answer.resolution_m !== undefined && { resolution_m: roundTo(answer.resolution_m, 1) }),
    ...(answer.raster_id !== undefined && { raster_id: answer.raster_id }),
    ...(answer.acquisition_date !== undefined && { acquisition_date: answer.acquisition_date }),
  };
}

function countByDataset(entries: readonly Entry[]): Partial<Record<Dataset, number>> {
  const counts: Partial<Record<Dataset, number>> = {};
  for (const { answer } of entries) {
    if (answer) counts[answer.dataset] = (counts[answer.dataset] ?? 0) + 1;
  }
  return counts;
}

// --- Init / accessor / dispose ---

interface ElevationServices {
  epqs: UsgsEpqsClient;
  imageServer: UsgsImageServer;
  openTopoData: OpenTopoDataClient;
  sampler: ElevationSampler;
  separateSurvey: OpenTopoDataClient | undefined;
}

let _services: ElevationServices | undefined;

/**
 * Builds provider clients (with their production pacers) and the sampler.
 * Called from `createApp({ setup })`; `fetch` is the handler-level test seam.
 */
export function initElevationServices(
  config: Pick<ServerConfig, 'openTopoDataBaseUrl' | 'bathymetryDataset' | 'bathymetryBaseUrl'>,
  { fetch = globalThis.fetch }: { fetch?: typeof globalThis.fetch } = {},
): void {
  disposeElevationServices();
  const epqs = new UsgsEpqsClient({ fetch });
  const imageServer = new UsgsImageServer(fetch);
  const openTopoData = new OpenTopoDataClient({ fetch, baseUrl: config.openTopoDataBaseUrl });
  const { bathymetryBaseUrl, bathymetryDataset } = config;
  const separateSurvey =
    bathymetryDataset && bathymetryBaseUrl && !openTopoData.serves(bathymetryBaseUrl)
      ? new OpenTopoDataClient({ fetch, baseUrl: bathymetryBaseUrl })
      : undefined;
  _services = {
    epqs,
    imageServer,
    openTopoData,
    separateSurvey,
    sampler: new ElevationSampler({
      epqs,
      imageServer,
      openTopoData,
      bathymetry: bathymetryDataset
        ? { client: separateSurvey ?? openTopoData, dataset: bathymetryDataset }
        : undefined,
    }),
  };
}

/** The sampler built by {@link initElevationServices}. */
export function getElevationSampler(): ElevationSampler {
  if (!_services) {
    throw new Error('Elevation services not initialized; call initElevationServices() in setup().');
  }
  return _services.sampler;
}

/** Disposes every pacer. Called from `createApp({ teardown })`. */
export function disposeElevationServices(): void {
  if (!_services) return;
  _services.epqs.dispose();
  _services.imageServer.dispose();
  _services.openTopoData.dispose();
  _services.separateSurvey?.dispose();
  _services = undefined;
}
