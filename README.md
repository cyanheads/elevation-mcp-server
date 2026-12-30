<div align="center">
  <h1>@cyanheads/elevation-mcp-server</h1>
  <p><b>Look up elevation worldwide, profile route ascent/descent, grid areas, check terrain line of sight via MCP. STDIO or Streamable HTTP.</b>
  <div>4 Tools · 1 optional self-hosted tool</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.4.2-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/elevation-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.6.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/elevation-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/elevation-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.5.0-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/elevation-mcp-server/releases/latest/download/elevation-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22elevation-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Felevation-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

<div align="center">

**Public Hosted Server:** [https://elevation.caseyjhand.com/mcp](https://elevation.caseyjhand.com/mcp)

</div>

---

## Overview

Elevation and terrain analysis anywhere on Earth, from USGS 3DEP (1–30 m across the US) and Open Topo Data worldwide. Look up spot heights, measure a route's climbs and grades, find an area's high and low points, and check whether terrain blocks a line of sight. No API key required.

### Tools

| Tool | Description |
|:---|:---|
| `elevation_get_points` | Ground elevation at 1–100 coordinates, in meters and feet, with the dataset and resolution behind each value |
| `elevation_get_profile` | Sample a route through its waypoints and report distance, ascent, descent, elevation range, steepest grades and optional leg totals |
| `elevation_get_grid` | Sample a node grid over a bounding box and report its highest and lowest points, mean elevation, and relief |
| `elevation_check_line_of_sight` | Check terrain and radio clearance, estimate required endpoint heights and sample a section of the same sightline more densely |
| `elevation_get_bathymetry` | Read signed values from one operator-selected raster on a self-hosted Open Topo Data instance (opt-in) |

### Agent skill

The [elevation-guide](./skills/elevation-guide/SKILL.md) covers how to assess routes, narrow a summit search, size a mast and interpret a private bathymetry survey. Plugin installs discover it in root `skills/`; npm, Docker, and MCPB distributions include it. MCP clients can read `skill://elevation-guide/SKILL.md` as a resource or use the Skills extension.

## Capability reference

Every successful result includes `vertical_reference` on both response surfaces. Public SRTM uses EGM96; NAVD88 is typical for 3DEP in the conterminous US, but the returned raster reference is unverified and can vary elsewhere. Mapzen and self-hosted Open Topo Data references are unknown/variable. No-data-only results establish no height reference. Heights are returned without transformation; mixed datasets are not normalized to a common datum. `water_surface_m` needs a compatible terrain reference; zero or `source: opentopodata` alone does not establish compatibility.

**3DEP collection dates** describe the source raster. A project can span several surveys, so a point may have been measured earlier than the last date shown. Dates retain the catalog's precision (`YYYY`, `YYYY-MM` or `YYYY-MM-DD`).

Profiles, grids and sightlines with 3DEP data return `acquisition_range`. Its `earliest` and `latest` cover samples with known end dates. A missing start uses the end for that comparison. Check `samples_without_dates` for 3DEP hits excluded from the range. Set `include_rasters: true` to list named rasters by sample count, largest first. The same name can appear with different collection dates.

### `elevation_get_points` <sub>tool</sub>

- `points`: 1–1,000 `{lat, lon}` objects in decimal degrees (WGS84), or a single point. Only the first 100 are validated and sampled; the remainder stays unvalidated
- `requested_points`, `processed_points`, and `remaining_points` count submitted positions, including duplicates and misses. `next_offset` is the index after this call's processed prefix, or `null` when exhausted; continue with `originalPoints.slice(next_offset)`, where `originalPoints` is the array submitted in that call. Use each newly submitted array for the next slice
- Each point has status `ok` or `no_data`. Hits include elevation in meters and feet, the dataset, and resolution when available. `points_with_data` counts the hits
- 3DEP hits can include `raster_name` (project or tile), `acquisition_start_date` and `acquisition_date` (collection end). The notice flags missing end dates. USGS can reassign the catalog row number `raster_id`

---

### `elevation_get_bathymetry` <sub>optional tool</sub>

Only available when the operator [configures a self-hosted dataset](#configuration). Submit `points` as for `elevation_get_points`, with the same 100-point limit per call and `next_offset` continuation. The server always queries the configured dataset. It never substitutes terrain data.

`requested_dataset` names the configured raster or group. Each hit gives its actual `dataset` and signed `value` in native raster units. A null result becomes `no_data`.

[Open Topo Data](https://www.opentopodata.org/api/) uses bilinear interpolation and rounds results for integer rasters. Blending neighboring cells can mask a shallow spot. A sample can differ from the nearest cell and cannot establish minimum depth. Check the survey metadata for the units, sign convention and vertical reference before interpreting a reading. The value alone cannot establish water depth, navigational clearance or compliance with a depth threshold.

---

### `elevation_get_profile` <sub>tool</sub>

- Submit 2–1,000 `path` vertices in travel order. The profile keeps both endpoints and moves nearby samples onto waypoints where spacing allows. `samples` defaults to 100 and accepts 2–250. Requests of 251–1,000 are served at 250 with a notice by default
- `sample_interval_m` is average spacing. Grades use the distance between measured samples. A sample on a vertex carries its zero-based `vertex_index` in the submitted path. Consecutive duplicates keep the first index. The notice counts skipped waypoints
- For stages, pass interior vertex indices in `leg_breaks`. For example, `[2, 5]` on an eight-vertex route requests legs 0–2, 2–5 and 5–7. Breaks take priority and can change which points are sampled. The notice names skipped breaks where legs merged
- Each row in `legs` reports its boundary indices, distance and missing sample count. Ascent and descent are absent if no pair could be measured. Across a gap, the change counts in the leg where data resumes
- `summary` carries `total_distance_m`, `ascent_m` / `descent_m` (and feet), start, end, min, and max elevation, `highest_point` / `lowest_point`, and `max_grade_pct` / `min_grade_pct` with where each occurs; ascent depends on the reported `sample_interval_m`. Fails as `degenerate_path` (under 1 m of route), `antipodal_path` (add an intermediate waypoint between the identified zero-based input vertices), or `no_coverage` (no sample has data)
- `include_samples` (default `true`) returns `samples[]` (distance, position, elevation, grade, dataset, and resolution per sample); `false` omits it and the sample table, and the rest of the result is unchanged

---

### `elevation_get_grid` <sub>tool</sub>

- `south`, `west`, `north`, `east` edges in decimal degrees (a box can't cross longitude 180); `rows` and `cols` 2–25 each (default 10), with `rows × cols` at most 250
- `elevations_m` and `cell_datasets` matrices indexed `[row][col]` (row 0 north, column 0 west, `null` without data), plus `summary.highest`, `summary.lowest`, `mean_elevation_m`, and `relief_m`. Fails as `invalid_bbox`, `too_many_cells`, or `no_coverage`
- Nodes are point samples with the edges included, not cell averages

---

### `elevation_check_line_of_sight` <sub>tool</sub>

- `observer` and `target` points, at most 1,000 km apart; `observer_height_m` (default 1.7) and `target_height_m` (default 0), each 0–10,000 m above ground; `earth_model` `flat`, `geometric`, `optical` (default, κ 0.13), or `radio` (κ 0.25); `samples` 3–250 (default 100, with 251–1,000 served at 250 with a notice by default); optional `water_surface_m` (-500 to 9,000) and `frequency_mhz` (30–300,000)
- `verdict` is `clear`, `blocked`, or `indeterminate` (samples without data leave the line unconfirmed), with `min_clearance_m` / `min_clearance_ft`, the `limiting_point`, and the `first_obstruction` when blocked. Fails as `same_endpoints` (under 1 m apart), `sightline_too_long` (over 1,000 km apart), or `endpoint_no_data`
- `required_heights` gives the smallest passing height in whole centimeters, expressed in meters above the modeled surface. Each estimate changes one endpoint and holds the other fixed. A height above 10,000 m exceeds the input limit. Terrain contact blocks the line. With `frequency_mhz`, the two Fresnel heights allow equality at 60%. The estimates cover only interior samples with data and are absent if none have data
- `window_m` concentrates the same sample budget on part of the line. For example, `{"start_m": 2000, "end_m": 3000}` checks the third kilometer on the original chord. Both bounds and both original endpoints count toward `samples`. A strictly interior window needs at least four samples. Missing or negative bounds fail with `invalid_arguments`. Reversed, empty, unresolvable or overlong windows fail with `invalid_window`. Only the window contributes to the verdict, heights and spacing. Use the returned `distance_m` as the end of the last window
- A `clear` or `indeterminate` result warns when reported spacing exceeds both 30 m and 20 times the finest answering resolution. A ridge can fall between samples. At the 250-sample cap the verdict applies at the sampled points
- `frequency_mhz` adds `fresnel`: a `sufficient`, `insufficient`, or `indeterminate` verdict against the 60% free-space bar of the first Fresnel zone, `min_clearance_ratio` (clearance over zone radius), and the sample that limits it, which is often not `limiting_point`
- Terrain only: buildings and vegetation count only as far as the elevation source captures them. Where Mapzen reports sea-floor depth, clearance is measured to the sea surface; USGS 3DEP values below 0 m (bay floor in some bays, or dry land) count as received unless `water_surface_m` sets a water level, which then applies to every sample

---

### Provider failures

| Reason | Code | When |
|:---|:---|:---|
| `usgs_unavailable` | `ServiceUnavailable` | USGS 3DEP did not answer or rejected the request; `data.retryable` says whether retrying can help |
| `opentopodata_unavailable` | `ServiceUnavailable` | Open Topo Data did not answer, rejected the request, or sent an unusable response; `data.retryable` as above |
| `opentopodata_rate_limited` | `RateLimited` | Open Topo Data kept answering HTTP 429, or asked for a wait over 8 s; `data.retryAfter` in seconds when it sent one of at most a day |
| `opentopodata_daily_limit` | `RateLimited` | Public instance only: this server already sent 1,000 requests in the trailing 24 hours, so none was sent; `data.retryAfter` is the seconds until a slot frees |
| `opentopodata_config_rejected` | `ConfigurationError` | The terrain or survey instance answered 401, 403, or 404, redirected (self-hosted only; never followed), lacks a required dataset, caps locations below 100, or answered from a dataset this server didn't request; the operator must fix it |
| `sampling_deadline_exceeded` | `Timeout` | The 45 s sampling budget ran out, or outstanding EPQS lookups left no time for this call's point requests. `data.provider` names the provider. On an EPQS queue refusal, `data.retryAfter` gives the seconds until existing lookups drain |

A coverage miss leaves that point without data. A required elevation lookup that fails stops the call. An unavailable acquisition date leaves the elevation intact.

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

Elevation-specific:

- The four terrain tools accept `source`. `auto` (default) queries USGS 3DEP inside its coverage and sends 3DEP misses and everything outside it to Open Topo Data; `usgs_3dep` and `opentopodata` pin one provider. Only a coverage miss falls back, never an outage
- For terrain, Open Topo Data answers from SRTM GL1 v3 (about 30 m, land between 60°N and 56°S), then Mapzen terrain tiles where SRTM has no tile: high latitudes, Antarctica, and ocean bathymetry
- Profiles, grids, and sightlines batch USGS 3DEP samples through the ImageServer in groups of up to 50, then use point queries (EPQS) for unanswered positions. Spot heights use EPQS. Open Topo Data takes up to 100 points per request. Sampling has a 45 s budget
- The public Open Topo Data instance is paced under its published limits: one request at a time, starts at least 1.1 s apart, at most 1,000 in any trailing 24 hours per server process
- Profiles, grids, and sightlines are computed locally from point samples, with great-circle distances and resampling and earth curvature with standard refraction

Agent-friendly output:

- Each terrain point, profile sample, grid cell, and sightline point names its `dataset` (`usgs_3dep`, `srtm30m`, `mapzen`) and, except for Mapzen, its `resolution_m` (`resolution_m_range` on profiles and grids); computed results add `datasets_used` counts, and a `Sources:` line credits every dataset that answered
- Absent stays absent: a point or sample without data omits its elevation and a grid cell is `null`, never 0; summaries report how many values had data
- Notices flag what changes interpretation: results mixing 3DEP and Open Topo Data, Mapzen values below 0 m (sea-floor depths), 3DEP values below 0 m on a sightline, sample spacing coarser or finer than the source, thin clearance margins, and a clear radio path short of 60% Fresnel clearance

## Getting started

Connect to the public instance:

```sh
claude mcp add --transport http elevation-mcp-server https://elevation.caseyjhand.com/mcp
```

Every hosted caller shares one Open Topo Data allowance of 1,000 requests a day. Under `auto`, 3DEP answers inside its coverage and Open Topo Data handles the rest. For sustained global use, run your own instance:

```sh
claude mcp add elevation-mcp-server -- npx -y @cyanheads/elevation-mcp-server
```

Other MCP clients use this local configuration:

```json
{
  "mcpServers": {
    "elevation-mcp-server": {
      "command": "npx",
      "args": ["-y", "@cyanheads/elevation-mcp-server"]
    }
  }
}
```

See [Running the server](#running-the-server) for source and Docker setup.

## Configuration

| Variable | Description | Default |
|:---|:---|:---|
| `OPENTOPODATA_BASE_URL` | Terrain base URL. Blank selects the public instance. | `https://api.opentopodata.org` |
| `OPENTOPODATA_BATHYMETRY_BASE_URL` | Self-hosted Open Topo Data URL for survey samples and dataset checks. Blank inherits the terrain URL. | `OPENTOPODATA_BASE_URL` |
| `OPENTOPODATA_BATHYMETRY_DATASET` | One installed dataset name on the self-hosted instance. Enables `elevation_get_bathymetry`. | unset (off) |
| `ELEVATION_REPAIR_OPTIONAL_SCALARS` | Accept unambiguous numeric and boolean strings for optional tool fields when the repaired value passes validation. | `true` |
| `ELEVATION_CLAMP_LIMITS` | Serve profile and sightline `samples` requests of 251–1,000 at 250 with a notice. Set to `false` to reject counts above 250. | `true` |
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_PORT` | HTTP server port. | `3010` |
| `MCP_SESSION_MODE` | HTTP session mode: `stateless`, `stateful`, or `auto`. Overrides the stateless application default. | `stateless` |
| `MCP_AUTH_MODE` | Authentication: `none`, `jwt`, or `oauth`. Under `jwt` or `oauth`, each tool requires the scope `tool:<tool_name>:read`. | `none` |
| `MCP_LOG_LEVEL` | Log level (`debug`, `info`, `warning`, `error`, etc.). | `info` |
| `LOGS_DIR` | Directory for log files (Node.js only). Relative paths resolve from the server package. | `<app-root>/logs` |
| `OTEL_ENABLED` | Enable [OpenTelemetry](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry). | `false` |
| `MCP_USAGE_REPORTING` | Opt in to a daily summary of tool-call counts, failure types, and latency sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

Both URLs accept HTTP or HTTPS and optional path prefixes. A query or fragment prevents startup. Each self-hosted instance allows four concurrent requests without rate windows. Terrain and survey calls to the same base URL share that limit. Allow at least 100 locations per request. Terrain calls to Open Topo Data require `srtm30m` and `mapzen`. Bathymetry calls work with just the named dataset.

To keep terrain on the public instance and use a local survey listed at `/datasets`, set these variables before startup.

```dotenv
OPENTOPODATA_BATHYMETRY_BASE_URL=http://127.0.0.1:5000
OPENTOPODATA_BATHYMETRY_DATASET=bay_survey
```

If the same private instance serves terrain and survey data, set `OPENTOPODATA_BASE_URL` and the dataset name. Leave `OPENTOPODATA_BATHYMETRY_BASE_URL` blank. The public instance cannot serve private surveys.

Use the exact [Open Topo Data dataset name](https://www.opentopodata.org/server/). Configure missing raster cells as NODATA so the API returns null. For a group, the instance must list the answering child in `/datasets`.

See [`.env.example`](./.env.example) for every server setting and the common framework overrides.

### Usage reports

Usage reports (telemetry) are **off by default**. Set `MCP_USAGE_REPORTING=true` to opt in. The setting also accepts `1`, `yes`, `on`, `y` and `enabled`, ignoring case. Setting `DO_NOT_TRACK` to any nonempty value other than `0`, `false`, `no` or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Known limitations

- **Open Topo Data's public limits.** The public instance allows 100 locations per request, 1 request per second, and 1,000 requests per day per IP address. Each server process paces itself under them, but its count is process-local and resets on restart. Several processes on one machine (a stdio server per client session), or other clients on the same address, also draw on the upstream's count, so the upstream can refuse first (`opentopodata_rate_limited`).
- **Shared deployments.** A deployment serving many users sends all their requests from one address, so on the public instance they share one 1,000-a-day allowance: about 1,000 point lookups, or 333 full 250-sample calls, and as few as 111 when retries spend requests too. Once it is spent, every terrain call that needs public Open Topo Data fails with `opentopodata_daily_limit` for up to 24 hours, including an `auto` call with a single 3DEP miss, so global answers on such a deployment are best-effort; pointing `OPENTOPODATA_BASE_URL` at its own instance (loaded with `srtm30m` and `mapzen`) removes the cap. The server has no caller identity to ration by, so one caller's heavy calls slow USGS 3DEP and can spend the public day for everyone.
- **Global resolution.** SRTM is a 30 m radar surface model. Mapzen's 1 arc-second grid is interpolated in places from coarser sources (GMTED2010 at 7.5 arc-seconds over parts of the high latitudes, ETOPO1 at about 1.8 km over the open ocean). Outside 3DEP coverage, profile ascent is underestimated and line of sight misses terrain narrower than the source's true resolution.
- **Whole-meter values.** The public Open Topo Data terrain datasets are integer rasters. The upstream rounds the interpolated result to the nearest meter, so ascent and descent over gentle terrain include 1 m quantization steps.
- **Water.** SRTM reports water inside a land tile as 0 m. Beyond SRTM's tiles, Mapzen reports sea-floor depth, and points, profiles, and grids include it. 3DEP values over water depend on the raster: a hydro-flattened surface, sea level, or bathymetry. Line of sight measures clearance to 0 m over Mapzen values below 0, but uses 3DEP values below 0 m as received, since nothing in a USGS answer tells bay floor from dry land below sea level; its notice flags them, and `water_surface_m` measures a line over water to the water instead.
- **Mixed models.** 3DEP is a bare-earth DEM, typically NAVD88 in the conterminous US; the exact returned raster reference is unverified and can vary elsewhere. Public SRTM is a radar surface model that partly includes canopy and buildings, using EGM96. Mapzen blends regional sources; self-hosted dataset names do not verify the reference. Heights are not transformed to a common datum, and datum alone does not explain differences between providers.
- **Sampling.** Features narrower than the sample spacing are missed: a ridge between line-of-sight samples, a summit between grid nodes (re-grid a smaller box around `summary.highest` to refine it), short climbs between profile samples. Spacing is always reported.
- **USGS 3DEP throughput.** EPQS starts about 10 point requests per second. When the EPQS queue cannot fit a call's remaining point lookups within the sampling budget, the call fails with `sampling_deadline_exceeded` and `data.retryAfter`. For a computed call this can happen after ImageServer batches have run.
- **Acquisition dates.** Point lookups spend at most 4 s of the remaining sampling budget on catalog metadata. A timeout or missing end date leaves the elevation intact and triggers a notice. Computed tools use metadata from the batch response. Positions answered by EPQS count toward `samples_without_dates`. If no end dates are known, both range bounds are absent.
- **Antimeridian.** A grid box cannot cross longitude 180, so split it into two calls. Paths and sightlines crossing it work. Open Topo Data receives −180° wherever a longitude rounds to +180° at six decimals. The returned coordinates keep their original sign.
- **Line of sight** is limited to 1,000 km, where the parabolic curvature approximation overstates the midpoint rise by up to about 10 m. Its Fresnel check covers the first zone against the 60% bar at the chosen earth model, at the sample positions only, with no diffraction loss or worst-case k factor.

## Running the server

Requires Bun 1.5.0+ or Node.js 24+. Both elevation providers are keyless. For heavy global use, set `OPENTOPODATA_BASE_URL` to a self-hosted Open Topo Data instance with `srtm30m`, `mapzen`, and at least 100 locations per request.

```sh
git clone https://github.com/cyanheads/elevation-mcp-server.git
cd elevation-mcp-server
bun install
cp .env.example .env
```

For Docker over stdio:

```sh
docker run -i --rm -e MCP_TRANSPORT_TYPE=stdio ghcr.io/cyanheads/elevation-mcp-server:latest
```

For HTTP from source:

```sh
MCP_TRANSPORT_TYPE=http MCP_HTTP_PORT=3010 bun run start:http
# http://localhost:3010/mcp
```

### Local development

- **Build and run the production version**:

  ```sh
  # One-time build
  bun run rebuild

  # Run the built server
  bun run start:http
  # or
  bun run start:stdio
  ```

- **Run checks and tests**:
  ```sh
  bun run devcheck  # Lints, formats, type-checks, and more
  bun run test      # Runs the test suite
  ```

## Project structure

| Directory | Purpose |
|:---|:---|
| `src/index.ts` | `createApp()` entry point: registers the available tools, builds the server instructions from config, and starts and disposes the elevation services. |
| `src/config` | Upstream and argument-handling settings, parsed with Zod. |
| `src/mcp-server/tools/definitions` | Tool definitions (`*.tool.ts`). |
| `src/mcp-server/tools/shared` | Input schemas, output schemas, and `format()` helpers shared by tools. |
| `src/services/elevation` | `ElevationSampler` (routing, 3DEP coverage envelope, per-call budget), geometry, attribution, and unit helpers. |
| `src/services/usgs-epqs` | USGS EPQS point lookups, ImageServer batch sampling, and raster catalog dates. |
| `src/services/opentopodata` | Open Topo Data client and its request pacers. |
| `src/services/shared` | Provider transport, timed fetch attempts, and bounded body reads. |
| `docs/design.md` | Design: tool contracts, computation, services, decisions, and limitations. |
| `skills/elevation-guide/` | Published workflow and interpretation gates for agents calling the terrain tools. |
| `tests/` | Unit and tool tests against a mocked upstream. |

## Development guide

See [`CLAUDE.md`](./CLAUDE.md) for development guidelines and architectural rules. The short version:

- Handlers throw, framework catches — no `try/catch` in tool logic
- Use `ctx.log` for logging, `ctx.state` for storage
- Register new tools in `allToolDefinitions` in `src/mcp-server/tools/definitions/index.ts`
- Wrap external API calls: validate raw → normalize to domain type → return output schema; never fabricate missing fields

## Data sources and attribution

| Dataset | `dataset` id | Served by | Terms |
|:---|:---|:---|:---|
| USGS 3D Elevation Program (3DEP) | `usgs_3dep` | USGS Elevation Point Query Service and [3DEP ImageServer](https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer) | Public domain (U.S. federal government work). Credit the U.S. Geological Survey, 3D Elevation Program. |
| SRTM GL1 v3 | `srtm30m` | Open Topo Data | Public domain (NASA/USGS). |
| Mapzen terrain tiles v1.1 | `mapzen` | Open Topo Data | Requires the multi-source attribution below. |
| Self-hosted bathymetry | Operator-configured name or answering child | Open Topo Data | Check the survey provider’s license and attribution requirements. |

Each successful terrain result's `Sources:` line credits each dataset that answered and includes the full Mapzen attribution when applicable. For private bathymetry, consult the operator for the credit requirements of each answering dataset. The public Open Topo Data instance publishes no terms beyond its usage limits. Its server software is MIT-licensed and self-hostable.

Mapzen terrain tiles attribution, verbatim from the tilezen/joerd attribution document:

- ArcticDEM terrain data DEM(s) were created from DigitalGlobe, Inc., imagery and funded under National Science Foundation awards 1043681, 1559691, and 1542736;
- Australia terrain data © Commonwealth of Australia (Geoscience Australia) 2017;
- Austria terrain data © offene Daten Österreichs – Digitales Geländemodell (DGM) Österreich;
- Canada terrain data contains information licensed under the Open Government Licence – Canada;
- Europe terrain data produced using Copernicus data and information funded by the European Union - EU-DEM layers;
- Global ETOPO1 terrain data U.S. National Oceanic and Atmospheric Administration
- Mexico terrain data source: INEGI, Continental relief, 2016;
- New Zealand terrain data Copyright 2011 Crown copyright (c) Land Information New Zealand and the New Zealand Government (All rights reserved);
- Norway terrain data © Kartverket;
- United Kingdom terrain data © Environment Agency copyright and/or database right 2015. All rights reserved;
- United States 3DEP (formerly NED) and global GMTED2010 and SRTM terrain data courtesy of the U.S. Geological Survey.

This server is independent of the U.S. Geological Survey and of Open Topo Data, and is not endorsed by either.

## Contributing

Issues are welcome at the [issue tracker](https://github.com/cyanheads/elevation-mcp-server/issues).

## License

This project is licensed under the Apache 2.0 License. See the [LICENSE](./LICENSE) file for details.
