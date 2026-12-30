# elevation-mcp-server — Design

## MCP Surface

### Tools

| Name | Description | Key Inputs | Annotations |
|:-----|:------------|:-----------|:------------|
| `elevation_get_points` | Look up ground elevation at 1–100 coordinates, in meters and feet, with the dataset and resolution behind every point. | `points`, `source` | `readOnlyHint: true`, `openWorldHint: true` |
| `elevation_get_profile` | Sample route waypoints and summarize distance, ascent, descent, elevation range and steepest grades, with optional leg totals and sample rows. | `path`, `samples`, `leg_breaks`, `include_samples`, `include_rasters`, `source` | `readOnlyHint: true`, `openWorldHint: true` |
| `elevation_get_grid` | Sample a regular node grid over a bounding box and report the highest and lowest sampled points, mean, and relief. | `south`, `west`, `north`, `east`, `rows`, `cols`, `include_rasters`, `source` | `readOnlyHint: true`, `openWorldHint: true` |
| `elevation_check_line_of_sight` | Decide whether terrain blocks the sightline between an observer and a target, with earth curvature and refraction. Report the minimum clearance and the limiting terrain point, required heights and first Fresnel zone clearance at a given frequency. A window refines part of the same line. | `observer`, `target`, `observer_height_m`, `target_height_m`, `earth_model`, `samples`, `water_surface_m`, `frequency_mhz`, `window_m`, `include_rasters`, `source` | `readOnlyHint: true`, `openWorldHint: true` |
| `elevation_get_bathymetry` | Sample an operator-configured self-hosted dataset in native units. | `points` | `readOnlyHint: true`, `openWorldHint: true` |

Auth scopes, for deployments running `MCP_AUTH_MODE=jwt|oauth`: `tool:<tool_name>:read` on each tool.

### Resources

The framework serves the terrain workflow guide at `skill://elevation-guide/SKILL.md`. There are no terrain-record resources; elevations are queried through tools.

### Prompts

None.

## Overview

`elevation-mcp-server` computes over terrain height: point elevations, route profiles with ascent and descent, area grids with high and low points, and terrain line-of-sight. Both upstreams are point-query services, so the profile, grid, and line-of-sight results are built in this server by sampling points and applying geometry.

Two keyless sources answer the point queries:

- **USGS 3DEP** through the Elevation Point Query Service (EPQS) and the 3DEP ImageServer: the 3D Elevation Program's seamless DEM. Live probes show it answers across the US and its territories (1 m and 5 m lidar-derived rasters, 1/9 and 1/3 arc-second seamless rasters) and across much of Canada and Mexico at 1 arc-second (about 30 m). EPQS takes one point per request, and the ImageServer accepts batches.
- **Open Topo Data**: the public instance at `api.opentopodata.org`, or an operator's self-hosted instance. Terrain queries request the dataset stack `srtm30m,mapzen`, so each point is answered by SRTM GL1 v3 (1 arc-second, about 30 m, land between 60°N and 56°S) and, where SRTM has no tile, by Mapzen terrain tiles v1.1 (a global 1 arc-second assembly of many sources, covering high latitudes, Antarctica, and ocean bathymetry). Up to 100 points per request. A private deployment can also select a separate bathymetry raster.

Audience: outdoor and route planners, drone and aviation dispatchers, civil engineers, hydrologists, radio and telecom planners, and agents doing spatial reasoning over terrain.

## Requirements

- Read-only and keyless. No caller or operator credentials.
- Every terrain elevation the server returns names the dataset that produced it (`usgs_3dep`, `srtm30m`, or `mapzen`): per point, per profile sample, per grid cell, per line-of-sight endpoint and limiting point. It also gives that dataset's resolution wherever the dataset has a single one; Mapzen's varies by region, so it is omitted.
- `source: 'auto'` (default) tries USGS 3DEP first and falls back to Open Topo Data only for points 3DEP does not cover. Availability failures do not fall back (Design Decisions §4).
- Terrain elevations in meters; feet alongside wherever a single value or a summary is reported. Distances in meters, grades in percent. Numeric fields name known units. A private survey’s `value` preserves the native reading because its units are unknown.
- Per-call caps: 100 points; 250 samples or grid cells. One tool call finishes inside a 45 s sampling budget.
- Upstream etiquette:
  - EPQS: paced at 6 concurrent requests and 10 request starts per second. It publishes no limit; the pacing is sized from measured latency (see API Reference).
  - ImageServer: up to 50 points per batch, two batch requests in flight per call and four active requests across calls. The batch phase has at most 10 s; catalog date enrichment has at most 4 s.
  - Open Topo Data's public instance: paced under its published limits. At most 100 locations per request, one request in flight, starts at least 1.1 s apart, and at most 1,000 requests in any trailing 24 hours per server process.
  - A call sends at most 3 Open Topo Data batches before retries (up to 250 points in batches of 100).
  - Each self-hosted instance gets 4 concurrent requests and no rate windows.
- Deployment: stdio and Streamable HTTP. No tool asks the caller for input mid-call, so no session-mode requirement. Workers-compatible in principle (no Tier 3 primitives), not a target.
- Terms and attribution:
  - **USGS 3DEP** data is a US federal government work, public domain (17 USC §105). Credit "U.S. Geological Survey, 3D Elevation Program" as a courtesy.
  - **Open Topo Data's public API** publishes no terms of service beyond its limits (100 locations per request, 1 call per second, 1,000 calls per day, per IP). The server software is MIT-licensed and self-hostable. Its maintainer points heavier users to self-hosting or to proxying through their own server, and offers whitelisting by email for research and small projects. An open-source server calling it on a user's behalf within those limits is within its intended use.
  - **SRTM GL1 v3** (`srtm30m`) is public domain (NASA/USGS).
  - **Mapzen terrain tiles** (`mapzen`) require the multi-source attribution in the tilezen/joerd attribution document. The server returns it verbatim whenever a Mapzen value is in the result (Shared output conventions § Enrichment; text under API Reference).
  - Hosting is permitted. A hosted instance on the public Open Topo Data instance shares one IP's daily allowance across all users (Known Limitations).

## User Goals

1. Look up ground elevation at one or many exact coordinates, with the resolution and provenance of each value → `elevation_get_points`.
2. Measure a route's total ascent, total descent, elevation range, and steepest grades → `elevation_get_profile`.
3. Survey an area's terrain: elevation grid, highest and lowest points, relief → `elevation_get_grid`.
4. Decide whether terrain blocks the view (or a radio path) between two points, and where → `elevation_check_line_of_sight`.
5. Identify local high and low points within a region → `elevation_get_grid` (`summary.highest` / `summary.lowest`), refined by re-gridding a smaller box.

## Tools — detail

### Shared input conventions

The tools share input schemas from `src/mcp-server/tools/shared/inputs.ts`.

**Point object** (`PointSchema`), used by `points[]`, `path[]`, `observer`, `target`:

| Field | Type | Notes |
|:------|:-----|:------|
| `lat` | `number`, −90…90 | Decimal degrees, WGS84. |
| `lon` | `number`, −180…180 | Decimal degrees, WGS84. |

- Wrapped in `z.preprocess(normalizePointKeys, z.object({...}))`. When `lat` is absent and `latitude` is present, it is moved to `lat`; when `lon` is absent and exactly one of `longitude` / `lng` / `long` is present, it is moved to `lon`. These mappings are one-to-one and meaning-preserving. `toJSONSchema` emits only the inner object, so the advertised schema stays `{lat, lon}`.
- The nested object is **not** strict: extra keys (a `name` or `elevation` carried over from another tool's output) are stripped. `lat` and `lon` stay required, so a misspelled coordinate key still fails by name.
- Rejected, not normalized: `[lat, lon]` tuples and `"lat,lon"` strings. GeoJSON orders coordinates `[lon, lat]`, so the order cannot be inferred with certainty. Out-of-range values (for example `lon: 200`) are rejected too, not wrapped, since a swapped lat/lon pair produces the same symptom.
- The coordinate schema takes numbers. MCP argument repair also accepts unambiguous numeric strings for canonical `lat` and `lon` keys.

**`source`** (`SourceSchema`) applies to the four terrain tools.

| Value | Meaning |
|:------|:--------|
| `auto` (default) | USGS 3DEP for points inside the 3DEP coverage envelope (Services § Coverage envelope); Open Topo Data for points outside it and for 3DEP misses. |
| `usgs_3dep` | USGS 3DEP only. A point 3DEP cannot answer returns no data. The envelope is not applied: every point is queried. |
| `opentopodata` | Open Topo Data only (SRTM, then Mapzen where SRTM has no tile). Use for values from one provider across the 3DEP coverage edge, or when 3DEP is down. |

- `.describe('Elevation source: auto (default) uses USGS 3DEP where it has data and Open Topo Data (SRTM, with Mapzen terrain tiles where SRTM has no data) for the rest; usgs_3dep uses 3DEP only; opentopodata uses Open Topo Data only. Case is ignored and spaces or hyphens read as underscores, so USGS-3DEP and open topo data are accepted; 3dep, usgs, and epqs are also aliases for usgs_3dep.')`
- `z.preprocess(normalizeSource, z.enum(['auto','usgs_3dep','opentopodata']).default('auto'))`. `normalizeSource` maps `''` to `undefined` (so the default applies), then trims, lowercases, and replaces `-` and spaces with `_`, then applies the alias table `3dep → usgs_3dep`, `usgs → usgs_3dep`, `epqs → usgs_3dep`, `open_topo_data → opentopodata`. Each alias names exactly one source (Design Decisions §30). The table is a `Map`, so a name inherited from `Object.prototype` (`constructor`, `__proto__`) matches nothing and reaches the enum as the string it is.

**Optional numeric and boolean inputs** use `blankAsUnset` so an empty string reaches the field default or optional branch. By default the wrapper repairs a canonical decimal or lowercase `true`/`false` string after trimming, only when the repaired value passes the field schema. Alternate numeric spellings such as `01` and `1e3` stay invalid. `ELEVATION_REPAIR_OPTIONAL_SCALARS=false` turns this repair off. The optional source and earth-model enums normalize their own input.

**Bounded arrays** (`points`, `path`) use `boundedArray(item, min, max)` = `z.preprocess((v, ctx) => { if (Array.isArray(v) && v.length > max) ctx.addIssue({ code: 'too_big', origin: 'array', maximum: max, inclusive: true }); return v; }, z.array(item).min(min).max(max))`. An oversized list fails with its one `too_big` issue and no element issues, never one issue per bad field of a 10,000-item paste: an issue raised in the preprocess step stops the pipe before the array parses any element. Zod's own `.max()` check runs only after every element has been parsed, and slicing to `max + 1` first still left about 200 issues for a 10,000-point invalid paste. The inner `.max(max)` never fires but stays, so `tools/list` still advertises `items`, `minItems`, and `maxItems`. `points` first wraps a bare point object into a one-element array.

**Profile and sightline sample counts** use `sampleCountInput()` and advertise a maximum of 250. Requests from 251 to 1,000 are accepted by default, sampled at 250, and disclosed in the notice. `ELEVATION_CLAMP_LIMITS=false` restores rejection above 250. Counts over 1,000 are rejected in either mode.

### Shared output conventions

- **Provenance**: `dataset` is `'usgs_3dep' | 'srtm30m' | 'mapzen'` on every terrain value with data. `usgs_3dep` comes from EPQS or the 3DEP ImageServer; `srtm30m` and `mapzen` come from Open Topo Data. `resolution_m` is the answering raster's ground spacing in meters:
  - `usgs_3dep`: from the answering USGS raster’s `resolution`, normalized the same way for EPQS and ImageServer samples (Services § `UsgsEpqsClient`).
  - `srtm30m`: 30.9 (1 arc-second of latitude).
  - `mapzen`: omitted. Its 1 arc-second grid is interpolated in places from much coarser sources (about 1.8 km over the open ocean), so no single figure is true.
- **Rounding** uses 6 decimals for coordinates, 2 for `elevation_m` and clearance in meters, and 1 for `elevation_ft` (international foot, m / 0.3048), grades, distances and `resolution_m`. EPQS returns 9 decimals, which is far below any DEM's vertical accuracy. The public terrain stack returns whole meters. Private survey values retain the precision returned by the instance.
- **Fine spacing** preserves distinct sample positions. A profile with any gap under 0.1 m reports all distances to 12 significant digits. Grid spacing uses the same precision on each axis below 0.1 m. Sightlines with spacing below 0.1 m or a partial window report the interval to 12 significant digits and retain unrounded interior distances. A full sightline with fine spacing also preserves the exact endpoint for reuse as a window bound. This precision describes the geometry, not the resolution of the elevation source.
- **Absent stays absent**: a point or sample with no data omits `elevation_m` / `dataset` / `resolution_m` (grid cells use `null` to keep matrix positions). No value is coerced to 0.
- **Water**: Mapzen values below 0 m are reported as received, not treated as no data. Over open water they are sea-floor depths, not the water surface. Each tool's notices flag them, and line of sight measures clearance over them to the sea surface (Computation § Line of sight). USGS 3DEP values below 0 m are reported as received too: bay-floor bathymetry where 3DEP carries it (San Francisco Bay, Mobile Bay), dry land below sea level (Death Valley), or a water surface below it (Salton Sea), and EPQS marks none of them as which. Line of sight uses them as received and says so in a notice; its `water_surface_m` sets a water level that every sample is measured to instead (Design Decisions §50).
- **3DEP collection dates** describe a raster's collection period. A location can have been surveyed earlier than the end of that period. Decode valid year, month or day values as `YYYY`, `YYYY-MM` or `YYYY-MM-DD`. Omit zero and invalid values. Discard a start that falls entirely after the end. Keep overlapping partial periods, such as a start of `2008-10-25` with an end of `2008-10`.
- **Computed 3DEP coverage** counts sampled positions, including repeats and both sightline endpoints. With any 3DEP hits, `acquisition_range.samples_without_dates` counts hits lacking a usable end, including EPQS fallbacks. Only dated hits contribute to `earliest` (start or, if missing, end) and `latest` (end). Compare the first possible days for the lower bound and last possible days for the upper bound. Preserve the published precision, preferring the coarser value on a tied bound. Omit both bounds when none qualify.
- **Named rasters** appear on request (`include_rasters: true`) as `rasters[]` with `name`, optional `start_date` and `end_date`, and `samples`, most samples first. A name can span distinct date pairs, so group on all three values. Break ties by name, start and end. Append `Raster name unavailable for {n} USGS 3DEP sample(s).` to the notice for unnamed hits on request. Omit the list when no names are available. Open Topo Data and misses contribute to neither field. The same data appears in text.
  - No upstream error text reaches either surface or the client's log stream. EPQS miss bodies, both providers' error bodies, and a dataset name Open Topo Data was not asked for are replaced by this server's own messages. `ctx.log`, which the client also receives as `notifications/message`, records only their byte length and kind at `debug`; their first 200 characters go to the process log alone (Design Decisions §47). Nor do HTTP reason phrases, raw header text, or redirect targets reach the caller: a failure names an unexpected status by number only. `format()` prints no URLs.
- **Failure scope**: a coverage miss leaves that point or sample without data. Failed or unresolved ImageServer samples use EPQS, and unavailable catalog dates are omitted with a notice. A required EPQS or Open Topo Data lookup that fails aborts the remaining work and fails the whole call with a declared reason (Design Decisions §23).
- **Enrichment**: each terrain tool declares `notice`, `attribution`, and `vertical_reference`:
  - `notice: z.string().optional()` (kind `notice`): the fragments listed per tool. All conditions are evaluated, and matching fragments are joined with a space in the order listed.
  - `vertical_reference: z.string()`, required, rendered with the `Vertical reference` enrichment trailer on both surfaces. One contextual entry per answering dataset: public SRTM uses EGM96; NAVD88 is typical for 3DEP in the conterminous US, but the exact returned raster reference is unverified and can vary elsewhere; Mapzen and self-hosted Open Topo Data references are unknown/variable. No-data-only results establish no height reference. Heights are returned without transformation; mixed datasets are not normalized to a common datum. Sources: [USGS SRTM specification](https://www.usgs.gov/centers/eros/science/usgs-eros-archive-digital-elevation-shuttle-radar-topography-mission-srtm), [USGS DEM reference FAQ](https://www.usgs.gov/faqs/what-projection-horizontal-datum-vertical-datum-and-resolution-a-usgs-digital-elevation-model).
  - `attribution: z.string()`, **required**, rendered with `enrichmentTrailer: { attribution: { label: 'Sources' } }`. The handler writes it with `ctx.enrich({ attribution: attributionFor(samples) })` immediately after the sampler resolves, before any `ctx.fail` check or notice branch, so every success path carries it. `attributionFor()` (`src/services/elevation/attribution.ts`) joins one line per dataset that answered at least one value, in this order:
    - `usgs_3dep`: `USGS 3D Elevation Program (3DEP), courtesy of the U.S. Geological Survey (public domain).`
    - `srtm30m`: `SRTM GL1 v3 via Open Topo Data, courtesy of the U.S. Geological Survey and NASA (public domain).`
    - `mapzen`: `Mapzen terrain tiles via Open Topo Data:` followed by the required attribution block (API Reference § Open Topo Data), verbatim, as one paragraph.
    - When no dataset answered: `No dataset returned elevation data.`
  - Point batches serve a bounded prefix and disclose counts and a continuation index; computed tools retain their existing sample and dimension limits.

### `elevation_get_points`

**Description:** "Look up ground elevation at up to 100 coordinates in one call, in meters and feet, with the dataset and resolution behind every point. Inside USGS 3DEP coverage (the US and its territories, plus much of Canada and Mexico) values come from 3DEP at 1–30 m resolution. Elsewhere they come from Open Topo Data: SRTM at about 30 m on land between 60°N and 56°S, and Mapzen terrain tiles beyond SRTM's coverage and over the ocean, where values below 0 m are sea-floor depths. A point with no data in any queried dataset returns status no_data instead of failing the call."

| Param | Type | Maps to | Notes |
|:------|:-----|:--------|:------|
| `points` | array, 1–1,000 submitted positions | EPQS `x`/`y`; Open Topo Data `locations` | A bare point is wrapped into one position. Length is checked before any element parse; only the first 100 are validated and sampled, with coordinate aliases accepted. An invalid prefix fails the whole call; an invalid tail is validated only on resubmission. Duplicate coordinates (after 6-decimal rounding) are queried once and answered at every served position. |
| `source` | `SourceSchema` | routing | See Shared input conventions. |

**Output:**

| Field | Type | Notes |
|:------|:-----|:------|
| `points[]` | array, same order as the served prefix | One entry per processed position, at most 100. |
| `requested_points`, `processed_points`, `remaining_points` | integer | Submitted, served, and unserved position counts, including duplicates and coverage misses. |
| `next_offset` | integer or null | Zero-based index immediately after this call's served prefix, or null when exhausted. Continue with `originalPoints.slice(next_offset)`, where `originalPoints` is the array submitted in this call; each next slice uses the newly submitted array. No stored cursor or offset parameter. Both surfaces disclose the 100-position cap and unvalidated tail. |
| `points[].lat`, `points[].lon` | number | Echo of the input, 6 decimals. |
| `points[].status` | `'ok' \| 'no_data'` | `no_data` when no queried dataset had a value. |
| `points[].elevation_m` | number, optional | Absent on `no_data`. |
| `points[].elevation_ft` | number, optional | Absent on `no_data`. |
| `points[].dataset` | `'usgs_3dep' \| 'srtm30m' \| 'mapzen'`, optional | Which dataset answered. Absent on `no_data`. |
| `points[].resolution_m` | number, optional | Approximate ground spacing of the answering raster. Absent on `no_data` and for `mapzen`. |
| `points[].raster_id` | number, optional | EPQS `rasterId` for 3DEP. USGS can reassign the row number. |
| `points[].raster_name` | string, optional | 3DEP project or tile label. |
| `points[].acquisition_start_date`, `points[].acquisition_date` | string, optional | Collection start and end at catalog precision. The notice counts missing ends. |
| `points_with_data` | number | Count of `ok` points. |
| `source_mode` | `'auto' \| 'usgs_3dep' \| 'opentopodata'` | Echo of the applied `source` (default `auto`). |

`format()` reports coverage, source mode and continuation counts, then each input position, status, elevation, dataset, resolution, raster ID, name and collection dates. Missing terrain values show `no data`, Mapzen resolution shows `varies`, and absent ID and date cells show a dash. Named rasters are listed by point number. The `Sources:` line comes from the `attribution` enrichment trailer.

**Notice fragments:**

| Condition | Fragment |
|:----------|:---------|
| `source_mode = usgs_3dep` and any `no_data` | `{n} point(s) have no USGS 3DEP data; re-call elevation_get_points with source auto to fill them from Open Topo Data.` |
| `source_mode = auto` and any `no_data` | `{n} point(s) returned no elevation from any queried dataset; the Open Topo Data instance this server uses has no coverage there.` |
| `source_mode = opentopodata` and any `no_data` | `{n} point(s) returned no elevation from any queried dataset; the Open Topo Data instance this server uses has no coverage there. Re-call elevation_get_points with source auto to query both providers for the point(s) without data.` |
| Any `mapzen` point below 0 m | `{n} point(s) come from Mapzen with values below 0 m; over open water these are sea-floor depths, not the water surface.` |
| `usgs_3dep` and an Open Topo Data dataset both answered | `Values come from USGS 3DEP ({a} points, lidar-derived bare earth at 1–30 m) and Open Topo Data ({b} points, SRTM and Mapzen at about 30 m); compare elevations across the two with care, or re-call elevation_get_points with source opentopodata to take every value from Open Topo Data.` |
| A 3DEP hit has no usable catalog date | `Acquisition date unavailable for {n} USGS 3DEP point(s).` |

**Error contract:**

| reason | code | when | recovery | flags |
|:-------|:-----|:-----|:---------|:------|
| `usgs_unavailable` | `ServiceUnavailable` | `USGS 3DEP failed: a server error, rate limit, network error, or timeout that outlasted the retries (retryable), or a client error or unexpected status that retrying cannot fix (not retryable).` | `USGS 3DEP did not answer or rejected the request. If the error is marked retryable, retry elevation_get_points in a minute; either way, re-call it with source opentopodata to use SRTM and Mapzen data (about 30 m) instead.` | `thrownBy: 'service'`; no contract `retryable`, since the client sets `data.retryable` per failure (true for 5xx, 408, 429, timeouts, network errors; false for other 4xx, 501, an unexpected status, and a disposed pacer) |
| `opentopodata_unavailable` | `ServiceUnavailable` | `Open Topo Data failed: a server error, network error, timeout, or unreadable response that outlasted the retries (retryable), or an unexpected status that retrying cannot fix (not retryable).` | `Open Topo Data did not answer or rejected the request. If the error is marked retryable, retry elevation_get_points in a minute; either way, re-call it with source usgs_3dep when the points lie inside USGS 3DEP coverage.` | `thrownBy: 'service'`; no contract `retryable`, for the same reason (false for an unexpected status such as 405 or 501, and a disposed pacer) |
| `opentopodata_rate_limited` | `RateLimited` | Open Topo Data kept answering HTTP 429 through the retries, or asked for a wait over 8 s. `data.retryAfter` is the upstream's `Retry-After` in seconds, when it sent a parseable one of at most a day. | `Open Topo Data is refusing this server's requests as rate limited. The public instance allows 1 request per second and 1,000 per day per network address, shared with any other client at that address; a self-hosted instance sets its own limits. Retry elevation_get_points in a few minutes, or re-call it with source usgs_3dep for points inside USGS 3DEP coverage.` | `retryable: true`, `severity: 'warning'`, `thrownBy: 'service'` |
| `opentopodata_daily_limit` | `RateLimited` | `Only on the public Open Topo Data instance: this server has sent it 1,000 requests in the trailing 24 hours, so no request was sent.` `data.retryAfter` is the seconds until a request slot frees. | `This server has used the public Open Topo Data instance's 1,000 requests for the past 24 hours; capacity returns as those requests age out (see retryAfter). Re-call elevation_get_points with source usgs_3dep for points inside USGS 3DEP coverage, or ask the server operator to set OPENTOPODATA_BASE_URL to a self-hosted Open Topo Data instance.` | `retryable: false`, `severity: 'warning'`, `thrownBy: 'service'` |
| `opentopodata_config_rejected` | `ConfigurationError` | `The Open Topo Data instance answered 401, 403, or 404, a redirect from a self-hosted instance, a 400 naming a dataset it lacks or a location limit below 100, or a 200 naming a dataset this server did not request.` | `The Open Topo Data instance at OPENTOPODATA_BASE_URL cannot serve this server's requests (a wrong or redirecting URL, a missing or misconfigured srtm30m or mapzen dataset, or a per-request location limit under 100), which the server operator must fix. Meanwhile re-call elevation_get_points with source usgs_3dep for points inside USGS 3DEP coverage.` | `retryable: false`, `thrownBy: 'service'` |
| `sampling_deadline_exceeded` | `Timeout` | The call's 45 s sampling budget ran out (a retry deadline, or a wait in either provider's request queue), or the USGS 3DEP lookups other calls had queued, plus this call's, would not drain within the calls' budgets, so it sent none and `data.retryAfter` gives the seconds until the queued lookups drain. The message and `data.provider` (`usgs_3dep` or `opentopodata`) name the provider it ran out waiting on (Design Decisions §45 for the refusal). | `If the budget ran out waiting on USGS 3DEP, re-call elevation_get_points with fewer points, since each 3DEP point is its own upstream request, or, when the error carries retryAfter (other calls held 3DEP), retry it after that many seconds; if it ran out waiting on Open Topo Data, retry in a minute, or re-call it with source usgs_3dep for points inside USGS 3DEP coverage.` | `thrownBy: 'service'` |

No caller-input reasons: input shape is enforced by the schema, and a miss is a result, not an error.

### `elevation_get_bathymetry`

This read-only tool is disabled unless the operator names one dataset on a self-hosted instance. It accepts the same `points` input as `elevation_get_points`, with the same prefix validation, counts and `next_offset` continuation. Callers cannot supply a host or change the dataset.

- `POST {surveyBaseUrl}/v1/{encodedDataset}` uses the terrain request body with `interpolation: "bilinear"`. Neighboring cells can blend and mask a shallow spot. [Open Topo Data](https://www.opentopodata.org/api/) rounds interpolated values to the nearest integer for integer rasters. Both result surfaces warn that the sample can differ from the nearest cell and cannot establish minimum depth.
- `requested_dataset` identifies the configured dataset. Each `ok` point retains its coordinates, the answering `dataset` and the signed, finite raster `value`. A null reading yields `no_data` without a value. The operator must configure NODATA in the source raster.
- The text and structured results identify units, sign convention and vertical reference as unknown. A dataset name cannot establish these properties, water coverage or clearance against a chart datum.
- Query the named dataset directly. Open Topo Data expands a group into its child rasters before sampling. If any hit names a different dataset, check `GET {surveyBaseUrl}/datasets` once within the sampling deadline and require every hit to name a listed child of that group. Never fall back to the terrain stack or USGS.
- Failures use `opentopodata_config_rejected`, `opentopodata_unavailable`, `opentopodata_rate_limited` or `sampling_deadline_exceeded`. Missing data alone is a successful point result.

### `elevation_get_profile`

The profile samples the submitted polyline, favoring requested leg breaks and then other waypoints. It reports distance, ascent and descent, elevation range and extreme grades. The totals depend on the sample positions. Over open water, Mapzen elevations are sea-floor depths.

| Param | Type | Maps to | Notes |
|:------|:-----|:--------|:------|
| `path` | `boundedArray(PointSchema, 2, 1000)` | geometry | `.describe('Route vertices in travel order, 2–1,000 {lat, lon} objects in decimal degrees (WGS84). Consecutive duplicate vertices are ignored.')` |
| `samples` | `sampleCountInput(2, 'elevation_get_profile')` | sample count | 2–250 including endpoints, default 100. Profile resampling keeps the effective count fixed. |
| `leg_breaks` | optional integer array | leg boundaries | Zero-based indices into the submitted path. Process in route order and ignore endpoints and repeats. Empty input is equivalent to omission. Reject fractional and out-of-range indices before sampling with `invalid_arguments` and the submitted index range. |
| `include_rasters` | boolean, default `false` | output shape | List named 3DEP rasters with their collection dates and sample counts. |
| `include_samples` | `blankAsUnset(z.boolean().default(true))` | output shape | `.describe('Return the per-sample profile (default true). false omits samples and the sample table; the summary, spacing, coverage counts, datasets, notices, and attribution are unchanged, still computed from every sample.')`. Changes only what is returned: every sample is still requested and fed to the summary and notices (Design Decisions §36). |
| `source` | `SourceSchema` | routing | |

**Output:**

| Field | Type | Notes |
|:------|:-----|:------|
| `samples[]` | array, length = `samples`, optional | In route order. Absent when `include_samples` is false. |
| `samples[].distance_m` | number | Cumulative distance along the route from the first vertex. |
| `samples[].vertex_index` | integer, optional | Zero-based submitted index at a sampled vertex, including endpoints and vertices without data. A consecutive duplicate run keeps its first index. |
| `samples[].lat`, `samples[].lon` | number | Sample location. |
| `samples[].elevation_m` | number, optional | Absent when no dataset had data. |
| `samples[].grade_pct` | number, optional | Grade from the previous sample with data to this one; absent on the first sample with data and on samples without data. |
| `samples[].dataset` | enum, optional | Provenance per sample. |
| `samples[].resolution_m` | number, optional | Absent for `mapzen`. |
| `summary.total_distance_m` | number | Route length. |
| `summary.start_elevation_m`, `summary.end_elevation_m` | number | First and last sample with data (always present: a call with no sample with data fails with `no_coverage`). |
| `summary.net_change_m` | number | End minus start. |
| `summary.ascent_m`, `summary.descent_m`, `summary.ascent_ft`, `summary.descent_ft` | number | Descent reported positive. 0 when fewer than 2 samples have data. |
| `summary.min_elevation_m`, `summary.max_elevation_m`, `summary.min_elevation_ft`, `summary.max_elevation_ft` | number | Over samples with data. |
| `summary.highest_point`, `summary.lowest_point` | `{ lat, lon, distance_m, elevation_m }` | First occurrence on ties. |
| `summary.max_grade_pct`, `summary.min_grade_pct` | number, optional | Largest and smallest grade: the steepest climb and the steepest descent (negative) on a route that does both. On a route that only descends, `max_grade_pct` is the gentlest descent, so it is negative too. Absent with fewer than 2 samples with data. |
| `summary.max_grade_distance_m`, `summary.min_grade_distance_m` | number, optional | `distance_m` of the sample each extreme grade leads to (the grade runs from the previous sample with data), first on ties of the unrounded grade. Present with its grade. |
| `sample_interval_m` | number | Mean spacing `total_distance_m / (samples − 1)`. |
| `legs[]` | optional array | For requested interior breaks, one row per resulting leg. `from_vertex` and `to_vertex` are submitted indices. Each row has `distance_m` and `missing_samples`, plus `ascent_m` and `descent_m` when measured. |
| `acquisition_range`, `rasters` | optional object and array | See Shared output conventions for 3DEP date coverage and grouping. |
| `vertices` | number | Vertices after dropping consecutive duplicates. |
| `samples_with_data`, `missing_samples` | number | |
| `datasets_used` | `{ usgs_3dep: number, srtm30m: number, mapzen: number }` | Sample counts per dataset. |
| `resolution_m_range` | `{ min_m: number, max_m: number }`, optional | Over samples that report a resolution; absent when none does (all Mapzen). |
| `source_mode` | enum | Applied `source`. |

`format()` reports the summary, coverage, mean spacing and datasets, with a list of named rasters and tables for requested legs and sample rows. Omitting samples leaves the leg and raster results intact. The total count is `samples_with_data + missing_samples`.

**Notice fragments:**

| Condition | Fragment |
|:----------|:---------|
| Requested `samples` exceeds 250 | `Samples clamped from {requested} to the 250-sample cap.` The notice also suggests splitting the route into shorter calls. |
| Retained vertices skipped to preserve spacing | Count skipped vertices and suggest `elevation_get_points` for spot heights. |
| Requested interior breaks skipped | Identify the submitted indices where legs merged. |
| `missing_samples > 0` | `{k} of {n} samples have no data; ascent, descent, and grades bridge those gaps and may be understated.` When `source_mode ≠ auto`, followed by `Re-call elevation_get_profile with source auto to query both providers for the sample(s) without data.` |
| `usgs_3dep` and an Open Topo Data dataset both used | `The route crosses the USGS 3DEP coverage edge ({a} samples from USGS 3DEP, {b} from Open Topo Data), so ascent and descent mix 1–30 m lidar-derived values with 30 m SRTM-class values; re-call elevation_get_profile with source opentopodata for a profile from one provider.` |
| Any `mapzen` sample below 0 m | `{k} samples come from Mapzen with values below 0 m, which over open water are sea-floor depths; ascent, descent, and the lowest point include them.` |
| `resolution_m_range` present and `sample_interval_m < resolution_m_range.min_m` | Compare the interval with the finest resolution and suggest fewer samples. When spacing varies, qualify the comparison as a mean. |
| `resolution_m_range` present and `sample_interval_m > 20 × resolution_m_range.min_m` and `sample_interval_m > 30` | Compare the interval with the finest resolution, using the mean when spacing varies. Suggest raising the count or splitting the route. At 250, suggest only splitting. |

Compare spacing with the finest source so a coarse stretch cannot suppress guidance about finer terrain. At the cap, suggest splitting the route. Sampling each section more densely can change the cumulative ascent and descent.

**Error contract:** the service reasons from `elevation_get_points` with this tool's own deadline recovery, plus three handler reasons.

| reason | code | when | recovery | flags |
|:-------|:-----|:-----|:---------|:------|
| `degenerate_path` | `ValidationError` | After dropping consecutive duplicates, fewer than 2 vertices remain, or the route length is under 1 m. | `The path has no usable length because its vertices are the same point or under 1 m apart. Supply vertices spanning at least 1 m, or use elevation_get_points for a single location.` | `severity: 'notice'` |
| `antipodal_path` | `ValidationError` | A retained segment's endpoints are antipodal; checked before sampling, including endpoint-only profiles. `start_index` and `end_index` identify submitted vertices. | `Re-call elevation_get_profile with an intermediate waypoint between the identified path vertices to choose the intended route.` | `severity: 'notice'` |
| `no_coverage` | `NotFound` | No sample returned an elevation. | `No sample along the route returned an elevation. If the call used source usgs_3dep or opentopodata, re-call elevation_get_profile with source auto to query both providers; under auto, no dataset this server queries covers the route, so check one vertex with elevation_get_points to confirm.` | `severity: 'notice'` |
| `sampling_deadline_exceeded` | `Timeout` | 45 s budget spent, or refused with `data.retryAfter` before EPQS fallback while other calls held the queue (as `elevation_get_points`). | `If the budget ran out waiting on USGS 3DEP, re-call elevation_get_profile with fewer samples or a shorter route, or retry after the indicated number of seconds when the error carries retryAfter. If it ran out waiting on Open Topo Data, retry in a minute or re-call with source usgs_3dep for a route inside USGS 3DEP coverage.` | `thrownBy: 'service'` |
| `usgs_unavailable`, `opentopodata_unavailable`, `opentopodata_rate_limited`, `opentopodata_daily_limit`, `opentopodata_config_rejected` | as `elevation_get_points` | | Same recovery strings, with `elevation_get_points` replaced by `elevation_get_profile`. | as `elevation_get_points` |

### `elevation_get_grid`

**Description:** "Sample a regular grid of terrain elevations across a bounding box and report the highest and lowest sampled points, the mean elevation, and the relief, plus the full elevation matrix with each cell's dataset. Values are point samples at grid nodes (box edges included), not cell averages, so a summit between nodes is missed; to refine a candidate high or low point, call again with a smaller box around it. Over open water, Mapzen cells are sea-floor depths. Rows times columns may not exceed 250."

| Param | Type | Maps to | Notes |
|:------|:-----|:--------|:------|
| `south` | `number`, −90…90 | geometry | `.describe('Southern edge latitude, decimal degrees.')` |
| `west` | `number`, −180…180 | geometry | `.describe('Western edge longitude, decimal degrees. Must be less than east; a box crossing longitude 180 must be split into two calls.')` |
| `north` | `number`, −90…90 | geometry | `.describe('Northern edge latitude, decimal degrees. Must be greater than south.')` |
| `east` | `number`, −180…180 | geometry | `.describe('Eastern edge longitude, decimal degrees.')` |
| `rows` | `blankAsUnset(z.number().int().min(2).max(25).default(10))` | node rows | `.describe('Grid rows, north to south, edges included (2–25, default 10). rows × cols must be at most 250.')` |
| `cols` | `blankAsUnset(z.number().int().min(2).max(25).default(10))` | node columns | `.describe('Grid columns, west to east, edges included (2–25, default 10). rows × cols must be at most 250.')` |
| `include_rasters` | boolean, default `false` | output shape | List named 3DEP rasters with their collection dates and sample counts. |
| `source` | `SourceSchema` | routing | |

Flat edge parameters instead of a `bbox` array: bbox arrays come in incompatible orders (`[west, south, east, north]` in GeoJSON, `[south, west, north, east]` elsewhere), so named edges remove the ambiguity.

**Output:**

| Field | Type | Notes |
|:------|:-----|:------|
| `south`, `west`, `north`, `east` | number | Echo. |
| `rows`, `cols` | number | Applied values. |
| `latitudes_deg` | `number[]` (length `rows`) | Row 0 is `north`. |
| `longitudes_deg` | `number[]` (length `cols`) | Column 0 is `west`. |
| `row_spacing_m`, `col_spacing_m` | number | North-south node spacing; east-west spacing at the box's center latitude. |
| `elevations_m` | `(number \| null)[][]` | `[row][col]`, rows north→south, columns west→east; `null` = no data. |
| `cell_datasets` | `('usgs_3dep' \| 'srtm30m' \| 'mapzen' \| null)[][]` | Same indexing; provenance per cell. |
| `summary.highest`, `summary.lowest` | `{ lat, lon, row, col, elevation_m, elevation_ft }` | First in row-major order on ties. |
| `summary.mean_elevation_m` | number | Arithmetic mean over cells with data. |
| `summary.relief_m`, `summary.relief_ft` | number | Highest minus lowest. |
| `cells_with_data`, `missing_cells` | number | |
| `datasets_used` | `{ usgs_3dep: number, srtm30m: number, mapzen: number }` | |
| `resolution_m_range` | `{ min_m, max_m }`, optional | Absent when no cell reports a resolution. |
| `acquisition_range`, `rasters` | optional object and array | See Shared output conventions for 3DEP date coverage and grouping. |
| `source_mode` | enum | |

`format()`: summary block, then the elevation matrix as a markdown table (header row of longitudes, first column of latitudes, values in m, `–` for null). Then provenance: `all cells usgs_3dep` / `all cells srtm30m` / `all cells mapzen` (the dataset id, as `cell_datasets` carries it) when uniform, otherwise a second matrix of `U` / `S` / `M` / `–` codes with a legend naming each id.

**Notice fragments:**

| Condition | Fragment |
|:----------|:---------|
| `missing_cells > 0` | `{k} of {n} cells have no data (null); summary values cover only cells with data.` When `source_mode ≠ auto`, followed by `Re-call elevation_get_grid with source auto to query both providers for the cell(s) without data.` |
| `usgs_3dep` and an Open Topo Data dataset both used | `The box spans the USGS 3DEP coverage edge ({a} cells from USGS 3DEP, {b} from Open Topo Data); the highest and lowest points compare values of different resolution and surface model.` |
| Any `mapzen` cell below 0 m | `{k} cells come from Mapzen with values below 0 m, which over open water are sea-floor depths; summary.lowest and the mean include them.` |
| `resolution_m_range` present and `row_spacing_m` or `col_spacing_m` > 20 × `resolution_m_range.min_m` | Report spacing against the finest source and suggest re-gridding around `summary.highest` or `summary.lowest`. |

**Error contract:**

| reason | code | when | recovery | flags |
|:-------|:-----|:-----|:---------|:------|
| `invalid_bbox` | `ValidationError` | `south >= north` or `west >= east`. | `Set south below north and west below east in decimal degrees; for a box crossing longitude 180, call elevation_get_grid twice, once on each side of the antimeridian.` | `severity: 'notice'` |
| `too_many_cells` | `ValidationError` | `rows × cols > 250`. The thrown message states the product: `rows × cols is {rows} × {cols} = {n}; the limit is 250.` | `Re-call elevation_get_grid with rows × cols at most 250, for example 15 × 15 or 10 × 25, or split the area into several boxes.` | `severity: 'notice'` |
| `no_coverage` | `NotFound` | No cell returned an elevation. | `No grid node returned an elevation. If the call used source usgs_3dep or opentopodata, re-call elevation_get_grid with source auto to query both providers; under auto, no dataset this server queries covers the box, so check a point inside it with elevation_get_points to confirm.` | `severity: 'notice'` |
| `sampling_deadline_exceeded` | `Timeout` | 45 s budget spent, or refused with `data.retryAfter` before EPQS fallback while other calls held the queue (as `elevation_get_points`). | `If the budget ran out waiting on USGS 3DEP, re-call elevation_get_grid with fewer rows or columns, or retry after the indicated number of seconds when the error carries retryAfter. If it ran out waiting on Open Topo Data, retry in a minute or re-call with source usgs_3dep for a box inside USGS 3DEP coverage.` | `thrownBy: 'service'` |
| `usgs_unavailable`, `opentopodata_unavailable`, `opentopodata_rate_limited`, `opentopodata_daily_limit`, `opentopodata_config_rejected` | as `elevation_get_points` | | Same recovery strings, naming `elevation_get_grid`. | as `elevation_get_points` |

The 250-cell product limit is enforced in the handler (`ctx.fail('too_many_cells', …)`), not the schema, so the caller gets this tool's recovery rather than a generic argument rejection; the per-dimension 2–25 bounds stay in the schema because they are structural.

### `elevation_check_line_of_sight`

**Description.** Evaluate terrain and optional Fresnel clearance between two fixed endpoints, with earth curvature, refraction and water handling. Return the first obstruction, limiting points and the height needed at either end. A closed window can refine one section on the same sightline. The result describes sampled terrain and can miss narrower ridges, vegetation or structures.

| Param | Type | Maps to | Notes |
|:------|:-----|:--------|:------|
| `observer` | `PointSchema` | endpoint A | `.describe('Observer location as {lat, lon} in decimal degrees (WGS84).')` |
| `target` | `PointSchema` | endpoint B | `.describe('Target location as {lat, lon} in decimal degrees (WGS84).')` |
| `observer_height_m` | `blankAsUnset(z.number().min(0).max(10000).default(1.7))` | eye or antenna height | `.describe('Observer eye or antenna height above ground, meters (default 1.7, standing eye height).')` |
| `target_height_m` | `blankAsUnset(z.number().min(0).max(10000).default(0))` | target height | `.describe('Target height above ground, meters (default 0, the ground itself). Set it for a tower, building top, or second antenna.')` |
| `earth_model` | `z.preprocess(normalizeEarthModel, z.enum(['flat','geometric','optical','radio']).default('optical'))`; `normalizeEarthModel` maps `''` to `undefined`, then trims and lowercases | refraction coefficient κ | `.describe('Earth model: flat ignores curvature; geometric applies curvature without refraction; optical applies standard visible-light refraction (coefficient 0.13, default); radio applies the standard 4/3-earth radio refraction (coefficient 0.25).')` |
| `samples` | `sampleCountInput(3, 'elevation_check_line_of_sight')` | total count | Includes both original endpoints and both window bounds, counting shared endpoints once. |
| `window_m` | optional `{ start_m, end_m }` | closed interval in meters from the observer | 0 ≤ start < end ≤ D. An end equal to the reported `distance_m` denotes the target. |
| `include_rasters` | boolean, default `false` | output shape | List named 3DEP rasters with their collection dates and sample counts. |
| `water_surface_m` | `blankAsUnset(z.number().min(-500).max(9000).optional())` | water level `w` | Every sample's surface is the higher of its elevation and this level, replacing the default Mapzen 0 m floor. Requires a vertical reference compatible with the sampled terrain; choosing zero or source opentopodata alone does not establish compatibility. No datum conversion. −500 clears the Dead Sea shore; 9,000 is the plausibility ceiling. |
| `frequency_mhz` | `blankAsUnset(z.number().min(30).max(300000).optional())` | link frequency `f` | `.describe('Radio frequency in MHz (30–300,000; 5800 for 5.8 GHz). When set, the result adds first Fresnel zone clearance against the 60% free-space bar; pair it with earth_model radio.')`. 30 MHz is the floor of ITU-R P.526-16 §4's obstacle-diffraction data; 300 GHz is the top of the EHF band. |
| `source` | `SourceSchema` | routing | |

**Output:**

| Field | Type | Notes |
|:------|:-----|:------|
| `verdict` | `'clear' \| 'blocked' \| 'indeterminate'` | See Computation § Line of sight. |
| `distance_m` | number | Great-circle distance observer→target. |
| `window_m` | `{ start_m, end_m }`, optional | Echoes a supplied interval. Distances keep the original observer as their origin. |
| `required_heights` | `{ observer_height_m, target_height_m, fresnel_observer_height_m?, fresnel_target_height_m? }`, optional | Minimum passing whole-centimeter heights in meters above each modeled surface, changing one endpoint at a time. Absent when all interiors lack data. Fresnel fields require a frequency. |
| `observer`, `target` | `{ lat, lon, ground_elevation_m, surface_elevation_m, height_above_ground_m, sightline_elevation_m, dataset, resolution_m? }` | `ground_elevation_m` as received; `surface_elevation_m` is the higher of the ground and `water_surface_m` when set, otherwise the ground, or 0 where a Mapzen value below 0 marks open water; `sightline_elevation_m` = surface + height. |
| `min_clearance_m`, `min_clearance_ft` | number, optional | Smallest clearance over interior samples with data (negative = surface above the sightline). Absent when no interior sample has data. A positive clearance shows as at least 0.01 m and 0.1 ft, here and in every terrain point's `clearance_m` (Design Decisions §52). |
| `limiting_point` | `{ lat, lon, distance_from_observer_m, terrain_elevation_m, surface_elevation_m, curvature_bulge_m, sightline_elevation_m, clearance_m, dataset, resolution_m? }`, optional | The interior sample with the minimum clearance. |
| `first_obstruction` | same shape, optional | Present when `verdict = blocked`: the interior sample nearest the observer with clearance ≤ 0. |
| `obstructed_samples` | number | Interior samples with clearance ≤ 0. |
| `fresnel` | `{ frequency_mhz, verdict: 'sufficient' \| 'insufficient' \| 'indeterminate', min_clearance_ratio?, limiting_point? }`, optional | Present only when `frequency_mhz` is set (Computation § Line of sight, steps 11–13). `min_clearance_ratio` (2 decimals; a ratio under 0.6 shows as at most 0.59) and `limiting_point` (the `limiting_point` shape plus `fresnel_radius_m`, 2 decimals) are absent when no interior sample has data. The geometric `verdict` is unchanged by it. |
| `earth_model` | enum | Applied value. |
| `refraction_coefficient` | number, optional | κ; absent for `flat`. |
| `effective_earth_radius_m` | number, optional | `R / (1 − κ)`; absent for `flat`. |
| `sample_interval_m` | number | Spacing between consecutive samples in the evaluated interval. Excludes the gaps to anchors outside it. |
| `samples`, `samples_with_data`, `missing_samples` | number | Endpoints included. |
| `acquisition_range`, `rasters` | optional object and array | See Shared output conventions for 3DEP date coverage and grouping. |
| `datasets_used` | `{ usgs_3dep, srtm30m, mapzen }` | Per-sample counts; every returned location (endpoints, limiting point, first obstruction) carries its own `dataset`. |
| `source_mode` | enum | |

`format()`: the verdict as a heading, then observer and target lines, distance, minimum clearance (m and ft) with the limiting point, the first obstruction when blocked, obstructed samples, the Fresnel line (frequency, verdict, minimum ratio) and the Fresnel limiting point with its zone radius when `fresnel` is present, the earth model with κ and effective radius, sampling and coverage, and datasets. A requested window and any required heights appear alongside the verdict and measurements.

**Notice fragments:**

| Condition | Fragment |
|:----------|:---------|
| Requested `samples` exceeds 250 | `Samples clamped from {requested} to the 250-sample cap.` |
| Partial window | State that the verdict and required heights cover only the window and that terrain outside it was not evaluated. |
| Consecutive samples share rounded coordinates | Explain that six-decimal coordinates share a lookup. |
| Required height above 10,000 m | Identify each height that exceeds the input range. |
| `verdict` is `clear` or `indeterminate` and `sample_interval_m` exceeds both 30 m and 20 times the finest answering resolution | Warn that a ridge can fall between samples. Below the cap, suggest increasing `samples` up to 250. At the cap, qualify the verdict as applying at the sampled points and suggest refining a window. |
| Missing interior samples | Limit the height estimates to known samples even when blocked. For an indeterminate verdict explain that the gaps prevent confirmation. Suggest `source: auto` when a provider was forced. |
| `verdict = clear` and `min_clearance_m < 2` | `Minimum clearance is under 2 m at {d} m from the observer; DEM vertical error, vegetation, and structures can close a margin that small.` |
| `verdict = clear` and `fresnel.verdict = insufficient` | `The sightline clears the terrain but not 60% of the first Fresnel zone at {f} MHz: at {d} m from the observer it clears {ratio} of the zone's {r} m radius, so expect diffraction loss.` (`{d}`, `{ratio}`, `{r}` from `fresnel.limiting_point` and `fresnel.min_clearance_ratio`) |
| `usgs_3dep` and an Open Topo Data dataset both used | `The line crosses the USGS 3DEP coverage edge ({a} samples from USGS 3DEP, {b} from Open Topo Data); clearances compare terrain of different resolution and surface model.` |
| `water_surface_m` unset and the sea-surface rule applied to any sample | `{k} samples lie over open water, where Mapzen reports sea-floor depth, so clearance there is measured to the sea surface at 0 m.` |
| `water_surface_m` set and any sample (endpoints included) below it | `{k} samples lie below the {w} m water surface set by water_surface_m, so clearance there is measured to it.` |
| `water_surface_m` unset and any `usgs_3dep` sample (endpoints included) below 0 m | `{k} USGS 3DEP samples lie below 0 m and are measured as received: bay-floor bathymetry where 3DEP carries it, or land or water below sea level. If the line crosses water, re-call elevation_check_line_of_sight with water_surface_m set to the water level.` |

Counts agree in number (`1 sample lies`, `1 USGS 3DEP sample lies below 0 m and is measured as received`).

**Error contract:**

| reason | code | when | recovery | flags |
|:-------|:-----|:-----|:---------|:------|
| `same_endpoints` | `ValidationError` | Observer and target are under 1 m apart. | `Observer and target are the same point or under 1 m apart. Move one so the two points are at least a meter apart, or use elevation_get_points for a single location.` | `severity: 'notice'` |
| `sightline_too_long` | `ValidationError` | Observer and target are more than 1,000 km apart. Checked before any upstream request; the message gives the distance in km. | `Observer and target are more than 1,000 km apart, past the longest sightline this tool evaluates. Re-call elevation_check_line_of_sight with points under 1,000 km apart, or call elevation_get_profile on the same two points for the terrain along a longer route.` | `severity: 'notice'` |
| `invalid_window` | `ValidationError` | Invalid distance interval or too few samples for both bounds and anchors. | Check the full link distance and allow at least four samples for a strictly interior window. | Before any upstream call. |
| `endpoint_no_data` | `NotFound` | The observer's or target's own sample has no data, so its sightline height is unknown. Dynamic message names which endpoint. | `The observer or target has no elevation data in any queried dataset. If the call used source usgs_3dep or opentopodata, re-call elevation_check_line_of_sight with source auto to query both providers; under auto, no dataset this server queries covers that endpoint, so check it with elevation_get_points to confirm.` | `severity: 'notice'` |
| `sampling_deadline_exceeded` | `Timeout` | 45 s budget spent, or refused with `data.retryAfter` before EPQS fallback while other calls held the queue (as `elevation_get_points`). | `If the budget ran out waiting on USGS 3DEP, re-call elevation_check_line_of_sight with fewer samples, or retry after the indicated number of seconds when the error carries retryAfter. If it ran out waiting on Open Topo Data, retry in a minute or re-call with source usgs_3dep for a line inside USGS 3DEP coverage.` | `thrownBy: 'service'` |
| `usgs_unavailable`, `opentopodata_unavailable`, `opentopodata_rate_limited`, `opentopodata_daily_limit`, `opentopodata_config_rejected` | as `elevation_get_points` | | Same recovery strings, naming `elevation_check_line_of_sight`. | as `elevation_get_points` |

## Computation

Pure functions in `src/services/elevation/geometry.ts`, no I/O, unit-tested against golden values.

**Constants:** mean earth radius `R = 6,371,008.8 m` (IUGG); meters per degree of latitude `M = π·R / 180 ≈ 111,195 m`; international foot `0.3048 m`; plausibility floor `−12,000 m` (below the deepest ocean point, about −10,935 m) and ceiling `9,000 m` (above Everest, 8,849 m).

**Distance:** `R·atan2(norm(cross(a,b)), dot(a,b))` on unit vectors, stable near coincident and antipodal points.

**Path resampling** (`elevation_get_profile`):

1. Drop consecutive duplicate vertices (equal after 6-decimal rounding), retaining original submitted indices. Fewer than 2 left → `degenerate_path`. Reject any retained segment whose unit-vector dot product is negative and cross-product norm is ≤1e−12 as `antipodal_path`, with zero-based `start_index` and `end_index` in the submitted path. Add an intermediate waypoint to choose an arc; even endpoint-only sampling rejects ambiguity.
2. Segment lengths `d_k = haversine(v_k, v_{k+1})`; cumulative `c_0 = 0, c_{k+1} = c_k + d_k`; route length `L = c_last`. `L < 1 m` → `degenerate_path`.
3. Start with `n` positions at distances `s_i = i·L/(n−1)` for `i = 0 … n−1`. In segment k with `c_k ≤ s_i ≤ c_{k+1}`, use fraction `f = (s_i − c_k)/d_k`. With unit vectors `a`, `b`, normal `n = cross(a,b)`, and angle `δ = atan2(norm(n),dot(a,b))`, interpolate as `cos(fδ)·a + sin(fδ)·cross(n,a)/norm(n)` (use `a` when `δ < 1e−12`). This avoids near-antipodal vector cancellation. Convert back to lat/lon with longitude in [−180, 180]. Keep both endpoints fixed.
4. `sample_interval_m = L/(n−1)` is the mean interval. Assign requested interior breaks before other retained vertices. Within each group secure exact hits first, then visit the remaining vertices in travel order. Try the bracketing samples by distance, earlier first on ties. A free sample can move onto a vertex if each adjacent gap stays between half and twice the mean. Count skipped vertices and identify skipped break indices in the notice.
5. A break inside a consecutive duplicate run refers to its first vertex. A skipped break merges adjacent legs. A sampled break remains a boundary even when no elevation is available. The first sample belongs to the first leg. Each boundary sample belongs to the leg it ends. Assign each measured change to the leg containing its later sample, including a change spanning a gap. A leg without a measured pair omits both totals. A flat measured pair contributes zero to each.

**Profile statistics:** over samples with data, in route order, taking consecutive pairs `(p, q)` of samples **with data** (gaps bridged): `Δe = e_q − e_p`, `Δd = s_q − s_p`. `ascent = Σ max(Δe, 0)`, `descent = Σ max(−Δe, 0)`, `grade_pct(q) = 100·Δe/Δd`. `max_grade_pct = max grade`, `min_grade_pct = min grade`. `net_change = e_last − e_first`. No smoothing and no hysteresis threshold: the sums are the raw sampled values (Design Decisions §16).

**Grid nodes** (`elevation_get_grid`): `lat_r = north − r·(north − south)/(rows − 1)` for `r = 0…rows−1`; `lon_c = west + c·(east − west)/(cols − 1)` for `c = 0…cols−1`. `row_spacing_m = (north − south)/(rows − 1)·M`; `col_spacing_m = (east − west)/(cols − 1)·M·cos(center_lat)`. Row-major order for ties and for the sampler's request order.

**Line of sight** (`elevation_check_line_of_sight`):

1. `D = haversine(A, B)`; `D < 1 m` → `same_endpoints`; `D > 1,000 km` → `sightline_too_long` (Design Decisions §44).
2. Samples `i = 0…n−1` at `d_i = i·D/(n−1)` on the great circle A→B (same slerp). `e_i` = terrain elevation at sample i, as received. For a window, reserve a position for each original endpoint outside it, then distribute the remaining positions evenly across both bounds. Strictly interior windows thus require at least four samples. Keep the original D and absolute distances throughout. Only the two original endpoints are excluded from the interior set.
3. `e_0` or `e_{n−1}` missing → `endpoint_no_data`.
4. Surface: with `water_surface_m = w` set, `s_i = max(e_i, w)` for every sample and dataset (Design Decisions §50). Unset, `s_i = 0` when sample i's dataset is `mapzen` and `e_i < 0` (open water, Design Decisions §25), otherwise `s_i = e_i`, so a `usgs_3dep` or `srtm30m` value below 0 stays as received. Reported as `surface_elevation_m`.
5. Sightline endpoints: `z_A = s_0 + h_obs`, `z_B = s_{n−1} + h_tgt`; sightline at sample i: `z_i = z_A + (z_B − z_A)·d_i/D`.
6. Earth model → refraction coefficient κ: `flat` (no curvature term), `geometric` κ = 0, `optical` κ = 0.13, `radio` κ = 0.25. Effective radius `R_eff = R/(1 − κ)`.
7. Curvature bulge (surface rise relative to the straight chord): `b_i = d_i·(D − d_i)/(2·R_eff)`, `b_i = 0` for `flat`. The parabolic approximation holds for `D ≪ R`; at the 1,000 km bound it overstates the midpoint bulge by about 10 m (Design Decisions §44).
8. Clearance at interior samples (`1 ≤ i ≤ n−2`) with data: `c_i = z_i − (s_i + b_i)`.
9. Verdict: `blocked` if any interior `c_i ≤ 0`; `clear` if every interior sample has data and every `c_i > 0`; otherwise `indeterminate`.
10. `limiting_point` = argmin `c_i` (first on ties); `first_obstruction` = smallest i with `c_i ≤ 0`.
11. First Fresnel zone, only with `frequency_mhz = f` (ITU-R P.526-16 §2.1, n = 1): wavelength `λ = 299.792458 / f` m; at each interior sample with data, radius `r_i = √(λ·d_i·(D − d_i)/D)` and ratio `q_i = c_i / r_i`, so the earth model's bulge and the step-4 surface carry through.
12. Fresnel verdict: `insufficient` if any `q_i < 0.6` (every geometric obstruction has `q_i ≤ 0`); `sufficient` if every interior sample has data and every `q_i ≥ 0.6`; otherwise `indeterminate`. 0.6 is the free-space criterion of ITU-R P.530-19 §2.2.2. Decided on unrounded ratios; a ratio under 0.6 is never displayed as 0.6 (Design Decisions §52).
13. Fresnel `limiting_point` = argmin `q_i` (first on ties), often not the geometric limiting point, since `r_i` peaks mid-path; `min_clearance_ratio = q` there.
14. For either endpoint, let `w_i` be `(D − d_i)/D` for the observer or `d_i/D` for the target. A change of Δ meters to that endpoint alone adds `w_i·Δ` to clearance. Across all known interior samples find the smallest nonnegative whole-centimeter height satisfying `c_i + w_i·Δ > 0` for terrain, or `c_i + w_i·Δ ≥ 0.6·r_i` for Fresnel. Use unrounded clearances. A result above 10,000 m exceeds the accepted input range and must remain visible.

Golden values for tests (midpoint of a 50 km line, `d = D − d = 25 km`): `b = 49.05 m` geometric, `42.67 m` optical, `36.79 m` radio. Sea-surface case: a 50 km line between two 0 m `mapzen` endpoints over a −50 m `mapzen` sea floor, observer 1.7 m, target 0 m, `optical`: the midpoint surface is 0 m, so `c ≈ 0.85 − 42.67 < 0` and the verdict is `blocked` (against the sea floor it would read clear). The same line with `usgs_3dep` endpoints and a −50 m `usgs_3dep` midpoint reads `clear` at `c = 8.18 m` unset and `blocked` at `c = −41.82 m` with `water_surface_m: 0`. First Fresnel zone radius: 11.37 m at the midpoint of a 10 km line at 5,800 MHz and 6.82 m 1 km from either end; 40.81 m at the midpoint of a 20 km line at 900 MHz.

**Per-call served caps and upstream requests** (before retries):

| Tool | Served cap | ImageServer | EPQS | Open Topo Data |
|:-----|:-----------|:------------|:-----|:---------------|
| `elevation_get_points` | 100 points | At most one raster catalog query | Up to one request per unique 3DEP point | Up to 1 request |
| `elevation_get_bathymetry` | 100 points | None | None | One dataset request and, for a different answering name, one membership check |
| `elevation_get_profile`, `elevation_get_grid`, `elevation_check_line_of_sight` | 250 samples or cells | Up to five 3DEP batches of 50 | Up to one request per unique 3DEP point left unanswered by the batches | Up to 3 requests |

`source: usgs_3dep` sends no Open Topo Data requests. `source: opentopodata` sends no USGS requests. All phases share a 45 s budget. EPQS and Open Topo Data can retry each transient failure up to twice. The public Open Topo Data instance’s daily limit counts each attempt, including retries.

## Services

| Service | Wraps | Used By |
|:--------|:------|:--------|
| `UsgsEpqsClient` (`src/services/usgs-epqs/usgs-epqs-client.ts`) | `GET https://epqs.nationalmap.gov/v1/json` | `ElevationSampler` |
| `UsgsImageServer` (`src/services/usgs-epqs/usgs-image-server.ts`) | `POST …/3DEPElevation/ImageServer/getSamples` and `POST …/query` | `ElevationSampler` |
| `OpenTopoDataClient` (`src/services/opentopodata/opentopodata-client.ts`) | Terrain stack, private bathymetry and dataset membership checks | `ElevationSampler` |
| `ElevationSampler` (`src/services/elevation/elevation-sampler.ts`) | Routing, coverage envelope, dedupe, 3DEP admission and per-call window, chunking, deadline, provenance, error normalization | All tools |
| `geometry` (`src/services/elevation/geometry.ts`) | Pure math (Computation) | Profile, grid, line-of-sight tools |
| `attributionFor` (`src/services/elevation/attribution.ts`) | Attribution text per dataset, including the Mapzen block | Four terrain tools |

Init/accessor pattern: `createApp({ setup })` creates one provider transport and passes its fetch to `initElevationServices()`, which builds the clients, their pacers, and the sampler. Node owns an Undici `Agent({ allowH2: false })`, excluding the HTTP/2 idle-reaper path without changing the global dispatcher; Bun keeps native fetch and does not import Undici. The clients use TLS verification, signals, manual redirects, bounded body reads, and pacing within the sampling budget. EPQS and Open Topo Data also retry transient failures. Teardown disposes every pacer and awaits the owned dispatcher closing. `getElevationSampler()` runs at request time. All clients send `User-Agent: elevation-mcp-server`.

### `ElevationSampler`

`sample(points: LatLon[], mode: SourceMode, ctx: Context, purpose: 'points' | 'computed' = 'points'): Promise<Sample[]>` returns locations in input order with the available elevation, dataset, resolution and raster metadata.

1. Round coordinates to 6 decimals; deduplicate. Answers fan back out to every input position.
2. Budget: `deadlineAt = now() + budgetMs` (45,000 ms) from sampler entry. An internal `AbortController` is linked to `ctx.signal`; the first fatal error aborts the remaining work.
3. Routing per unique point:
   - `auto`: route points inside the coverage envelope to 3DEP. Route points outside it and EPQS coverage misses to Open Topo Data.
   - `usgs_3dep`: route every point to 3DEP. EPQS coverage misses become no-data samples.
   - `opentopodata`: every point → Open Topo Data.
4. Computed calls try the ImageServer for their 3DEP points, then send unanswered positions to EPQS. Spot-height calls go straight to EPQS. Before submitting any EPQS requests, the sampler checks whether outstanding EPQS work can drain by the earliest participating deadline. A refusal returns `sampling_deadline_exceeded` with `data.provider: 'usgs_3dep'` and `data.retryAfter` (Design Decisions §45). Each admitted call keeps at most six EPQS lookups outstanding. The next phase sends Open Topo Data points in input order in chunks of 100.
5. **Fallback rule:** an unanswered ImageServer position goes to EPQS within 3DEP. Only an EPQS coverage miss permits `auto` to use Open Topo Data. A failed EPQS lookup fails the call with `usgs_unavailable`. A failed Open Topo Data lookup keeps that provider’s reason.
6. Error normalization: a `withRetry` deadline expiry (`reason: 'retry_deadline_exceeded'`) or a shed from the EPQS pacer or the Open Topo Data request pacer (`reason: 'pacer_shed'`) becomes `Timeout` with `reason: 'sampling_deadline_exceeded'` (cause chained). Its `data.provider` and message name the phase the budget ran out in: `usgs_3dep` through phase 1 and the check that budget remains for phase 2, `opentopodata` from then on (Design Decisions §40). The daily pacer's shed never reaches the sampler as a shed: the client rethrows it as `opentopodata_daily_limit`. A cancelled `ctx.signal` rethrows unchanged.
7. For spot heights only, query the ImageServer catalog for the distinct valid raster IDs of 3DEP hits. Apply names and dates by raster ID within the remaining budget, up to four seconds. Missing dates leave the elevations intact.
8. Log unique points, ImageServer hits, EPQS hits and misses, out-of-envelope count, Open Topo Data requests and points sent, answers per dataset, and elapsed time.

**Coverage envelope** (`auto` mode only). It is conservative: a point outside every box has no 3DEP raster, while a point inside may still miss.

| Box | Lat | Lon | Covers (verified points) |
|:----|:----|:----|:-------------------------|
| North America | 5 … 84 | −180 … −50 | CONUS, Alaska incl. Aleutians east of 180°, Hawaii, Puerto Rico, USVI, Canada, Mexico (Seattle, Utqiagvik, Honolulu, San Juan, St. Thomas, Vancouver, Yellowknife, Whitehorse, Ottawa, Mexico City, Oaxaca) |
| Western Aleutians | 50 … 56 | 170 … 180 | Attu |
| Mariana Islands and Wake | 10 … 21 | 144 … 167 | Guam, Saipan |
| American Samoa | −15 … −10 | −172 … −168 | Pago Pago |

### `UsgsEpqsClient`

- Request: `GET https://epqs.nationalmap.gov/v1/json?x={lon}&y={lat}&wkid=4326&units=Meters&includeDate=false`. These five parameters are the complete allowlist. EPQS silently ignores unknown parameters and silently answers in meters for an unrecognized `units` value, so no other key is ever sent and `units=Meters` is always explicit (the published spec claims the default is Feet; the live default is Meters).
- Each EPQS attempt has a 10 s timeout covering the injected `fetch` and body read. Only `withRetry` enforces the remaining sampling budget. Duplicating that deadline on the attempt timer can turn a budget expiry into an outage when the clocks differ. Requests set `redirect: 'manual'` (Design Decision 46). The client parses **200** and sends every other status through `httpErrorFromResponse(response, { service: 'USGS EPQS', captureBody: false })`, preserving transient errors and `Retry-After` for `withRetry`. Redirects and other 2xx responses are never retried.
- Body read under a **16 KiB** ceiling (largest observed 240 bytes): a streaming reader stops and cancels the stream past the ceiling.
- 200 classification:
  - **Hit**: the body parses as a JSON object whose `value` is a finite number or a numeric string, and the value lies within the plausibility range: the −12,000 m floor (which excludes the historical `-1000000` no-data sentinel) to the 9,000 m ceiling (Design Decisions §49). Read `value` (string for Meters, number for Feet; both accepted), `rasterId` and `resolution`. `dataset` is `usgs_3dep`.
  - **Miss**: anything else on a 200. That covers plain-text bodies such as `Invalid or missing input parameters.`, `Call failed. [Failed cloud operation: …]`, `Transformation is unavailable for the current image.`, `The operation was attempted on an empty geometry.`, and `The table was not found. [AMD_DEP3Elevation_SML]`; JSON with no usable value; the sentinel or any other value outside the plausibility range; and a body over the read ceiling. The text is never returned: `ctx.log` records its byte length and kind (`not_a_json_object`, `no_numeric_value`, `outside_plausible_range`) at `debug`, and only the process log gets its first 200 characters.
- **EPQS resolution normalization**: `resolution ≥ 0.5` → meters as given (observed 1, 5); `resolution < 0.01` → degrees, `resolution_m ≈ resolution × 111,195` (observed 1/9″ → 3.4 m, 1/3″ → 10.3 m, 1″ → 30.9 m); between → omitted (unit unknown).
- Resilience: `withRetry(fn, { maxRetries: 2, baseDelayMs: 500, maxDelayMs: 4,000, deadlineMs: remaining, signal })` around fetch + read + classify. Inside it, the EPQS pacer: `createPacer({ name: 'usgs-epqs', maxConcurrent: 6, limits: [{ requests: 10, perMs: 1,000 }], cooldown: { baseMs: 2,000, maxMs: 30,000 } })`, run with `{ signal, maxWaitMs: remaining }`. One pacer per process, shared across concurrent calls; each call keeps at most 6 lookups in it (`ElevationSampler` step 4).
- After the ladder fails: `ServiceUnavailable`, `reason: 'usgs_unavailable'`, `data.status` when an HTTP status was seen, cause chained, with this server's own message naming the status by number. `retryable` is true for 5xx / 429 / timeouts / network errors. It is false for other 4xx, which indicate a request this server built wrongly or an upstream contract change, and for a 3xx or a 2xx other than 200.

### `UsgsImageServer`

- `getSamples` uses WGS84 multipoints, nearest-neighbor interpolation, and one sample per input position. Match rows by unique `locationId` and check that the echoed coordinates agree at six decimals. EPQS handles positions left unanswered by missing, unusable, or late batches. Request `outFields=Name,StartDate,EndDate` with the elevations. Missing metadata does not invalidate a hit.
- Each batch holds up to 50 points. Up to two requests run per call and four across the process. The phase has up to 10 s within the sampling budget. Completed hits survive the phase timeout. Caller cancellation propagates.
- `query` requests `OBJECTID,Name,StartDate,EndDate` for distinct raster IDs with geometry disabled. Accept only a unique matching row. The phase has up to 4 s within the sampling budget. A non-200 response, invalid JSON, ArcGIS error, network failure or unavailable attribute leaves the affected metadata absent. Each response has a 64 KiB read limit.

### `OpenTopoDataClient`

- Terrain request: `POST {baseUrl}/v1/srtm30m,mapzen`, headers `Content-Type: application/json` and `Accept: application/json`. Body exactly `{"locations":"{lat},{lon}|{lat},{lon}|…","interpolation":"bilinear"}`, each coordinate printed to 6 decimals, latitude first, at most 100 locations (the sampler chunks).
  - For terrain and bathymetry, send a longitude that rounds to `180.000000` as `-180.000000`. Validate the location echo against the transmitted pair. This keeps opposite edges of a split grid consistent without changing path geometry, USGS routing or reported coordinates.
  - The upstream reads each JSON value through Python `str()`. So `locations` must be this pipe-delimited string: an array would arrive as its Python repr and fail to parse.
  - `nodata_value` is never sent: JSON `null` would arrive as the string `None`, and the upstream default (`null`) is what the client wants.
  - `interpolation` is sent explicitly so a self-hosted instance cannot differ from the documented default.
  - Unknown keys are silently ignored upstream (verified), so the body is built from these two keys only.
- Terrain stack: for each point the upstream queries `srtm30m`, then `mapzen`, returns the first non-null value, and names the dataset that answered.
- Open Topo Data uses the same deadline model with a 15 s attempt timeout and `redirect: 'manual'` (Design Decision 46). The client maps HTTP statuses and JSON error bodies as follows.

  | Status | Handling |
  |:-------|:---------|
  | 200 | Parse (below). A hit naming a dataset this server did not request → `ConfigurationError`, `reason: 'opentopodata_config_rejected'`, `data.status` 200: only a misconfigured instance answers that way, so it is not retried. Unreadable, over the ceiling, `status` other than `OK`, or otherwise mis-shaped → `ServiceUnavailable`, `reason: 'opentopodata_unavailable'` (transient, retried). Either way the error's message names the problem (a dataset this server did not ask for, a hit that names no dataset, a results count that does not match, a location echo that does not match, a non-numeric elevation, a body that is not JSON or is over the ceiling), never the upstream's own text (Design Decisions §38). |
  | 2xx other than 200 | `ServiceUnavailable`, `reason: 'opentopodata_unavailable'`, `retryable: false`, `data.status`, message `Open Topo Data answered HTTP {status} instead of 200.` Not retried. |
  | 3xx | Not followed. Public instance: `opentopodata_unavailable` as for a 2xx, message `Open Topo Data answered HTTP {status}, a redirect this server does not follow.` Self-hosted instance: `ConfigurationError`, `reason: 'opentopodata_config_rejected'`, `data.status`, with a message naming the relevant setting (`OPENTOPODATA_BASE_URL` for terrain or `OPENTOPODATA_BATHYMETRY_BASE_URL` for the survey, including its inherited default). Not retried; the `Location` is never read. |
  | 400 | Read `error` (under 4 KiB). Text beginning `Dataset`, `Datasets`, `No valid dataset`, or `Too many locations` → `ConfigurationError`, `reason: 'opentopodata_config_rejected'`: the instance lacks a dataset or caps locations under 100. Any other 400 (`Unable to parse location …`, `Invalid JSON.`) → `InternalError`: this server built a request the upstream rejected. Neither is retried. |
  | 401, 403, 404 | `ConfigurationError`, `reason: 'opentopodata_config_rejected'`: wrong base URL, or an instance behind authentication. Not retried. |
  | 429 | `httpErrorFromResponse(…, { service: 'Open Topo Data', captureBody: false })` → `RateLimited`, carrying `Retry-After` when sent; retried within the budget (a `Retry-After` above 8 s fails fast), while the request pacer's cooldown holds back other calls. After the ladder: `RateLimited`, `reason: 'opentopodata_rate_limited'`, with `data.retryAfter` in whole seconds (a number) when the header was sent and parses: delta-seconds as given, an HTTP-date as the seconds left until it. An unparseable header, or one over a day, is omitted (Design Decisions §39). |
  | 5xx | `httpErrorFromResponse(…)` (`ServiceUnavailable`, `Timeout` for 504), retried; after the ladder `opentopodata_unavailable`. |
  | anything else | `httpErrorFromResponse(…)`, then mapped to `opentopodata_unavailable` with this server's own message naming the status by number. Only the 400 classification's `InternalError` passes through as is. |

  The 429 branch is designed from the published limits. The public instance's limit response was not reproduced, since that requires exceeding the limits; verify its status and body when one is first observed.
- Body read under a **64 KiB** ceiling for 200 responses (observed 14.9 KB at 100 locations, about 149 bytes per result); error bodies under 4 KiB.
- 200 parse: `{ status: 'OK', results: [{ dataset, elevation, location: { lat, lng } }] }`. `results.length` must equal the request length, and each `location.lat` / `location.lng` must match the sent coordinate at that index within 1e−6; otherwise the response is mis-shaped. Parse by key; the upstream sorts keys.
  - For terrain, `elevation` a number within the plausibility range (the −12,000 m floor to the 9,000 m ceiling) → hit. `dataset` must be `srtm30m` or `mapzen`: any other name is a configuration rejection, and a missing or non-string `dataset` is mis-shaped. `resolution_m` is 30.9 for `srtm30m` and omitted for `mapzen`.
  - `elevation: null` or an out-of-range terrain elevation is a miss. Ignore `dataset` on a miss because the upstream can name a dataset even when it returned no value. Bathymetry accepts any finite number in native units and retains the answering dataset.
- Upstream text in the logs: an unparseable or not-`OK` 200 body, an unrequested dataset name, and a 400's `error` text reach `ctx.log` only as a byte length and a kind (`not_json`, `no_ok_status_or_results`, `unrequested_dataset`, `config_rejection`, `request_rejected`) at `debug`; only the process log gets the first 200 characters (Design Decisions §47).
- Resilience: `withRetry(fn, { maxRetries: 2, baseDelayMs: 1,000, maxDelayMs: 8,000, deadlineMs: remaining, signal })` around pacing + fetch + read + classify.
  - **Public instance** (base URL host `api.opentopodata.org`), two pacers:
    - Request pacer: `createPacer({ name: 'opentopodata', maxConcurrent: 1, minStartGapMs: 1_100, cooldown: { baseMs: 2_000, maxMs: 30_000 } })`, run with `{ signal, maxWaitMs: remaining }`.
    - Daily pacer, inside the request pacer's task and around the fetch: `createPacer({ name: 'opentopodata-daily', limits: [{ requests: 1_000, perMs: 86_400_000 }], maxQueueDepth: 0 })`, run with `{ signal }`. Its shed is caught at that run site and returned from the request pacer's task as a value; once that task returns, the client throws `RateLimited`, `reason: 'opentopodata_daily_limit'`, `retryable: false`, `data.retryAfter` from the shed, so it neither retries nor reads as a deadline (Design Decisions §31).
    - The 1.1 s gap leaves a 10% margin under the published 1 call per second for clock and network jitter. A trailing 24-hour window is never looser than a calendar-day count.
  - **Any other base URL** is the operator's instance: one pacer `createPacer({ name: 'opentopodata', maxConcurrent: 4, cooldown: { baseMs: 2_000, maxMs: 30_000 } })`, run with `{ signal, maxWaitMs: remaining }`, and no daily pacer.

### Test Boundary

Every seam is a constructor option, never an env var:

- `new UsgsEpqsClient({ fetch, pacer? })` and `new OpenTopoDataClient({ fetch, baseUrl, pacer?, dailyPacer? })`: `fetch` is any fetch-compatible function; tests pass `createFetchMock(routes)` from `@cyanheads/mcp-ts-core/testing`. `pacer` defaults to the production pacer for the base URL; tests pass a permissive one. `dailyPacer` defaults to the production daily pacer on the public instance and to none otherwise; a test passes a one-request window to force `opentopodata_daily_limit`.
- `new UsgsImageServer(fetch)` uses the same injected fetch to exercise batch responses, EPQS fallback, and missing or malformed catalog metadata.
- `new ElevationSampler({ epqs, imageServer, openTopoData, bathymetry?, now?, budgetMs? })` accepts an optional survey client and dataset together. The clock defaults to `Date.now` and the budget to 45,000 ms.
- `initElevationServices(config, { fetch? })` threads an injected `fetch` through for handler-level tests.
- No file source: nothing is read from disk.
- Fixtures recorded from the live probes (API Reference):
  - EPQS: a hit with a string value; the Feet variant with a numeric value; each of the five miss texts; the 400 JSON body; an over-ceiling body.
  - Open Topo Data: a 200 mixing `srtm30m`, `mapzen` above and below 0 m, and a null; a 200 naming a dataset that was not requested; a 200 with `status` other than `OK`; a length-mismatched 200; the 400 bodies for too many locations, an unknown dataset, and an unparseable location; a 404; a 429 with and without `Retry-After`; a 500 `SERVER_ERROR`.
- Geometry tests use golden values: haversine on public reference coordinates, the curvature bulge values, the sea-surface and water-surface cases, and the first Fresnel zone radii under Computation, resampling of a two-vertex path, grid node coordinates, and the three verdicts of each of line of sight and the Fresnel check.

## Config

| Env Var | Required | Description |
|:--------|:---------|:------------|
| `OPENTOPODATA_BASE_URL` | No | Terrain base URL. Default `https://api.opentopodata.org`, the public instance, paced to its published limits. Any other hostname is treated as the operator's own instance, called with 4 concurrent requests and no rate windows. Terrain requests require the instance to serve datasets named `srtm30m` and `mapzen` and allow at least 100 locations per request. A blank value means unset. |
| `OPENTOPODATA_BATHYMETRY_BASE_URL` | No | Self-hosted Open Topo Data URL. Blank or unset inherits `OPENTOPODATA_BASE_URL`. Setting the URL alone leaves the tool disabled. |
| `OPENTOPODATA_BATHYMETRY_DATASET` | No | One dataset name from the self-hosted instance. Blank or unset disables the tool. A nonblank name requires a private base URL. |
| `ELEVATION_REPAIR_OPTIONAL_SCALARS` | No | Defaults to `true`. Set `false` to disable repair of optional numeric and boolean strings. |
| `ELEVATION_CLAMP_LIMITS` | No | Defaults to `true`. Set `false` to reject profile or sightline counts above 250. |

`src/config/server-config.ts` uses `parseEnvConfig` to validate both HTTP(S) URLs at startup, including private addresses. Queries and fragments, even empty ones, would swallow the appended request path and are rejected. The client preserves path prefixes and removes trailing slashes. Both settings appear in the following installers.

- `server.json` (`environmentVariables[]` for both packages).
- `manifest.json` (`user_config` with `"default": ""`, wired as `"${user_config.OPENTOPODATA_BASE_URL}"` in `mcp_config.env`).
- `.claude-plugin/plugin.json` `userConfig` and `.codex-plugin/mcp.json` `env_vars`.

Pacing, served caps, and the sampling budget are constants. The two `ELEVATION_` flags control input handling.

## Server Instructions

[`src/mcp-server/server-instructions.ts`](../src/mcp-server/server-instructions.ts) builds the initialization text. It includes the public-instance limits sentence only for the public Open Topo Data hostname. The instruction tests enforce the 2,048-character limit with and without bathymetry. Only enabled deployments advertise the private lookup to clients.

## Implementation Order

1. **Config and server setup.** Parse server configuration and register the tools and guide with `createApp`. Keep `name` and `title` equal to `elevation-mcp-server`. Mirror environment variables in the package and plugin manifests.
2. **Geometry module** with golden-value unit tests. No dependencies, and it grounds every computed tool.
3. **Shared input schemas and format helpers**: `PointSchema`, `SourceSchema`, `blankAsUnset`, `boundedArray`, `inlineText()`, `attributionFor()` with the Mapzen block.
4. **`UsgsEpqsClient`** and **`OpenTopoDataClient`** with recorded-fixture tests (fetch mock), including every miss text, every status branch, and the daily-limit mapping.
5. **`ElevationSampler`**: routing, envelope, dedupe, chunking at 100, budget, error normalization; tests for fallback-on-miss, no-fallback-on-outage, dedupe, chunking, deadline expiry.
6. **`elevation_get_points`**: the thinnest tool over the sampler; field-test the providers through it first.
7. **`elevation_get_profile`**.
8. **`elevation_check_line_of_sight`**.
9. **`elevation_get_grid`**.
10. **`elevation_get_bathymetry`** with configured and disabled deployments.

No terrain-record resources or prompts. The published elevation-guide is served as a skill resource through `createApp({ skills: 'skills' })`. Each step is testable on its own; steps 6–10 each add a contract test per declared reason and one asserting `attribution` on every success path.

## Workflow Analysis

The four terrain tools share the provider routing below. A bathymetry call queries only the configured dataset through Open Topo Data.

`elevation_get_profile` (`auto`, 250 samples, route partly outside 3DEP):

| # | Call | Purpose | Gate |
|:--|:-----|:--------|:-----|
| 0 | `geometry.resamplePath` | Drop duplicates, measure the route, place 250 samples | always |
| 1 | Envelope test per unique sample | Split 3DEP candidates from out-of-envelope points | `auto` |
| 2 | `GET /v1/json` × ≤ 250 (pacer: 6 concurrent, 10/s) | 3DEP elevations; each answer is a hit or a miss | `auto`, `usgs_3dep` |
| 3 | `POST /v1/srtm30m,mapzen` × ≤ 3 (100 points each; public instance: one at a time, 1.1 s apart, daily window) | SRTM, then Mapzen, for misses and out-of-envelope points | `auto` with remaining points; `opentopodata` |
| 4 | `geometry.profileStats`, `attributionFor` | Ascent, descent, grades, extremes over samples with data; sources to credit | always |
| — | fail fast | Abort outstanding requests on the first availability, limit, or configuration failure, or on budget expiry | on error |

`elevation_check_line_of_sight` follows the same rows with `geometry.lineOfSight` in place of steps 0 and 4. `elevation_get_grid` uses `geometry.gridNodes` in step 0 and grid statistics in step 4. `elevation_get_points` skips the geometry.

A typical cross-tool chain: resolve a trailhead and a summit to coordinates (any geocoder), run `elevation_get_profile` on the trail's vertices for gain and grade, then `elevation_check_line_of_sight` from the summit to a distant lookout. For an area, `elevation_get_grid` locates the highest node, and a second `elevation_get_grid` on a small box around it refines the summit.

## Design Decisions

1. **The point tool is batch and global** (`elevation_get_points`, 1–100 points, any coverage). An earlier sketch had a single-point, US-focused `elevation_get_point` and left global and batch lookups to a separate server. A user who installs only this server needs both, Open Topo Data takes 100 points per request, and per-point provenance makes the mixed-source case legible.
2. **`elevation_check_los` → `elevation_check_line_of_sight`.** "los" reads ambiguously out of context; the noun is inherently three words.
3. **Line-of-sight verdict is tri-state** (`clear | blocked | indeterminate`) instead of `clear: boolean`. With interior samples missing, "clear" cannot be asserted, though "blocked" still can.
4. **Only an EPQS coverage miss routes to another provider.** A failed ImageServer batch can still use EPQS within 3DEP. If EPQS itself fails, substituting a different DEM could turn a 1 m lidar lookup into a 30 m SRTM value and spend the shared Open Topo Data allowance. Callers can choose `source: opentopodata` explicitly.
5. **A conservative coverage envelope pre-filters `auto` mode.** A point inside the envelope can miss, but outside it the sampler can skip both 3DEP endpoints. This avoids point and batch requests for a route wholly outside coverage. `source: usgs_3dep` skips this prefilter.
6. **EPQS coverage is wider than "US only."** Live probes answered across Canada (including north of 60°) and Mexico at 1 arc-second; the dataset label stays `usgs_3dep` because the data is 3DEP's seamless product.
7. **Always send `units=Meters`; parse string or number; compute feet locally.** The OpenAPI spec says the default is Feet and `value` is a number. Live, the default is Meters with `value` a string, and Feet returns a number.
8. **Open Topo Data replaces Open-Elevation as the global source.** The public Open-Elevation instance meters coordinates: 500 a month per IP without a key, every coordinate counted, 250 m SRTM only, nothing above 60°N. One 250-sample profile would spend half a keyless month. Open Topo Data's public instance allows 1,000 requests of up to 100 points a day and serves 30 m SRTM plus Mapzen's global coverage. It publishes no terms beyond its limits and is MIT-licensed and self-hostable for heavier use.
9. **Request the dataset stack `srtm30m,mapzen`.** SRTM first keeps land values on one consistent 30 m radar model wherever it exists. Mapzen then answers the high latitudes, Antarctica, and the ocean that SRTM lacks, so a no-data point all but disappears on the public instance.
10. **Resolution is normalized to meters, and omitted for Mapzen.** EPQS reports `resolution` in the raster's native unit: meters for projected lidar rasters, degrees for the arc-second seamless rasters. Mapzen's 1 arc-second grid is interpolated in places from sources as coarse as 1.8 km, so any single figure would overstate its detail.
11. **Per-sample feet omitted from profile samples and grid cells.** A 250-sample profile carrying both units roughly doubles its payload. Summaries, extremes, clearances, and point lookups carry both units.
12. **Rounding** to 2 decimals (m), 1 decimal (ft); EPQS's 9 decimals are false precision.
13. **No reference tool.** The vocabulary is three source modes, three dataset ids, and four earth models, carried by enums, parameter descriptions, and the server instructions. Recovery strings route to concrete calls (`elevation_get_points` on one point, a re-call with another `source`), so a reference tool would add selection load without unlocking anything.
14. **A skill resource, no terrain-record resources or prompts.** Terrain results are computed per call rather than stored as addressable records. `skills/elevation-guide/SKILL.md` supplies gates for route geometry, local high-point refinement, and sightline interpretation across calls; the framework serves it at `skill://elevation-guide/SKILL.md` and through the Skills extension.
15. **Hold the sample count fixed.** Moving an interior sample onto a waypoint can recover a summit that a uniform grid misses. The spacing bounds limit crowding and gaps while keeping the original request budget. Giving leg breaks priority can change the route totals.
16. **No smoothing or hysteresis on ascent and descent.** Any threshold is an arbitrary parameter that changes the totals; raw sums over the reported samples are reproducible, and spacing is disclosed.
17. **Nested point objects strip unknown keys** so points carried over from other tools' outputs are accepted; `lat`/`lon` stay required.
18. **Coordinate tuples and "lat,lon" strings are rejected**, as is any out-of-range value. The order is ambiguous against GeoJSON's `[lon, lat]`.
19. **Grid uses edge-inclusive nodes, row 0 north**, matching raster convention; edges included so a box's corners are sampled.
20. **Plain `fetch` with an injected implementation for both providers**, not `fetchWithTimeout`. It gives a constructor seam for tests. Open Topo Data's 400 bodies must be read to tell an operator configuration fault from a request this server built wrongly, and its 429 must reach `withRetry` with `Retry-After` intact.
21. **One plausibility floor, −12,000 m, for both providers.** It sits below the deepest ocean point, so it never clips a real sea-floor depth from Mapzen, and it catches the historical `-1000000` EPQS sentinel and an integer raster's `-32768` without hard-coding either.
22. **Within-call dedupe** of coordinates rounded to 6 decimals: it saves EPQS requests and public Open Topo Data requests on repeated points (closed loops, repeated waypoints).
23. **Any provider failure fails the whole call; no partial results.** Outages are correlated across points. In the computed tools an error gap would also be indistinguishable from a coverage gap, which ascent, grid statistics, and clearances bridge silently. A miss degrades; a failure fails.
24. **`dataset` is the one per-value provenance field.** It names the provider too (`usgs_3dep` from EPQS; `srtm30m` and `mapzen` from Open Topo Data), so a separate per-sample `source` would repeat it on every one of up to 250 samples.
25. **Mapzen bathymetry is reported as received; line of sight clears the sea surface over it.** A sea-floor depth is real data and is labeled; treating it as no data would discard the ocean answers Mapzen exists to give. For a sightline, though, the water surface is what blocks: measured to a sea floor 50 m down, a 50 km sea path would read clear while curvature puts the water about 40 m above the line. Mapzen values below 0 are almost always under water: inside SRTM's latitude band Mapzen answers only where SRTM has no tile, which is the ocean, and land below sea level beyond that band is negligible. 3DEP and SRTM values below 0 stay as received by default (Death Valley, the Dead Sea): no rule tells their water from their dry land, so where a line crosses 3DEP bay bathymetry the caller sets `water_surface_m`, which replaces this rule for every dataset (§50).
26. **Two pacers for the public Open Topo Data instance; none of its windows for a self-hosted one.** The published limits are two budgets (1 call per second, 1,000 per day), and the framework's idiom is one pacer per upstream budget. The daily pacer refuses rather than queues (`maxQueueDepth: 0`), so a spent day fails fast with its own reason instead of looking like a deadline; the request pacer's sheds still map to `sampling_deadline_exceeded`. A self-hosted base URL is the operator's capacity, and capping it at the public allowance would defeat the reason to self-host.
27. **Attribution is a required enrichment field.** Mapzen's terrain tiles carry a required multi-source attribution. As enrichment it reaches `structuredContent` and `content[]` alike. Composing it from the datasets that answered keeps it to one short line unless Mapzen was used.
28. **POST with a JSON body; Open Topo Data's `samples` parameter is not used.** POST keeps 100 points out of the URL. Sample placement stays in `geometry.ts` so both providers answer the same points and 3DEP-first routing works sample by sample.
29. **Server instructions are built from config.** The public-instance limits sentence would misstate a deployment pointed at its own instance.
30. **`srtm` is not a `source` alias.** The `opentopodata` source answers from Mapzen wherever SRTM has no tile, so mapping `srtm` to it would not preserve the caller's meaning; the enum rejection lists the valid values instead.
31. **The daily-limit refusal leaves the request pacer's task as a value, not a throw.** Both ways of throwing it from inside that task go wrong. Rethrown as is, the daily pacer's shed carries `reason: 'pacer_shed'`: the request pacer's cooldown gate ignores it (framework 0.13.10 `noteRateLimit` skips sheds), but `withRetry` does not retry a shed and the client passes it through, so the sampler, which cannot tell it from the request pacer's own shed, reports `sampling_deadline_exceeded` instead of the daily limit. Converted to `opentopodata_daily_limit` and thrown there, it is a `RateLimited` with a non-shed reason, so it closes the gate (up to the 30 s cap, since its `retryAfter` is hours) and every later call waits out a cooldown no upstream asked for before failing the same way. Returned as a value, it becomes `opentopodata_daily_limit` outside the pacer.
32. **Deferred:** viewshed rasters, contour generation, returning the terrain profile from line-of-sight (call `elevation_get_profile` on the same two points), and a cross-call elevation cache. First Fresnel zone clearance, once deferred here, is now `frequency_mhz` (§51).
33. **Profile start, end, and net change are required output fields.** A profile with no sample with data fails with `no_coverage`, so every successful result has a first and last sample with data. Optional fields would advertise an absence that cannot occur.
34. **Geometry reports degenerate inputs as values, not throws.** `resamplePath` returns `kind: 'degenerate'` and `lineOfSight` returns `kind: 'endpoint_no_data'`; each tool maps that to its own declared reason with `ctx.fail`, so `data.reason` and the tool-specific recovery reach the wire, and the geometry stays a pure function that tests can call directly.
35. **The extreme grades carry their own distances** (`max_grade_distance_m`, `min_grade_distance_m`), taken from the sample index `profileStats` chose. Locating them by matching the rounded `grade_pct` against the samples labels the first match, which is the wrong sample when two grades round alike and the steeper one comes second.
36. **`include_samples` (default `true`) controls only the profile rows.** Lowering `samples` to reduce response size changes the measurements. Omitting the rows keeps all samples in the summary, leg totals, provenance, counts and notices. The default includes the rows so a sightline caller can inspect terrain between the endpoints.
37. **Line-of-sight output objects state their shared facts once.** `observer`/`target` share one schema, as do `limiting_point`/`first_obstruction`. Their per-field describes are short labels, since units are in the field names. The facts the fields share (coordinate units, the sea- and water-surface rules, the sightline and clearance formulas, Mapzen's missing resolution) are written once in the describe at the first use site: `target`, `first_obstruction`, and `fresnel.limiting_point` point to their twin, and `limiting_point` points to `observer` for the units, surface rule, and resolution the two schemas share. Repeating those facts on every field of every use cost about 860 B of the tool's `tools/list` entry.
38. **A bad 200 names its problem; a dataset this server did not request is a configuration rejection.** `withRetry` rewraps an exhausted error with a `(failed after N attempts)` suffix and an internal `operation` field, so the client builds the final `opentopodata_unavailable` error fresh. A fresh error saying only "did not answer" would read as an outage when the instance answered every time with something unusable, so the parse failure carries its message in `data.detail` through the wrapper, and the final error takes it as its message while its data stays `{ reason, retryable, status? }`. A hit naming a dataset this server did not request is not retried at all: only a misconfigured instance answers that way, and a retry cannot change it, so it maps to `opentopodata_config_rejected` with `status: 200`, beside the 400 naming a dataset the instance lacks, and its recovery sends the caller to the operator rather than back to retry. A hit with no dataset name stays mis-shaped and retried. Messages are this server's own and never quote the upstream, so a dataset name the instance sent is not echoed.
39. **Both rate-limit reasons use seconds.** The framework converts `Retry-After` from delta seconds or an HTTP date. The client keeps whole seconds up to the daily window (86,400 s) and omits unusable or longer waits. A caller can use the same unit for a provider limit and the local daily allowance.
40. **The deadline names the provider it ran out waiting on.** Too many 3DEP requests and a slow or queued Open Topo Data instance need opposite remedies: fewer samples for the first, which would not help the second. The sampler knows which phase it was in, so the message and `data.provider` say so, and each tool's `sampling_deadline_exceeded` recovery covers both cases, since a recovery string is static per reason.
41. **Open Topo Data limit texts hold on both kinds of instance.** `tools/list` advertises every reason's `when` on every deployment, and the rate-limited recovery reaches callers of a self-hosted instance too. The rate-limited recovery states the public instance's limits as the public instance's and notes that a self-hosted instance sets its own; the daily-limit `when` opens by scoping itself to the public instance, the only place its pacer exists. The rate-limited message and recovery also hold for both ways the reason is reached: 429s through every retry, or one 429 whose `Retry-After` is longer than the call can wait, which fails on the first answer. Neither says the instance "kept" refusing.
42. **Each call keeps at most 6 EPQS lookups outstanding.** The EPQS pacer is one per process and serves its queue in arrival order. A call that queued every lookup at once would put a 1-point call arriving 100 ms after a 250-sample call behind all 250 (about 25 s at 10 starts a second), and with about 450 lookups queued the pacer's projected-wait check would refuse newcomers outright, so a caller's `sampling_deadline_exceeded` would come from someone else's load. The sampler instead submits a call's lookups through a window equal to the pacer's in-flight ceiling, the next as one settles, so calls interleave in the queue: a short call waits behind at most one window of each running call, and a call running alone still fills every slot. The cost is that concurrent heavy calls share the rate rather than finishing in turn: two 250-sample calls at once would each take about twice as long and both run out of the budget, which the admission check (§45) prevents by refusing the second. The pacer stays process-wide and first-in, first-out; fairness between callers rather than calls needs a caller identity, which a stateless deployment without auth does not have (Known Limitations).
43. **The public Open Topo Data day is shared, not split per caller.** One daily pacer serves every call in the process, and a stateless deployment has no caller key to divide the 1,000 requests by. A per-call share would not help, since a caller can make more calls, and a fixed per-caller share would cut a single local user's day to a fraction. A hosted deployment that outgrows the shared day points `OPENTOPODATA_BASE_URL` at its own Open Topo Data instance (Known Limitations).
44. **A sightline is at most 1,000 km long** (`sightline_too_long`, checked before any upstream request). The curvature bulge is the parabola `d·(D − d)/(2·R_eff)`, which overstates the true arc height above the chord at the midpoint by `D⁴/(384·R_eff³)`: about 10 m on a 1,000 km line with κ = 0 (6.6 m optical, 4.3 m radio), against a bulge of about 19.6 km. The error grows with D⁴, and near the antipode the formula breaks down: antipodal endpoints would read `blocked` with a clearance of about −6,800 km. The longest photographed terrestrial sightline is about 440 km, so the bound excludes no real sightline, and `elevation_get_profile` still covers a longer route's terrain.
45. **Admission accounts for outstanding EPQS lookups.** The sampler projects how long the existing and proposed EPQS lookups would take at 10 starts per second. It admits the new work when it can drain by the earliest participating deadline, or when there is no other call in the EPQS phase. On refusal, `data.retryAfter` reports the time needed to drain the existing work. Computed calls can already have completed ImageServer batches at that point. The estimate excludes retries and upstream latency, so admitted work can still hit the deadline.
46. **Only HTTP 200 is an answer.** Both clients use `redirect: 'manual'` so an upstream cannot redirect a request to another destination. A 3xx fails without retry and reports the status without disclosing `Location`. EPQS returns `usgs_unavailable`, public Open Topo Data returns `opentopodata_unavailable`, and a self-hosted instance returns `opentopodata_config_rejected`. The operator should confirm the direct terrain or survey base URL. A redirect target may already include `/v1/<dataset>` or `/datasets`, which the client appends itself. Other 2xx responses fail without retry or a body read. Open Topo Data handles those responses directly because `httpErrorFromResponse` would expose the upstream reason phrase and raw `Retry-After` in an `InternalError`. Only a 400 classified as a server request bug passes through as an `InternalError`.
47. **Upstream text stays out of `ctx.log`.** `ctx.log` writes to the process log and also sends every record to the client as `notifications/message`, and the client receives debug records until it sets a level with `logging/setLevel`, whatever `MCP_LOG_LEVEL` says. Debug records quoting an EPQS miss body, an unusable Open Topo Data 200, a 400's `error` text, or an unrequested dataset name would therefore hand the client the upstream text the error messages are written to withhold. `logUpstreamText()` (`src/services/shared/http-attempt.ts`) splits each such record. `ctx.log` gets its fields, a `kind` label, and the text's length in UTF-8 bytes. The framework's process-only `logger` gets the same plus the text's first 200 characters, correlated to the request through `ctx`, for an operator tracing a miss.
48. **Use the catalog collection interval.** EPQS date text uses a zero-based month and weekday. The catalog's `AcquisitionDate` timestamp can transpose month and day or imply precision the source lacks. `StartDate` and `EndDate` preserve partial dates. One bounded point lookup or the existing batch response supplies them without making elevation depend on metadata availability.
49. **A plausibility ceiling, 9,000 m, beside the floor.** It sits above the highest summit (Everest, 8,849 m) and applies to both providers as the floor does (§21): an EPQS value above it is a miss, and so is an Open Topo Data value, whose `dataset` is then ignored. Without it any finite upstream number was a hit. A value of 1.8e306 or more rounds to `Infinity`, which fails the output schema as an unclassified error, smaller ones overflow in a profile's ascent or a grid's mean, and finite absurd values such as 1e9 m would be reported as terrain.
50. **Line of sight takes a caller-set water level, not an automatic rule for 3DEP values below 0 m.** Where 3DEP carries bay bathymetry (San Francisco Bay, Mobile Bay), the bay floor became the surface, so a line passing below the water read `clear`. No automatic rule fits: EPQS marks nothing as bathymetry (the only discriminator is the name of a mosaic raster reached through a second upstream by an internal object id), and its values below 0 m include dry land (Death Valley −84.78 m, the Sacramento Delta islands) and water surfaces below sea level (Salton Sea −72.47 m), so a 0 m floor would misplace both. The caller knows when a line crosses water, so `water_surface_m` sets the level: every sample's surface, endpoints and every dataset included, is `max(elevation, water_surface_m)`, replacing the Mapzen rule (§25), since an explicit input outranks a default and a tide or lake level is often not 0 m. Unset, behavior is unchanged except a notice naming the 3DEP samples below 0 m and the input; points, profile, and grid get no notice, since there the value is the DEM's answer at that spot, and the server instructions say once per session that 3DEP can carry bay bathymetry.
51. **First Fresnel zone clearance is an opt-in ratio against a fixed 0.6 bar, beside the geometric verdict.** Radio planners need to know whether 60% of the first Fresnel zone clears (ITU-R P.530-19 §2.2.2), and the zone is widest mid-path, so the sample that limits it is often not the geometric limiting point. `frequency_mhz` adds `fresnel` with each interior sample's `clearance_m / r₁`, reusing the clearances already computed, so the earth model and the water-surface rule (§50) carry through at no upstream cost. Its verdict words, `sufficient` and `insufficient`, cannot be read as the geometric `clear` or `blocked`, and missing data makes it `indeterminate` exactly as it does the geometric verdict. The bar is fixed rather than an input, since the reported ratio already serves a planner applying P.530's other bars (1.0 at median k); diffraction loss, a custom k factor, and clutter heights stay out of scope.
52. **A displayed value never lands on the other side of its verdict's bar.** Verdicts are decided on unrounded values and the outputs are rounded, so a clearance under 5 mm displayed as `0`, which `limiting_point` says means blocked, beside `clear`, and a Fresnel ratio from 0.595 up to 0.6 displayed as `0.6` beside `insufficient`. A value strictly on the side its bar does not belong to now shows at least one display step past the bar: a positive clearance as at least 0.01 m and 0.1 ft, a ratio under 0.6 as at most 0.59. Values on the bar's own side (clearances of 0 and below, ratios of 0.6 and above) round as before. Clamping changes only those narrow bands, where flooring would move exact values (0.58 floors to 0.57 in IEEE doubles) and every golden.
53. **Batch spatially related 3DEP samples.** Computed tools send adjacent points to the ImageServer so many points over one raster can share a request. Spot heights can be scattered across many rasters, so they keep the EPQS path. The batch phase has its own short deadline to leave time for EPQS fallback on unresolved points.
54. **Keep survey values separate from terrain.** A private raster can use different units, signs and datums. Exposing its native values through a dedicated point tool preserves the terrain contracts and prevents it from entering route or clearance calculations.
55. **Refine a sightline without moving the endpoints.** A new chord changes both the earth bulge and the Fresnel radius. A window retains both anchors and spends the remaining sample budget inside the interval. Required heights use every measured obstruction because the lever arm depends on position.
56. **Pace each Open Topo Data instance independently.** A survey-only instance can coexist with public terrain. Equivalent base URLs share one client and its concurrency limit. Different path prefixes can reach different services on the same gateway, so each gets its own client. Both survey requests stay on the survey instance even when the terrain service remains available.
57. **Group by raster name and dates.** The catalog can reassign a row number, and two rows with the same name can cover different periods. Grouping only by name would attach one interval to samples from another. Keep the list opt-in because its size grows with the number of different rasters on a path.

## Known Limitations

- **Open Topo Data's public limits.** The public instance allows 100 locations per request, 1 request per second, and 1,000 requests per day per IP. Each server process paces itself under them, but its count is process-local. It resets on restart. Several processes on one machine (a stdio server per client session), or other clients on the same address, also draw on the upstream's count, so the upstream can refuse first (`opentopodata_rate_limited`). The public instance's limit response has not been observed.
- **Hosted global coverage.** A hosted deployment sends every user's requests from one address, so on the public instance its whole user base shares 1,000 requests a day: about 1,000 point lookups, or 333 full 250-sample calls, and as few as 111 when retries spend requests too. One caller can spend the shared day in about 18 minutes at the 1.1 s gap. For up to 24 h after, every terrain call that needs public Open Topo Data fails with `opentopodata_daily_limit`, including an `auto` call inside 3DEP coverage with a single 3DEP miss. Global answers on a hosted deployment are therefore best-effort; its own Open Topo Data instance (`OPENTOPODATA_BASE_URL`; MIT-licensed, Docker, loaded with the `srtm30m` and `mapzen` datasets) removes the cap.
- **No per-caller limits in the server.** A stateless deployment without auth has no caller identity, so the server paces each upstream for the whole process and cannot ration one caller against another: a caller sending many heavy calls at once slows USGS 3DEP for every caller, gets other callers' heavy calls refused until its lookups drain, and can spend the public Open Topo Data day.
- **Global resolution.** SRTM is a 30 m radar surface model. Mapzen's 1 arc-second grid is interpolated in places from coarser sources (GMTED2010 at 7.5 arc-seconds over parts of the high latitudes, ETOPO1 at about 1.8 km over the open ocean). So outside 3DEP coverage, profile ascent is underestimated and line of sight misses terrain narrower than the source's true resolution.
- **Whole-meter values.** The public Open Topo Data terrain datasets are integer rasters, and the upstream rounds the bilinear result to the nearest meter. Ascent and descent over gentle terrain from Open Topo Data therefore include 1 m quantization steps.
- **Water.**
  - SRTM reports water inside a land tile as 0 m (Puget Sound returns 0).
  - Beyond SRTM tiles, Mapzen reports sea-floor depth (open Pacific −4,389 m), and points, profiles, and grids include it.
  - 3DEP values over water depend on the raster: hydro-flattened surfaces (Puget Sound −0.36 m), sea level (Gulf coast 0.00 m), or bathymetric values (San Francisco Bay −18 m).
  - Line of sight measures clearance to 0 m over Mapzen values below 0, but uses 3DEP bathymetric values as received, since nothing in an EPQS answer tells bay floor from dry land below sea level. Its notice names the 3DEP samples below 0 m; the caller sets `water_surface_m` to measure the line to the water instead.
- **Mixed models and references.** 3DEP is a bare-earth DEM, typically NAVD88 in the conterminous US; the exact returned raster reference is unverified and can vary elsewhere. Public SRTM is a radar surface model partly including canopy and buildings, using EGM96. Mapzen blends regional sources with unknown/variable references; self-hosted dataset names do not verify their rasters. Values are not transformed to a common datum, and datum alone does not explain differences between providers.
- **Sampling.** Features narrower than the sample spacing are missed: a ridge between line-of-sight samples, a summit between grid nodes, short climbs between profile samples. Spacing is always reported.
- **EPQS throughput.** EPQS is a point endpoint paced at about 10 requests per second. Its process-wide queue admits only work projected to fit the participating calls’ deadlines. For computed calls, this applies to unanswered positions after the ImageServer phase.
- **EPQS miss signaling.** EPQS reports a miss as HTTP 200 with one of several plain-text bodies whose wording varies between identical requests. If an EPQS backend fault ever returned miss text for covered points, `auto` mode would route those points to Open Topo Data; per-sample provenance would show it.
- **Collection dates.** Dates describe the raster and can be incomplete. Point results flag missing end dates. Computed results count 3DEP samples without end dates, including all EPQS fallbacks. No extra catalog lookup runs for those positions.
- **Antimeridian.** A grid box cannot cross longitude 180 (split it). Paths and sightlines crossing it are handled by great-circle math.
- **Line of sight** models terrain only, with no building or vegetation clearance. Its Fresnel check (`frequency_mhz`) covers the first zone against the 60% free-space bar at the chosen earth model's refraction: no diffraction loss, no custom or worst-case k factor, and only at the sample positions, so a ridge between samples can intrude on the zone unseen. Observer and target must be at most 1,000 km apart (`sightline_too_long`); within that, the curvature term is the standard parabolic approximation, which overstates the midpoint bulge by at most about 10 m.

## API Reference

All shapes below were verified live on 2026-10-01. Example coordinates are public reference locations.

### USGS EPQS

- Endpoint: `GET https://epqs.nationalmap.gov/v1/json` (OpenAPI page at `https://epqs.nationalmap.gov/v1/docs`). Served through API Gateway and CloudFront over HTTP/2, `content-type: application/json` on every response, CORS `*`. No auth, no published rate limit, no batch endpoint.
- Parameters: `x` (lon), `y` (lat), `wkid` (4326 or 102100; default 4326), `units` (`Meters` | `Feet`, case-insensitive; live default Meters), `includeDate` (adds `attributes.AcquisitionDate`).
- Hit (200):

  ```json
  {"location":{"x":-122.3321,"y":47.6062,"spatialReference":{"wkid":4326,"latestWkid":4326}},"locationId":0,"value":"52.377716064","rasterId":102575,"resolution":1,"attributes":{"AcquisitionDate":"6/5/2021"}}
  ```

  `units=Feet` returns `"value":171.84290597141376` (a number). `resolution` observed: `1`, `5` (meters); `0.0000308642` (1/9″), `0.0000925926` (1/3″), `0.0002777777796234786` (1″) (degrees). This example shows `includeDate=true`. The server requests `includeDate=false` because EPQS renders the date with a zero-based month and weekday.
- Miss (200, plain text despite the JSON content type), wording varies between identical requests: `Invalid or missing input parameters.` · `Call failed.  [Failed cloud operation: Open, Path: /vsimem/_…aux.xml]` · `Transformation is unavailable for the current image.` · `The operation was attempted on an empty geometry.` (latitude 95) · `The table was not found. [AMD_DEP3Elevation_SML]` (London, alternating with the `Call failed` form). `'spatialReference' parameter is invalid.` for an unknown `wkid`.
- Errors: missing `x` → **400** ` {"errorMessage" : "[BadRequest] missing parameters"}` (with a leading space); wrong path or POST → **403** `{"message":"Missing Authentication Token"}`.
- Unknown parameters: silently ignored (`unitz=Feet` → meters; `units=Furlongs` → meters).
- Coverage verified: CONUS lidar at 1 m (Seattle, Death Valley −84.7 m, Mt. Whitney 4416.2 m); Alaska at 5 m (Anchorage, Denali 6147.0 m, Utqiagvik, Attu); Hawaii, Puerto Rico, USVI at 1 m; Guam 1/9″; Saipan and Pago Pago 1/3″; Canada (Vancouver and Toronto 1/3″; Ottawa, Yellowknife, Whitehorse 1″); Mexico (Tijuana 1/9″; Mexico City 2,251 m and Oaxaca 1″). Misses: open Pacific and Atlantic, offshore Hawaii, London, Havana, Nassau.
- Latency: single requests 0.06–2.2 s. 24 points at 6 concurrent: 2.2 s wall, p50 0.20 s, p90 1.23 s. 40 points at 10 concurrent: 4.5 s wall, p50 0.70 s, p90 2.27 s; all 200. Body size 160–240 bytes.

### USGS 3DEP ImageServer

- Base endpoint: `https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer`.
- `POST getSamples`: form-encoded `geometry` is an Esri multipoint with longitude-first coordinate pairs and WKID 4326. The request sets `geometryType=esriGeometryMultipoint`, `returnFirstValueOnly=true`, `outFields=Name,StartDate,EndDate` and `interpolation=RSP_NearestNeighbor`. `samples[].locationId` indexes the submitted batch. EPQS handles positions left unanswered by the batch.
- `POST query` selects catalog rows by `objectIds`. `features[].attributes.OBJECTID` identifies the requested row. `Name` is text, `StartDate` an integer and `EndDate` text. Both dates can have four, six or eight digits.

### Open Topo Data (public instance)

- Endpoint: `POST https://api.opentopodata.org/v1/{datasets}` (also `GET …?locations=lat,lon|lat,lon`). API docs at `https://www.opentopodata.org/api/`. Behind Cloudflare, `content-type: application/json`, response header `x-opentopodata-version: 1.9.0`, no rate-limit or quota headers, no auth.
- Public limits (home page): max 100 locations per request, max 1 call per second, max 1,000 calls per day. The maintainer's GitHub replies say the limits are per IP. Those replies also suggest self-hosting or proxying through your own server for more, and offer whitelisting by email for research and small projects. The API docs page calls the public instance available for testing. No other terms are published; the software is MIT-licensed.
- Datasets used:
  - `srtm30m`: SRTM GL1 v3, 1 arc-second, coverage "Latitudes -60 to 60". Water inside a tile is 0 m; a location with no tile returns null.
  - `mapzen`: Mapzen terrain tiles v1.1 (downloaded from AWS in May 2020), 1 arc-second, global including bathymetry, parts interpolated from lower-resolution sources.
- Request (POST, JSON): `{"locations":"47.6062,-122.3321|30,-140","interpolation":"bilinear"}`. The upstream reads each JSON value through Python `str()`; unknown keys and parameters are ignored (`interpolaton=nearest&datset=srtm90m` returned the same value as without them).
- 200, keys sorted, whole-meter values as floats, location echoed as parsed:

  ```json
  {"results":[{"dataset":"srtm30m","elevation":59.0,"location":{"lat":47.6062,"lng":-122.3321}},{"dataset":"mapzen","elevation":-4389.0,"location":{"lat":30.0,"lng":-140.0}}],"status":"OK"}
  ```

  With `srtm30m,mapzen`: Seattle `srtm30m` 59; London `srtm30m` 18; Death Valley `srtm30m` −77; Puget Sound inside an SRTM tile `srtm30m` 0; Tromsø (69.65°N) `mapzen` 9; open Pacific (30°N 140°W) `mapzen` −4,389; 40°N 180° `mapzen` −5,241; 89.9°N `mapzen` −4,168; McMurdo `mapzen` 8; South Pole `mapzen` 2,801. No null on the public instance.
- A null `elevation` still carries a `dataset` (the last dataset whose bounds held the point), per the upstream source (`backend.get_elevation`).
- 100 locations by POST: 200, 14.9 KB, 0.54 s, all integer values. Single requests 0.2–0.5 s.
- Errors, `{"error","status":"INVALID_REQUEST"}` with HTTP **400**:
  - `Too many locations provided (101), the limit is 100.`
  - `Unable to parse location '95,10' in position 1. Latitude must be between -90 and 90. Provide locations in lat,lon order.`
  - `Dataset 'mapzenx' not in config.`
  - Server errors (from the source): HTTP **500** `{"status":"SERVER_ERROR","error":…}`. The limit response (429 or otherwise) was not reproduced.
- Mapzen required attribution (tilezen/joerd `docs/attribution.md`), carried verbatim by `attributionFor()` and the README:

  ```text
  * ArcticDEM terrain data DEM(s) were created from DigitalGlobe, Inc., imagery and
    funded under National Science Foundation awards 1043681, 1559691, and 1542736;
  * Australia terrain data © Commonwealth of Australia (Geoscience Australia) 2017;
  * Austria terrain data © offene Daten Österreichs – Digitales Geländemodell (DGM)
    Österreich;
  * Canada terrain data contains information licensed under the Open Government
    Licence – Canada;
  * Europe terrain data produced using Copernicus data and information funded by the
    European Union - EU-DEM layers;
  * Global ETOPO1 terrain data U.S. National Oceanic and Atmospheric Administration
  * Mexico terrain data source: INEGI, Continental relief, 2016;
  * New Zealand terrain data Copyright 2011 Crown copyright (c) Land Information New
    Zealand and the New Zealand Government (All rights reserved);
  * Norway terrain data © Kartverket;
  * United Kingdom terrain data © Environment Agency copyright and/or database right
    2015. All rights reserved;
  * United States 3DEP (formerly NED) and global GMTED2010 and SRTM terrain data
    courtesy of the U.S. Geological Survey.
  ```

### Not applicable

- No pagination: EPQS answers one point per request and Open Topo Data every requested point (up to 100) in one response.
- No faceted or filtered search exists on either upstream, so there are no facet counts to verify.
