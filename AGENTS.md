# Developer Protocol

**Server:** elevation-mcp-server
**Version:** 0.4.1
**Framework:** [@cyanheads/mcp-ts-core](https://www.npmjs.com/package/@cyanheads/mcp-ts-core) `^0.13.29`
**Engines:** Bun ≥1.5.0, Node ≥24.0.0
**MCP SDK:** `@modelcontextprotocol/server` ^2.6.0
**Zod:** ^4.6.7

> **Read the framework docs first:** `node_modules/@cyanheads/mcp-ts-core/CLAUDE.md` contains the full API reference — builders, Context, error codes, exports, patterns. This file covers server-specific conventions only.

---

## What's Next?

When the user asks what's next or needs direction, suggest options based on the current project state. Common next steps:

1. **Re-run the `setup` skill** — ensures CLAUDE.md, skills, structure, and metadata are populated and up to date with the current codebase
2. **Run the `design-mcp-server` skill** — if the tool/resource surface hasn't been mapped yet, work through domain design
3. **Add tools/resources/prompts or published skills** — scaffold definitions with `add-tool`, `add-app-tool`, `add-resource`, `add-prompt`; author a root `skills/` workflow with `add-skill`
4. **Add services** — scaffold domain service integrations using the `add-service` skill
5. **Add tests** — scaffold tests for existing definitions using the `add-test` skill
6. **Field-test definitions** — exercise tools/resources/prompts with real inputs using the `field-test` skill, get a report of issues and pain points
7. **Run `devcheck`** — lint, format, typecheck, and security audit
8. **Run the `security-pass` skill** — audit handlers for MCP-specific security gaps: output injection, scope blast radius, input sinks, tenant isolation
9. **Run the `polish-docs-meta` skill** — finalize README, CHANGELOG, metadata, and agent protocol for shipping
10. **Run the `maintenance` skill** — investigate changelogs, adopt upstream changes, and sync skills after `bun update --latest`

Tailor suggestions to what's actually missing or stale — don't recite the full list every time.

---

## Core Rules

- **Logic throws, framework catches.** Tool/resource handlers are pure — throw on failure, no `try/catch`. Plain `Error` is fine; the framework catches, classifies, and formats. Use error factories (`notFound()`, `validationError()`, etc.) when the error code matters.
- **Use `ctx.log`** for request-scoped logging. No `console` calls.
- **Use `ctx.state`** for tenant-scoped storage. Never access persistence directly.
- **Need input the caller didn't supply?** `return ctx.requestInput(...)` and read `ctx.inputs` when the handler is re-entered. Never `await` for user input mid-handler.
- **Secrets in env vars only** — never hardcoded.
- **Cut noise.** Add only what earns its place: no speculative generality, no guards for states the framework already prevents (Zod-validated params, classified errors), no abstraction until a third caller proves it, no option nothing sets.
- **Close the loop on issues.** When implementing work tracked by a GitHub issue, comment on the issue with what landed and close it. Do both — a comment without a close leaves stale issues open; a close without a comment leaves no record of what shipped. The comment is for future readers — state the concrete changes, not the conversation that produced them.

---

## Patterns

### Tool

Trimmed from `src/mcp-server/tools/definitions/get-points.tool.ts`; the file is the source of truth. The input and output item schemas, five of the six error entries, the notice builder, and `format()` are condensed here. The other three tools follow the same shape and add pure geometry before and after the sampler call.

```ts
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { boundedArray, PointSchema, SourceSchema } from '@/mcp-server/tools/shared/inputs.js';
import { attributionFor } from '@/services/elevation/attribution.js';
import { getElevationSampler } from '@/services/elevation/elevation-sampler.js';
import { SOURCE_MODES } from '@/services/elevation/types.js';

export const getPointsTool = tool('elevation_get_points', {
  title: 'Get Point Elevations',
  description: 'Look up ground elevation at up to 100 coordinates in one call, …',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  auth: ['tool:elevation_get_points:read'],
  input: z.object({
    points: PointsSchema.describe('1–1,000 submitted points; validate and sample only the first 100. …'),
    source: SourceSchema,
  }),
  output: z.object({
    points: z.array(PointResultSchema).describe('One entry per input point, in input order.'),
    points_with_data: z.number().int().describe('Number of points with status ok.'),
    source_mode: z.enum(SOURCE_MODES).describe('The source the call used (auto unless the caller chose one).'),
  }),
  enrichment: {
    notice: z.string().optional().describe('Guidance on points without data, …'),
    attribution: z
      .string()
      .describe('Sources to credit for the returned values, one line per dataset that answered.'),
  },
  enrichmentTrailer: { attribution: { label: 'Sources' } },
  errors: [
    {
      reason: 'usgs_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'USGS 3DEP failed: …',
      recovery: 'USGS 3DEP did not answer or rejected the request. … re-call it with source opentopodata …',
      thrownBy: 'service',
    },
    // opentopodata_unavailable, opentopodata_rate_limited, opentopodata_daily_limit,
    // opentopodata_config_rejected, sampling_deadline_exceeded: same shape, thrownBy 'service'
  ],

  async handler(input, ctx) {
    const served = input.points.slice(0, MAX_POINTS).map((point) => PointSchema.parse(point));
    const samples = await getElevationSampler().sample(served, input.source, ctx);
    ctx.enrich({ attribution: attributionFor(samples) }); // before any ctx.fail or notice branch

    const points = samples.map(toPointResult);
    const notice = buildNotice(points, input.source);
    if (notice) ctx.enrich.notice(notice);

    return {
      points,
      points_with_data: points.filter((point) => point.status === 'ok').length,
      source_mode: input.source,
    };
  },

  // format() populates content[], the markdown twin of structuredContent. Different
  // clients read different surfaces (Claude Code → structuredContent, Claude Desktop →
  // content[]); `format-parity` requires every output field in the rendered text.
  format: (result) => [{ type: 'text', text: '…' }], // heading line + one table row per point
});
```

Conventions this surface holds to, and that a new tool inherits:

- **Every elevation comes from `ElevationSampler`.** Computed tools call `sample(points, source, ctx, 'computed')` to try 3DEP ImageServer batches first and use EPQS for unanswered positions. Spot heights use EPQS followed by a bounded raster catalog lookup. The sampler owns coverage routing, dedupe, EPQS admission and its 6-lookup window, Open Topo Data chunks of 100, the 45 s budget, and error normalization. `sampleBathymetry` uses only the configured private dataset and keeps its signed bilinear samples in native units. Open Topo Data rounds results for integer rasters.
- **Shared inputs live in `tools/shared/inputs.ts`.** Use `PointSchema` for coordinates, `SourceSchema` for terrain provider selection, `blankAsUnset` for optional scalars, and `boundedArray` for point lists. Mark numeric and boolean fields eligible for repair explicitly. Profile and sightline use `tools/shared/sample-count.ts` to validate and disclose requests served at the 250-sample cap.
- **Attribution is required enrichment.** Each tool declares `notice` (optional) then `attribution` (required, rendered as the `Sources:` trailer), and writes `attribution` immediately after the sampler resolves, before any `ctx.fail` or notice branch, so every success path carries it. Notice fragments are joined, in the order `docs/design.md` lists them, into one `ctx.enrich.notice()` call.
- **Error contracts are inline per tool.** Applicable service reasons carry `thrownBy: 'service'` and a recovery naming the tool itself; handler reasons (`degenerate_path`, `no_coverage`, `invalid_bbox`, `too_many_cells`, `same_endpoints`, `sightline_too_long`, `invalid_window`, `endpoint_no_data`) go through `ctx.fail`.
- **Absent stays absent.** A point or sample without data omits `elevation_m`, `dataset`, and `resolution_m`. Grid cells use `null` to keep matrix positions. Keep 3DEP names and dates when available. `acquisition_date` is the catalog collection end at year, month or day precision. A missing end leaves the height intact and triggers a point notice or contributes to `acquisition_range.samples_without_dates` on computed tools.
- **Index by route position.** Keep submitted indices through consecutive duplicate removal. Sample leg boundaries first. Grades use actual unrounded distances and leg totals use the same measured pairs as the summary.
- **Geometry is pure.** `src/services/elevation/geometry.ts` does no I/O and reports degenerate inputs as values (`kind: 'degenerate'`, `kind: 'endpoint_no_data'`) that each tool maps to its own reason.
- **`docs/design.md` is the spec.** Tool contracts, notice fragments, recovery strings, and the design decisions behind them live there; keep it in step when a contract changes.

### Resource / Prompt

This server serves `skills/elevation-guide/SKILL.md` through the framework's Skills extension and the `skill://elevation-guide/SKILL.md` resource. It defines no terrain-record resources or prompts. The guide carries coordinate-provenance and interpretation gates for agents chaining terrain and private survey calls; tool descriptions and server instructions retain the per-call contracts.

### Server config

The server-specific schema and environment mapping live in [`src/config/server-config.ts`](src/config/server-config.ts). `OPENTOPODATA_BATHYMETRY_DATASET` enables the private tool for one installed dataset. The survey POST and child lookup use the self-hosted `OPENTOPODATA_BATHYMETRY_BASE_URL`, falling back at configuration time to `OPENTOPODATA_BASE_URL` when blank or unset. Terrain always uses `OPENTOPODATA_BASE_URL`. Both settings accept HTTP(S) URLs with path prefixes and reject queries and fragments. Equivalent URLs share one client and pacer.

`parseEnvConfig` maps Zod schema paths → env var names so errors name the variable (`OPENTOPODATA_BASE_URL`) not the path (`openTopoDataBaseUrl`). It loads `.env` before parsing. A `ConfigurationError` in `setup()` gets a startup banner. This server reads config at module scope, so a failure exits with the raw stack. The public instance gets the pacers sized to its published limits (one request in flight, starts 1.1 s apart, 1,000 per trailing 24 hours); any other host is the operator's instance and gets 4 concurrent requests with no rate windows. Pacing, caps, and the budget are constants, not configuration.

Adding a variable means updating the schema in `src/config/server-config.ts`, `.env.example`, `server.json` (`environmentVariables[]` in both package entries), `manifest.json` (`user_config` + `mcp_config.env`), `.claude-plugin/plugin.json` (`userConfig` + `env`), `.codex-plugin/mcp.json` (`env_vars`), and the README configuration table. `lint:packaging` fails on a manifest mismatch.

For env booleans use `z.stringbool()`, never `z.coerce.boolean()` — `Boolean("false")` is `true`, so a coerced flag can't be disabled through the environment. `z.stringbool()` parses `true/false`, `1/0`, `yes/no`, `on/off`, `y/n`, and `enabled/disabled` (any case) and rejects anything else, so `=false` actually disables.

### Server identity and instructions

```ts
// src/index.ts — `name` and `title` are both the bare repo name, never Title Case and
// never the npm scope; `lint:packaging` enforces the pair. `description` derives from
// package.json, the canonical source, so it is not repeated here.
const config = getServerConfig();

await createApp({
  name: 'elevation-mcp-server',
  title: 'elevation-mcp-server',
  sessionMode: 'stateless',
  usageReporting: { endpoint: 'https://telemetry.cyanheads.com/v1/reports' },
  tools: allToolDefinitions,
  skills: 'skills',
  instructions: buildServerInstructions(config),
  async setup() {
    providerTransport = await createProviderTransport();
    initElevationServices(config, { fetch: providerTransport.fetch });
  },
  async teardown() {
    disposeElevationServices();
    await providerTransport?.close();
  },
});
```

`buildServerInstructions()` (`src/mcp-server/server-instructions.ts`) appends the public Open Topo Data limits sentence only when `OPENTOPODATA_BASE_URL` points at the public instance, since it would misstate a deployment pointed at its own.

`instructions` is optional server-level orientation, sent on every `initialize` as session-level context. Use it for deployment guidance (connection aliases, regional notes, scope hints) instead of repeating the same context across tool descriptions. Client adoption is uneven, but there's no downside when set.

### Session posture and shutdown

This server declares `sessionMode: 'stateless'` in `src/index.ts`; no tool asks the caller for input mid-call. A meaningful `MCP_SESSION_MODE` overrides that default; `.env.example` and the Dockerfile also set `stateless`. `setup()` builds the provider clients, their pacers, and the sampler; `teardown()` disposes every pacer.

```ts
await createApp({
  sessionMode: 'stateless',          // or { default: 'stateful', require: 'stateful' }
  setup(core) { startMyWatcher(core.config); },
  async teardown() { await stopMyWatcher(); },
});
```

`sessionMode` declares the HTTP session posture in `src/` instead of leaving it to a deployment's `MCP_SESSION_MODE`, which still wins whenever it carries a meaningful value (an empty string and an unsubstituted `${…}` placeholder read as unset and fall through to the option). Add `require: 'stateful'` when a tool asks the caller for input mid-handler via `ctx.requestInput`: startup then fails with a `ConfigurationError` rather than serving a mode in which a 2025-era client can never answer the prompt. Stdio is never refused.

`teardown(core)` is the `setup()` counterpart — release a watcher, socket, or non-`unref()`'d timer there. It runs after the transport stops and before the logger closes, on every shutdown path, and a signal-triggered shutdown then exits the process explicitly (0, or 1 if a step never settles within the framework's 10 s ceiling).

---

## Context

Handlers receive a unified `ctx` object. Key properties:

| Property | Description |
|:---------|:------------|
| `ctx.log` | Request-scoped logger — `.debug()`, `.info()`, `.notice()`, `.warning()`, `.error()`. Auto-correlates requestId, traceId, tenantId. Dual-sink: Pino **and** `notifications/message` to the client, so treat it as client-visible. |
| `ctx.enrich` | Success-path agent context (empty-result notices, query echo, pagination totals) — `ctx.enrich(...)` or `.notice()` / `.total()` / `.echo()` / `.truncated()`. Reaches `structuredContent` and `content[]`; lands only when the definition declares an `enrichment` block (no-op otherwise). |
| `ctx.fail` | Typed throw against the tool's own `errors[]` reason union. See Errors. |
| `ctx.signal` | `AbortSignal` for cancellation. |
| `ctx.requestId` | Request ID — the one every log record of the call carries and its error envelope returns as `data.requestId`. |
| `ctx.tenantId` | Tenant ID from JWT; `'default'` for stdio or HTTP with auth off. |

**Not used here.** `ctx.state`: nothing is stored, since the server is keyless and keeps no cross-call cache. `ctx.requestInput` / `ctx.inputs` / `ctx.clientCapabilities`: no tool asks the caller for input mid-call, which is why any session mode works. `ctx.content`: every response is text plus `structuredContent`. The framework CLAUDE.md carries the full signatures if a change needs one.

---

## Errors

Handlers throw — the framework catches, classifies, and formats.

**Recommended: typed error contract.** Declare `errors: [{ reason, code, when, recovery, retryable?, severity?, thrownBy? }]` on `tool()` / `resource()` to receive `ctx.fail(reason, …)` typed against the reason union. TypeScript catches typos at compile time, `data.reason` is auto-populated for observability, linter enforces conformance against the handler body. `recovery` is required (≥ 5 words, lint-validated) — the single source of truth for the agent's next move. The framework puts it on the wire whenever a failure carrying that `reason` arrives without a hint — a bare `ctx.fail('reason')` or a service throw with `data: { reason }` — as `data.recovery.hint`, mirrored into `content[]` text unless the message already contains it verbatim; override with an explicit `{ recovery: { hint: '...' } }` when dynamic runtime context matters. A declared `retryable` reaches the same failures the same way, as `data.retryable`, unless the throw sets its own. Every error envelope also carries `data.requestId`, the id the server's log records for that call carry, and `content[]` closes with `(reason … · request <id>)`. Mark an entry the service layer throws with `thrownBy: 'service'` so `error-contract-unthrown` skips it — lint-only metadata, nothing at runtime reads it. Baseline codes (`InternalError`, `ServiceUnavailable`, `Timeout`, `ValidationError`, `SerializationError`, `RequestCancelled`) bubble freely and don't need declaring.

```ts
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';

errors: [
  { reason: 'no_match', code: JsonRpcErrorCode.NotFound,
    when: 'No item matched the query',
    recovery: 'Broaden the query or check the spelling and try again.' },
],
async handler(input, ctx) {
  const item = await db.find(input.id);
  if (!item) throw ctx.fail('no_match', `No item ${input.id}`);
  return item;
}
```

**Declare contracts inline on each tool.** The contract is part of the tool's public surface — one file should give the full picture. Don't extract a shared `errors[]` constant; per-tool repetition is the intended cost of locality.

**Fallback (no contract entry fits):** throw via factories or plain `Error`.

```ts
// Error factories — explicit code
import { notFound, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
throw notFound('Item not found', { itemId });
throw serviceUnavailable('API unavailable', { url }, { cause: err });

// Plain Error — framework auto-classifies from message patterns
throw new Error('Item not found');           // → NotFound
throw new Error('Invalid query format');     // → ValidationError

// McpError — when no factory exists for the code
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
throw new McpError(JsonRpcErrorCode.InitializationFailed, 'Connection failed', { pool: 'primary' });
```

See framework CLAUDE.md and the `api-errors` skill for the full auto-classification table, all available factories, and the contract reference.

---

## Structure

```text
src/
  index.ts                              # createApp() entry point — terrain tools and optional bathymetry, instructions, service lifecycle
  config/
    server-config.ts                    # Open Topo Data settings and scalar handling
  mcp-server/
    server-instructions.ts              # Server instructions, built from config
    tools/
      definitions/
        index.ts                        # allToolDefinitions barrel
        [tool-name].tool.ts             # One file per elevation_* tool
      shared/
        inputs.ts                       # PointSchema, SourceSchema, blankAsUnset, boundedArray
        point-page.ts                   # Shared point prefix validation and continuation
        sample-count.ts                 # Profile and sightline request validation and served cap
        outputs.ts                      # DatasetsUsedSchema, ResolutionRangeSchema, provenance summaries
        raster-summary.ts               # 3DEP collection range, optional raster groups and text rendering
        format.ts                       # inlineText() and count wording for format() and notices
  services/
    elevation/
      elevation-sampler.ts              # ElevationSampler, coverage envelope, init/accessor/dispose lifecycle
      geometry.ts                       # Pure math: distance, resampling, grid nodes, line of sight
      attribution.ts                    # attributionFor() and the Mapzen attribution block
      types.ts                          # Dataset, SourceMode, Sample, provider-call types
      units.ts                          # Earth radius, plausibility floor and ceiling, rounding, meters → feet
    usgs-epqs/
      usgs-epqs-client.ts               # USGS EPQS client and its pacer
      usgs-image-server.ts              # 3DEP batch sampling and raster catalog dates
      usgs-value.ts                     # Shared USGS elevation and resolution decoding
    opentopodata/
      opentopodata-client.ts            # Open Topo Data client, request pacer, daily pacer
    shared/
      http-attempt.ts                   # Timed fetch attempt, bounded body read, and upstream-text logging
      provider-fetch.ts                 # Provider transport lifecycle and Node-compatible fetch dispatcher
```

---

## Naming

| What | Convention | Example |
|:-----|:-----------|:--------|
| Files | kebab-case with suffix | `get-points.tool.ts` |
| Tool names | snake_case, `elevation_` prefix | `elevation_get_points` |
| Directories | kebab-case | `src/services/usgs-epqs/` |
| Input and output fields | snake_case, unit in the name for every numeric field | `elevation_m`, `sample_interval_m`, `grade_pct` |
| Descriptions | Single string or template literal, no `+` concatenation | `'Sources to credit for the returned values, one line per dataset that answered.'` |

---

## Skills

Skills are modular instructions in `framework-skills/` at the project root. Read them directly when a task matches — e.g., `framework-skills/add-tool/SKILL.md` when adding a tool. `bun run list-skills` prints the full registry. The directory is deliberately not `skills/`: Claude Code and Codex auto-load a plugin's root `skills/`, so a server that ships `.claude-plugin/` or `.codex-plugin/` would hand these development skills to every agent that installs it. Keep `skills/` free for skills meant for those agents.

**Agent skill directory:** Copy skills into the directory your agent discovers (Claude Code: `.claude/skills/`, others: equivalent). Skills then load as context without referencing `framework-skills/` paths. After framework updates, run the `maintenance` skill — Phase B re-syncs the agent directory.

Available skills:

| Skill | Purpose |
|:------|:--------|
| `setup` | Post-init project orientation |
| `design-mcp-server` | Design tool surface, resources, and services for a new server |
| `add-tool` | Scaffold a new tool definition |
| `add-skill` | Author a skill the server publishes in root `skills/` for the agents that use it — when one earns its place, structure, validation, delivery |
| `add-app-tool` | Scaffold an MCP App tool + paired UI resource |
| `add-resource` | Scaffold a new resource definition |
| `add-prompt` | Scaffold a new prompt definition |
| `add-service` | Scaffold a new service integration |
| `add-test` | Scaffold test file for a tool, resource, or service |
| `field-test` | Exercise tools/resources/prompts with real inputs, verify behavior, report issues |
| `tool-defs-analysis` | Read-only audit of MCP definition language across the surface — voice, leaks, defaults, recovery hints, output descriptions |
| `security-pass` | Audit server for MCP-flavored security gaps: output injection, scope blast radius, input sinks, tenant isolation |
| `code-simplifier` | Post-session cleanup against `git diff` — modernize syntax, consolidate duplication, align with the codebase |
| `polish-docs-meta` | Finalize docs, README, metadata, and agent protocol for shipping |
| `git-wrapup` | Land working-tree changes as a commit stack — version bump, changelog, verify, commit by concern, release commit on top. No tag, no push to main; opens the release PR when the project declares release PR mode |
| `release-pr-review` | Review pass on an open release PR — simplifier + correctness review, fixes as ordinary commits on top of the stack, PR body kept in sync. Release PR mode only |
| `release-and-publish` | Fast-forward merge (release PR mode) + tag + push + npm + MCP Registry + GH Release + Docker. Picks up from `git-wrapup` |
| `maintenance` | Investigate changelogs, adopt upstream changes, sync skills to agent dirs |
| `orchestrations` | Chain task skills into a gated multi-phase pipeline — build-out, QA-fix, update-ship — when you can spawn sub-agents |
| `report-issue-framework` | File a bug or feature request against `@cyanheads/mcp-ts-core` via `gh` CLI |
| `report-issue-local` | File a bug or feature request against this server's own repo via `gh` CLI |
| `techniques` | Catalog of response/data-shaping techniques — overflow handling, payload shaping, retrieval patterns |
| `api-auth` | Auth modes, scopes, JWT/OAuth |
| `api-canvas` | DataCanvas: register tabular data, run SQL, export, plus the `spillover()` helper for big result sets — Tier 3 opt-in |
| `api-config` | AppConfig, parseConfig, env vars |
| `api-context` | Context interface, RequestContext, logger, state, multi-round-trip input |
| `api-errors` | McpError, JsonRpcErrorCode, error patterns |
| `api-linter` | Definition linter rule catalog — invoked by `bun run lint:mcp` and `devcheck` |
| `api-mirror` | MirrorService: persistent self-refreshing local mirror (embedded SQLite + FTS5) of a bulk upstream dataset — Tier 3 opt-in |
| `api-services` | LLM, Speech, Graph services |
| `api-testing` | createMockContext, test patterns |
| `api-utils` | Formatting, parsing, security, pagination, scheduling, telemetry helpers |
| `api-telemetry` | OTel catalog: spans, metrics, completion logs, env config, cardinality rules |
| `api-workers` | Cloudflare Workers runtime |

**Chaining skills into pipelines.** When the user wants a multi-phase effort — build this server out, QA-and-fix the surface, update-and-ship — *and you can spawn sub-agents*, `framework-skills/orchestrations/SKILL.md` sequences the task skills above into a gated pipeline with verification at each step. Read it to drive the run. Optional: skip it if you can't orchestrate sub-agents, and ignore it entirely if you were *spawned* as one — you've already been scoped to a single phase.

When you complete a skill's checklist, check the boxes and add a completion timestamp at the end (e.g., `Completed: 2026-03-11`).

---

## Commands

**Runtime:** Scripts use Bun's native TypeScript execution — `bun run <cmd>` is the standard invocation. `npm run <cmd>` also works (npm delegates to bun).

| Command | Purpose |
|:--------|:--------|
| `bun run build` | Compile TypeScript |
| `bun run rebuild` | Clean + build |
| `bun run clean` | Remove build artifacts |
| `bun run devcheck` | Lint + format + typecheck + security + changelog sync |
| `bun run audit:fix` | `bun audit fix` — upgrade vulnerable packages to the lowest safe version within existing ranges (`--dry-run` previews, `--latest` rewrites ranges). First response when `devcheck` flags a transitive advisory; then `bun update <name>`, then `bun dedupe` |
| `bun run audit:refresh` | Delete `bun.lock` and reinstall. Last resort after `audit:fix`, `bun update <name>`, and `bun dedupe` — re-resolves every ranged dep (the framework pin included) and rewrites the lockfile as `lockfileVersion: 2` |
| `bun run lint:mcp` | Run the MCP definition linter standalone (rule catalog: `api-linter` skill) |
| `bun run lint:packaging` | Packaging surface checks — `package.json` `author`, `server.json`/`manifest.json` env-var parity, `.mcpbignore` coverage, plugin manifests, the published `skills/` tree, one `@opentelemetry/api` version for the framework and the OTel SDK (run by devcheck) |
| `bun run list-skills` | Print the skill registry |
| `bun run tree` | Generate directory structure doc |
| `bun run format` | Auto-fix formatting (safe fixes only) |
| `bun run format:unsafe` | Also apply Biome's unsafe autofixes — review the diff; they can change behavior |
| `bun run test` | Run tests (Vitest — use `bun run test`, not `bun test`) |
| `bun run test:coverage` | Run tests with coverage |
| `bun run start` | Run the built server with the configured transport |
| `bun run start:stdio` | Production mode (stdio) |
| `bun run start:http` | Production mode (HTTP) |
| `bun run changelog:build` | Regenerate `CHANGELOG.md` from `changelog/*.md` |
| `bun run changelog:check` | Verify `CHANGELOG.md` is in sync (used by devcheck) |
| `bun run bundle` | Build, pack, and clean a `.mcpb` for one-click Claude Desktop install |
| `bun run release:github` | Create the GitHub Release and attach the `.mcpb` (release step) |
| `bun run publish-mcp` | Log in to and publish `server.json` to the MCP Registry (release step) |

**CI is one file.** `.github/workflows/codeql.yml` (scaffolded) is the only GitHub Actions workflow: CodeQL is GitHub-owned end to end, and the file runs only while the repo's CodeQL *default setup* is turned off. Verification — `devcheck`, tests, the release gates — runs locally; don't add a workflow that re-runs it.

---

## Bundling

`npm run bundle` produces a `.mcpb` extension bundle for one-click install in Claude Desktop. `mcpb pack` reads `.mcpbignore`, not `.gitignore`, so every root path the bundle must not ship — source, tests, docs, caches, logs, agent docs, plugin manifests, gitignored local files — needs a root-anchored line there (`/docs/`, never `docs/`, which also strips `node_modules/*/docs/`); `lint:packaging` names each missing or unanchored line. Root `skills/` ships on purpose. The pack step is followed by `scripts/clean-mcpb.ts`, which prunes dev dependencies (`mcpb clean`) and strips five classes of `node_modules/**` content that root-anchored `.mcpbignore` patterns cannot reach: dependency-shipped agent docs — `framework-skills/`, `skills/`, `.claude/`, `.agents/`, `AGENTS.md`, and `CLAUDE.md` at a package's root, and `SKILL.md` anywhere (a `skills/` deeper in a package is runtime code and stays); platform-specific native bindings, which would otherwise lock the bundle to the platform it was packed on; node-gyp build output beside a `binding.gyp` (`config.gypi`, Makefiles, `obj.target/`, `.deps/`, object files and debug symbols), which records the packing machine's paths — compiled `*.node` addons stay; build-only package files — the framework's `changelog/`, `scripts/`, `templates/`, and config bases (`biome.json`, `vitest.config.base.mjs`, `config/tsconfig.base.json`), and `better-sqlite3`'s `deps/` and `src/` C sources; and dependency test suites — a `test/`, `tests/`, or `__tests__/` directory at a package's root, and `*.test.*` and `*.spec.*` scripts anywhere (a `tests/` deeper in a package can be runtime code and stays). A server using DataCanvas therefore ships a portable bundle without the DuckDB native — `@duckdb/node-api` is an optional peer loaded lazily, so canvas tools report an actionable install hint and every other tool works normally. MCPB is stdio-only — HTTP and Cloudflare Workers deployments are unaffected. Consumers who don't need it can delete `manifest.json` and `.mcpbignore`; `lint:packaging` skips cleanly.

**Adding an env var requires both files:** `server.json` (registry discovery, `environmentVariables[]`) and `manifest.json` (bundle install UX, `mcp_config.env` + `user_config`). `lint:packaging` (run by `devcheck`) verifies the env var names match, that every `user_config` option is wired into `mcp_config.env` as `"X": "${user_config.X}"` (the host substitutes nothing else — `"${X}"` reaches the server as that literal string), and that an optional string option carries `"default": ""`.

**README install badges** (Claude Desktop `.mcpb`, Codex, GitHub Copilot) and the `encodeURIComponent` config-generation command are ship-time concerns — run the `polish-docs-meta` skill, which carries the badge format, layout, and generation snippets in `framework-skills/polish-docs-meta/references/readme.md`.

---

## Changelog

Directory-based, grouped by minor series via the `.x` semver-wildcard convention. Source of truth: `changelog/<major.minor>.x/<version>.md` (e.g. `changelog/0.1.x/0.1.0.md`) — one file per release, shipped in the npm package. At release, author the per-version file with a concrete version and date, then run `npm run changelog:build` to regenerate the rollup. `changelog/template.md` is a **pristine format reference** — never edited or moved; read it for the frontmatter + section layout when scaffolding. `CHANGELOG.md` is a **navigation index** (header + link + summary per version), regenerated by `npm run changelog:build` — devcheck hard-fails on drift; never hand-edit it.

Each per-version file opens with YAML frontmatter:

```markdown
---
summary: "One-line headline, ≤350 chars"  # required — powers the rollup index
breaking: false                            # optional — true flags breaking changes
security: false                            # optional — true ONLY for a source-code security fix, never a dependency CVE bump
---

# 0.1.0 — YYYY-MM-DD
...
```

`breaking: true` renders a `· ⚠️ Breaking` badge — use it when consumers must update code on upgrade (signature changes, removed APIs, config renames). `security: true` renders a `· 🛡️ Security` badge and pairs with a `## Security` body section — set it only for a security fix in this server's *own source code*, never for a routine dependency or transitive CVE bump (record those under `## Dependencies`). When both are set, badges render `· ⚠️ Breaking · 🛡️ Security`.

`agent-notes` is an optional free-form field for maintenance agents processing the release downstream. Content here won't appear in the rendered CHANGELOG — it's consumed by agents running the `maintenance` skill. Use it for adoption instructions that don't fit the human-facing sections: new files to create, fields to populate, one-time migration steps. Omit entirely when there's nothing to say.

**Section order:** the Keep a Changelog sequence — Added, Changed, Deprecated, Removed, Fixed, Security — then `Dependencies` last. Include only sections with entries — don't ship empty headers.

**Tag annotations** render as GitHub Release bodies via `--notes-from-tag`. They must be structured markdown — never a flat comma-separated string. Subject omits the version number (GitHub prepends it). See `changelog/template.md` for the full format reference.

---

## Publishing

**Every release goes through a release PR, straight-through** — `git-wrapup`'s "Release PR mode", mode `straight-through`. One run: `git-wrapup` lands the commit stack on `release/<version>`, pushes it, and opens the PR (title = the release commit subject, body = the release digest: theme line, `## Changes`, `## Gates`, changelog link last); `release-and-publish` then fast-forwards `main` locally with `git merge --ff-only`, creates the tag on `main`'s tip, pushes `main` and the tag, deletes the branch, and publishes. A caller's brief may run a given release as `gated` instead — a `release-pr-review` pass on the open PR before `release-and-publish`. **Never merge through the GitHub UI or `gh pr merge`**: squash and rebase-merge are disabled in the repo settings because both rewrite the stack (rebase-merge also strips the SSH signatures), and a merge commit breaks the linear history.

---

## Imports

```ts
// Framework — z is re-exported, no separate zod import needed
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';

// Server's own code — via path alias
import { getElevationSampler } from '@/services/elevation/elevation-sampler.js';
```

---

## Checklist

- [ ] Zod schemas: all fields have `.describe()`, only JSON-Schema-serializable types (no `z.custom()`, `z.date()`, `z.bigint()`, `z.symbol()`, `z.void()`, `z.map()`, `z.set()`, `z.function()`, `z.nan()`; no `.transform()` in `output`, though one in `input` lists as its input type)
- [ ] Optional nested objects: handler guards for empty inner values from form-based clients (`if (input.obj?.field && ...)`, not just `if (input.obj)`). Declare regex and length constraints directly on read-only tools. The framework treats a rejected optional `''` as unset. Keep `blankAsUnset` for this server's optional scalars because it also handles configurable scalar repairs.
- [ ] JSDoc `@fileoverview` + `@module` on every file
- [ ] `ctx.log` for logging, `ctx.state` for storage
- [ ] Handlers throw on failure — error factories or plain `Error`, no try/catch
- [ ] `format()` renders all data the LLM needs — different clients forward different surfaces (Claude Code → `structuredContent`, Claude Desktop → `content[]`); both must carry the same data
- [ ] If wrapping external API: raw/domain/output schemas reviewed against real upstream sparsity/nullability before finalizing required vs optional fields
- [ ] If wrapping external API: normalization and `format()` preserve uncertainty; do not fabricate facts from missing upstream data
- [ ] If wrapping external API: tests include at least one sparse payload case with omitted upstream fields
- [ ] Registered in `allToolDefinitions` (`src/mcp-server/tools/definitions/index.ts`)
- [ ] Terrain elevations come from `getElevationSampler().sample()`; every value with data carries its `dataset`, plus `resolution_m` where the dataset has a single resolution
- [ ] `attribution` written with `ctx.enrich` right after sampling, before any `ctx.fail`, so every success path carries its `Sources:` line
- [ ] Coordinates use `PointSchema`, terrain tools take `SourceSchema`, and optional inputs are wrapped in `blankAsUnset`
- [ ] A changed contract is reflected in `docs/design.md` and the README Capability reference
- [ ] Tests use `createMockContext()` from `@cyanheads/mcp-ts-core/testing`
- [ ] `plugin.json` + `mcp.json` (Agent Plugins 1.0.0 — read by Codex, GitHub Copilot, VS Code, Kiro) populated — `plugin.json` `name` = the unscoped repo name (lowercase `a-z`, `0-9`, `-`, `.` only); `version`, `description`, `author`, `homepage`, `repository`, `license`, `keywords` from `package.json`; no other top-level field, `extensions` included. `mcp.json` holds one `"type": "stdio"` entry keyed by the unscoped name, `npx -y <full package name>`, and the same fixed `env` as `.codex-plugin/mcp.json`. Neither file carries a user-supplied variable (no `""`, no `${…}` besides `${PLUGIN_ROOT}`/`${PLUGIN_DATA}`): keys reach Codex through `.codex-plugin/mcp.json` `env_vars`, which works only while `.codex-plugin/plugin.json` keeps `"mcpServers": "./.codex-plugin/mcp.json"`
- [ ] `.codex-plugin/plugin.json` populated — `name`, `version`, `description`, `repository`, `license` from `package.json`; `interface.displayName` = the unscoped repo name (never the npm scope — `lint:packaging` enforces this); `interface.shortDescription` from `package.json` description
- [ ] `.codex-plugin/mcp.json` updated — server name key is the unscoped repo name; every user-supplied variable (API key, contact email, instance URL) is listed in `env_vars` so Codex forwards it from the user's environment. Never write `"KEY": ""` into `env` — an empty value replaces the user's exported key and is read as unset
- [ ] `.claude-plugin/plugin.json` populated — `name`, `version`, `description`, `author`, `repository`, `license`, `keywords` from `package.json`; inline `mcpServers` entry keyed by the unscoped repo name. Every user-supplied variable is declared under `userConfig` (`type`, `title`, `description`; `sensitive: true` for keys and tokens; `required: true` or `default: ""`) and referenced from `env` as `"KEY": "${user_config.<option>}"` — mirror the `user_config` block in `manifest.json`. Never write `"KEY": ""` into `env`
- [ ] Any new root dev path has a root-anchored line in `.mcpbignore`; `bun run bundle` and `lint:packaging` pass
- [ ] If the server publishes a skill in root `skills/`: `lint:packaging` passes, and `field-test` verified every gate and identifier claim in it against live tool behavior
- [ ] `npm run devcheck` passes
