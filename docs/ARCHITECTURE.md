# Architecture

`lv24-opencode-consilium` is a multi-model AI council for OpenCode. Four expert roles
(`arch`, `ux`, `ba`, `sec`) answer on different models in parallel; a chair model synthesizes
one plan. The same engine is exposed as a CLI, an MCP server, an OpenCode V2 plugin, a GitHub
Action and a library. Version 1.14.0, Apache-2.0, Node.js >= 18, zero runtime dependencies.

## 1. Purpose and scope

**What it does**

- Resolves experts, agents and models from one config, then runs them with bounded concurrency.
- Uses the OpenCode CLI for general expert and chair calls. OpenCode owns the credentials, providers, tools and sessions for those calls.
- Synthesizes a chair answer that resolves disagreements instead of averaging them.
- Optionally adds consensus analysis, a second debate round, structured findings, a policy
  gate, SARIF, reports, artifacts, replay and diff.
- Bootstraps free or local models into `opencode.json` and `consilium.config.json`.

- Provides opt-in text inference through direct provider adapters and can supervise operator-approved local model processes. See [runtime adapters](runtime-adapters.md).

## 2. System context

| Actor / system | Interaction |
|---|---|
| User, agent or CI | CLI flags, MCP tool call, plugin tool or library call |
| OpenCode CLI | Child process per expert and chair; prompt on stdin, NDJSON on stdout |
| Model providers | OpenCode-managed providers or direct text adapters under explicit routing and budget policy |
| Managed runtime | Supervisor-owned model process, optional resident session and authenticated loopback service |
| Filesystem | Config, artifacts, reliability memory, worktrees, managed leases, journals and budget ledgers |
| GitHub | Optional composite Action: PR comment and SARIF upload |

Project config is untrusted by default. OpenCode receives task and diff text through stdin.
Read-only runs use a temporary OpenCode permission layer. Managed local operations require an
operator-owned manifest, perform device admission and may bind a bounded loopback listener.
Direct provider credentials come from the applicable operator environment and are scoped by the
adapter. Model replies and tool inputs cross a separate validation boundary.

Section 8 lists package and image distribution channels. An operator can run the managed service
in the foreground with a dedicated model, lease and explicit lifetime bounds.

## 3. Runtime components

The code is a strict five-layer TypeScript ESM package (`module`/`moduleResolution: NodeNext`,
relative imports end in `.js`). Full slice/barrel rules live in
[`docs/architecture-deep-dive.md`](architecture-deep-dive.md); this page describes behavior.

| Layer | Location | Responsibility |
|---|---|---|
| `shared` | `src/shared/` | Dependency-free primitives: records, errors, paths, atomic fs, redaction |
| `domain` | `src/domain/` | Types, presets, prompts, consensus, findings, ranking, artifacts, SARIF, eval matcher |
| `application` | `src/application/` | Use cases: `Consilium`, run pipeline, debate, findings, eval, history, audit, diagnostics |
| `infrastructure` | `src/infrastructure/` | OpenCode spawn/retry/stream, config load, artifact store, model catalog, git, watch, context |
| `interfaces` | `src/interfaces/` | CLI, MCP stdio server, OpenCode V2 plugin; parse input, call application, format output |

![Layer graph](architecture/02-layer-graph.png)

Allowed direction: `interfaces → application → domain`, `interfaces/infrastructure → domain`,
and every layer → `shared`. `domain` is I/O-free: no `fs`, `net` or `fetch`. `application` may
use `infrastructure` adapters; `infrastructure` never imports `application` or `interfaces`.
The files directly under `src/` are compatibility shims for historical `dist/` subpaths; new
public entries are added there, not by moving implementations back.

## 4. Run pipeline

![Run pipeline](architecture/01-run-pipeline.png)

1. **Entry.** `interfaces/cli` parses flags into `CLIOptions`, loads and merges config (file,
   preset, CLI overrides) and runs preflight. MCP, plugin and library construct the same
   `Consilium` application service, so every surface shares behavior.
2. **Prepare.** `Consilium.run` clones the config, applies the preset and explicit options,
   rejects an empty task or a concurrent run, and enforces `localOnly` before spawning anything:
   every agent and the chair must name a local provider (`ollama`, `lmstudio`, `llamacpp`,
   `vllm`), otherwise the run fails instead of falling back to cloud.
3. **Safety.** With `--read-only`, a temporary `.opencode/opencode.json` layer with deny
   permissions is written, `.consilium/read-only.lock` is held, and the original bytes are
   restored on success, error, cancel or exit. With `--isolate`, each agent gets a managed git
   worktree under `.consilium/worktrees`; tracked changes are included, untracked files are not.
4. **Select.** Experts come from the explicit list, a preset or `--smart-experts` (2–3 roles
   chosen by a heuristic); the chair is resolved separately. A chair agent change resets a model
   that belonged to the previous agent.
5. **Experts.** `callExpertsParallel` runs a worker pool capped by `retry.maxConcurrency`
   (default 3, valid 1–8). Each call spawns
   `opencode run --standalone --format json --agent=<name> --model=<provider/model>` and writes
   the prompt to stdin. NDJSON is decoded incrementally: `text`, `step_finish` usage/cost and
   `error` with `type`/`status`/`retryAfterMs`.
6. **Retry and fallback.** Typed failures (`RATE_LIMITED`, `MODEL_UNAVAILABLE`,
   `EMPTY_RESPONSE`) use the configured retry policy and, when present, the next model in
   `fallbackModels` (chain capped at 10). A missing persona agent is retried once on the default
   agent with the same model, so a run still works without generated agents.
7. **Optional debate.** `--rounds 2` adds one anonymized peer-review round: each expert critiques
   the others and states a final position; the chair sees final positions and who changed. A
   low expert count, a deadline hit or a cost limit skips the round.
8. **Analysis.** `--consensus` computes lexical agreement (Jaccard over significant RU/EN terms)
   and puts a summary into the chair prompt. `--findings` asks for a fenced JSON block with
   `findings[]` and `rejected[]`; blocks are parsed, deduplicated by fingerprint and merged.
9. **Chair.** The chair receives the task, expert texts (per-profile length limits), optional
   consensus and debate notes. With `--deadline`, stragglers are cancelled and the chair
   synthesizes finished experts with a missing-roles note; zero completed experts fails with
   `DEADLINE`. With `--max-cost`, crossing the cap before the chair skips synthesis and returns a
   partial result with `COST_LIMIT`.
   After an OpenCode subprocess timeout on Windows, the runner requests termination immediately
   and allows up to three additional seconds for the child to close before reporting `TIMEOUT`.
10. **Output.** The result is printed (text/markdown/JSON), optionally saved, then reports are
    rendered and artifacts written. Exit codes are `0` success, `1` run failed, `2` usage error,
    `3` policy or eval gate failure.

## 5. Optional phases

| Phase | Trigger | Behavior |
|---|---|---|
| Consensus | `--consensus` | Deterministic lexical agreement; summary in chair prompt, full report in `metadata.consensus` |
| Debate | `--rounds 2` | One anonymized peer-review round; doubles model calls; `metadata.debate` |
| Findings | `--findings` | Structured `findings[]`/`rejected[]`; `metadata.findings` with counts and parse errors |
| Policy gate | `--fail-on <severity>` | Exit 3 on new findings; **fail-closed**: a failed expert or unparseable block is `inconclusive` and also exits 3 |
| Gate opt-out | `--gate-allow-partial` | Inconclusive gate warns instead of failing; findings still decide the exit code |
| Baseline | `--baseline` / `consilium baseline` | Accepted fingerprints in `.consilium/baseline.json` are ignored by the gate |
| SARIF | `--report sarif` / `consilium sarif` | SARIF 2.1.0 from findings, from a run or from saved artifacts |
| Reports | `--report html\|pr\|markdown\|jira\|linear` | Self-contained HTML, GitHub PR comment, Jira wiki, Linear Markdown |
| Replay / diff | `--replay <id>`, `--diff-runs <a> <b>` | Restore a saved run or compare two runs; artifact tools are read-only |
| Context pack | `--context auto` | Changed files, rules, tests, commits under a 48k-char budget, wrapped as untrusted |

## 6. Surfaces

![Surface matrix](architecture/03-surface-matrix.png)

| Surface | Entry | Transport / result |
|---|---|---|
| CLI | `bin/cli.js` → `dist/cli.js` | argv + stdin; human text or one JSON document with `-f json` |
| MCP | `consilium mcp`, `consilium-mcp` | stdio JSON-RPC 2.0; 11 tools, progress via `progressToken` |
| V2 plugin | `./server` → `dist/plugin.js` | `consilium.run` tool inside the OpenCode V2 TUI (not V1) |
| GitHub Action | `.github/actions/consilium` | Composite action; one PR comment, SARIF upload, gate exit code |
| Library | `dist/index.js` | `Consilium`, `runConsilium`, model catalog helpers |

MCP tools: `consilium_run`, `consilium_replay`, `consilium_list_agents`,
`consilium_free_models`, `consilium_doctor`, `consilium_inventory`, `consilium_init_free`, `consilium_list_runs`,
`consilium_get_run`, `consilium_sarif`, `consilium_diff_runs`. Logs go to stderr; stdout carries
only the protocol. Artifact tools never call a model and are confined to `.consilium/runs` and
the workspace.

## 7. Data ownership

- **Config:** discovery order `consilium.config.json`, `consilium.json`, `.consiliumrc`,
  `.consiliumrc.json`; `-c` trusts an explicit file. OpenCode config is read from
  `opencode.json(c)`, `.opencode/`, parent directories and `~/.config/opencode`.
- **Artifacts:** `.consilium/runs/<id>/run.json`, `report.md`, `experts/<agent>.md`.
  `run.json` is written last so an interrupted directory does not look like a complete run.
  `--artifacts-dir` moves the root; artifact paths stay inside the workspace.
- **Memory:** `.consilium/reliability.json` (success, rate limits, timeouts, latency per model),
  `.consilium/baseline.json` (accepted finding fingerprints), `.consilium/read-only.lock`.
- **Cache:** model catalog in `%TEMP%/lv24-opencode-consilium/models-cache.json` or
  `CONSILIUM_MODELS_CACHE`, TTL 12 h.
- **Git:** managed worktrees under `.consilium/worktrees`; a conservative stale cleanup handles
  crashed runs. `.consilium/.gitignore` is created so runs are not committed by accident.
- **No database and no daemon.** Retention is the user's responsibility; `history`/`stats` read
  the artifact directories.

## 8. Deployment and distribution

| Channel | Artifact | Notes |
|---|---|---|
| npm | `lv24-opencode-consilium` | Canonical package: `dist/`, `bin/`, `schema/`, `docs/`, `llms.txt` |
| PyPI | `lv24-opencode-consilium` | Thin launcher; delegates to npm via `npx`; still needs Node and OpenCode |
| GHCR | `ghcr.io/levapveeskela/lv24-opencode-consilium` | Node + OpenCode + git, `linux/amd64` and `linux/arm64` |
| GitHub Action | `.github/actions/consilium` | Runs on the caller's runner; no hosted app or paid service |

The container entrypoint is `consilium`; use `--entrypoint consilium-mcp` for the MCP server.
Version is single-sourced in `package.json`, `python/pyproject.toml`, the Python package and
`test/version-consistency.test.mjs`. OpenCode V1 and V2 are both supported; `--model` is always
passed, so V2 cannot silently fall back to the root model.

## 9. Invariants and failure modes

**Invariants**

- Layer direction is enforced by review and tests: `domain` is I/O-free; no layer imports
  `interfaces`; shared code moves down, not sideways.
- No runtime dependencies in the npm package; Node >= 18; `.js` suffixes in relative imports.
- Public subpath exports stay backward compatible; additive changes only unless a major release.
- Task text and diffs are never interpolated into a shell command; agent names and model IDs are
  validated first.
- Project config cannot set process/path keys without `-c`.
- Read-only rules are written by Consilium but enforced by OpenCode; the limitation is documented,
  not hidden.
- Results are redacted before every output path. Redaction is pattern-based, not a guarantee.

**Failure modes**

| Condition | Result |
|---|---|
| `RATE_LIMITED` | Retry inside the short window, then typed error with `retryAfterMs`; fallback model may run |
| `MODEL_UNAVAILABLE` / `EMPTY_RESPONSE` | Fallback model chain, then typed error |
| `AGENT_NOT_FOUND` | One retry on the default agent with the same model |
| `COST_LIMIT` | Chair skipped; partial expert result and `metadata.cost` |
| `DEADLINE` | Zero experts completed; stragglers cancelled; otherwise partial synthesis |
| Empty diff | Exit 0 without model calls (`{"success": true, "skipped": "empty-diff"}`) |
| Truncated diff | Recorded in `metadata.diff`; gate is inconclusive |
| Inconclusive gate | Exit 3 unless `--gate-allow-partial`; reasons on stderr |
| Read-only overlay conflict | Invalid JSON, existing `.opencode/opencode.jsonc` or a symlinked layer fails closed |
| Windows `.cmd` shim | Runs through `cmd.exe` only after every argument passes a strict allowlist |

Known limits: free models rotate and may disappear; providers that report no cost cannot be
capped; read-only does not restrict `mcp`, `plugins` or `provider` in the project config; a
pattern-based redactor can miss a secret; MCP/plugin availability differs between OpenCode V1
and V2.

## 10. Extension points

| Change | Path |
|---|---|
| New CLI command | `CLIOptions` (`domain/types.ts`) → `COMMANDS`/`parseArgs` (`interfaces/cli/args.ts`) → `commands/<name>.ts` → switch in `main.ts` → `help.ts` → `test/cli.test.mjs` |
| New MCP tool | `MCP_TOOLS` (`interfaces/mcp/tools.ts`) → handler in `handlers/<name>.ts` → `dispatch.ts` → `handlers/index.ts` → `test/mcp.test.mjs` |
| New config key | `ConsiliumConfig` → `DEFAULT_CONFIG` → `load.ts` clone/merge/validate → CLI parse/override/help → `schema/config.schema.json` + example → read in `application/` |
| New report format | `domain/artifacts/report.ts` or a sibling → CLI `--report`/`--report-file` inference → GitHub Action/report tests |
| New model source | `infrastructure/models/sources.ts` → ranking in `domain/models/ranking.ts` → `models` command and `init --free` |
| New artifact tool | `application/history.ts`/artifact store → MCP tool + handler → confinement tests |

Do not add a new layer or import another slice's internals. If shared logic is needed, move it
down (`domain` or `shared`), not sideways.

## 11. Related documents

| Document | Content |
|---|---|
| [README](../README.md) | Product front door, status, quick start, surfaces matrix |
| [docs/architecture-deep-dive.md](architecture-deep-dive.md) | Deep dive: layers, barrels, compatibility shims, extension recipes |
| [docs/install.md](install.md) | Install, requirements, GHCR, free/local models, troubleshooting |
| [docs/cli.md](cli.md) | CLI reference, reports, findings, gate, eval, audit, presets |
| [docs/mcp.md](mcp.md) | MCP tools, V2 plugin, slash command, GitHub Action |
| [docs/config.md](config.md) | Config keys, library API |
| [docs/security.md](security.md) | Read-only, isolation, redaction, data flow |
| [docs/session-and-plugin.md](session-and-plugin.md) | Session and plugin internals |
| [docs/releasing.md](releasing.md) | Trusted Publishing, tags, GHCR |
| [llms.txt](../llms.txt) | Machine-readable index for agents |
| [docs/architecture/README.md](architecture/README.md) | Diagram index (`.mmd`, `.svg`, `.png`) |
