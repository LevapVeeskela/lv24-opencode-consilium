![Consilium — a council of AI experts for OpenCode](https://raw.githubusercontent.com/LevapVeeskela/lv24-opencode-consilium/master/.github/assets/banner.jpg)

# lv24-opencode-consilium

[![npm](https://img.shields.io/npm/v/lv24-opencode-consilium?label=npm&color=cb3837&logo=npm)](https://www.npmjs.com/package/lv24-opencode-consilium)
[![GHCR](https://img.shields.io/badge/GHCR-ghcr.io%2Flevapveeskela%2Flv24--opencode--consilium-2496ED?logo=docker&logoColor=white)](https://github.com/LevapVeeskela/lv24-opencode-consilium/pkgs/container/lv24-opencode-consilium)
[![license](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D18-339933?logo=node.js&logoColor=white)](package.json)
[![OpenCode](https://img.shields.io/badge/OpenCode-V1%20%7C%20V2-6C5CE7)](https://opencode.ai)

**Four experts. Four models. One plan.** Consilium runs `arch`, `ux`, `ba` and `sec` in
parallel on different models, then a chair model merges their answers into one actionable plan.

**Docs:** [Architecture](docs/ARCHITECTURE.md) · [Install](docs/install.md) ·
[CLI](docs/cli.md) · [MCP](docs/mcp.md) · [Config](docs/config.md) ·
[Security](docs/security.md) · [Agent entry](AGENTS.md)

**Languages:** English · [Русский](docs/README.ru.md) · [中文](docs/README.zh.md)

## What it is / what it is not

- A multi-model council for OpenCode, usable from the terminal, any MCP harness, the V2 TUI,
  GitHub Actions and your own TypeScript code.
- A coordinator, not a provider stack: OpenCode owns auth, providers, tools and sessions.
- Zero-cost by default: it discovers free tool-capable models, ranks them, probes them and
  writes the winners into `opencode.json` and `consilium.config.json`.
- **Not** a hosted service or a daemon: state is files under `.consilium/`, no database.
- **Not** a code executor: experts run inside OpenCode, not inside Consilium.
- **Not** a replacement for OpenCode V1/V2; it is a client of their CLI and config formats.

## What you get

| Capability | What it does |
|---|---|
| Parallel council | Per-expert `agent` + `model`, bounded concurrency, isolated sessions |
| Chair synthesis | Configurable prompt, per-expert text limits, usage and cost accounting |
| Free-model bootstrap | `models.dev` + OpenRouter + curated list, cached 12 h, optional live probe |
| Run artifacts | `run.json`, `report.md`, `experts/*.md`; `--replay` and `--diff-runs` |
| Reports | Self-contained HTML, GitHub PR markdown, SARIF 2.1.0, Jira/Linear tickets |
| Automation | Watch mode, managed git pre-commit hook, commit-range audit |
| Safe review | `--read-only` denies writes/shell/MCP; `--isolate` uses per-agent worktrees |
| Small and strict | Zero runtime dependencies, TypeScript strict, Node >= 18 |

## Status

| Item | Value |
|---|---|
| Version | **1.14.0** ([tag](https://github.com/LevapVeeskela/lv24-opencode-consilium/releases/tag/v1.14.0)) |
| Ship state | Public release; README/docs split 2026-11-27 |
| Visibility | Public, Apache-2.0 |
| Repo | [LevapVeeskela/lv24-opencode-consilium](https://github.com/LevapVeeskela/lv24-opencode-consilium) |
| Channels | npm, PyPI launcher, GHCR image, GitHub Action |
| Hosted app | none — runs on your machine or CI runner |

## At a glance

| Stack | Entry point | Ports | Data | Deploy |
|---|---|---|---|---|
| TypeScript ESM, Node >= 18, zero runtime deps | `consilium` / `consilium-mcp` | none (stdio) | `.consilium/` files | npm, PyPI launcher, GHCR, Action |

## See it work

```bash
$ consilium "Review the authentication design"

  arch  → flint-40b-free            architecture, trade-offs
  ux    → inkling-2-small-free      flows, error states
  ba    → deepseek-v4.1-flash-free  scope, edge cases
  sec   → iceman-free               threats, authz, abuse

  chair → beam-free                 ← synthesizes one plan
  ✓ 4 experts, up to 3 at a time · free models · no API bill
```

The chair does not summarize — it resolves disagreements, drops weak points and returns one
plan with explicit trade-offs. Every expert runs on its own model, so blind spots do not overlap.

## Meet the council

| Role | Agent | Looks at |
|---|---|---|
| 🏛 | `arch` | Architecture and trade-offs |
| 🎨 | `ux` | Flows, API ergonomics, error states |
| 📋 | `ba` | Requirements and scope |
| 🛡 | `sec` | Threats, authz, abuse |
| ⚖️ | `consilium` | Chair: merges answers, resolves conflicts |

Want fewer voices? `-e arch,sec`, `--smart-experts` or a preset (`fast`, `deep`, `security`,
`review`, `free`).

## Quick start

```bash
# 1. Check CLI, config, agents and models
consilium doctor
consilium inventory --json   # offline CPU/RAM/GPU and local models

# 2. Pick the strongest working free models and write the config
consilium init --free

# 3. Run the council
consilium "Design a rate limiter for a public API"
```

No install? `npx -y lv24-opencode-consilium --help`. Requirements: Node.js >= 18 and an
authenticated OpenCode CLI (`npm install -g opencode-ai`), V1 or V2. Full setup, free/local
model bootstrap, GHCR and troubleshooting: [docs/install.md](docs/install.md).

## Surfaces

| Surface | Use it when | Entry |
|---|---|---|
| CLI | Terminal, scripts, CI, hooks, watch | `consilium [options] "<task>"` |
| MCP | Claude Desktop, Codex, Cursor, VS Code, custom agents | `npx -y lv24-opencode-consilium mcp` |
| V2 plugin | Inside the OpenCode V2 TUI, advice in the conversation | `consilium.run` tool |
| GitHub Action | PR review with one comment and SARIF upload | `.github/actions/consilium` |
| Library | Your own TypeScript agent or tool | `Consilium`, `runConsilium` |

CLI flags, reports, findings, gate, eval and audit: [docs/cli.md](docs/cli.md). MCP tools, V2
plugin, slash command and Action: [docs/mcp.md](docs/mcp.md). Library API:
[docs/config.md](docs/config.md).

## Architecture

- **Strict layers:** `shared ← domain ← application ← infrastructure/interfaces`; `domain` is
  I/O-free, public subpaths stay backward compatible.
- **Run:** resolve experts and models → parallel experts with bounded concurrency (default 3) →
  optional consensus/debate/findings/gate → chair synthesis → artifacts and reports.
- **Runtime adapters:** OpenCode is the default (`opencode run --standalone --format json`).
  Explicit local text runtimes support Ollama, LM Studio/OpenAI-compatible loopback,
  or `mixed-text` with per-model routing and fallback. `hybrid` combines explicit
  OpenCode and direct local routes under a read-only policy and opt-in cloud permission.
  See [runtime adapters](docs/runtime-adapters.md).
- **External agent dispatcher:** explicit trusted registry, bounded advisory review
  packets over stdio, native CLI, Agent Bus or LV24-RDC; includes bounded parallel
  dispatch and a one-shot relay worker. See [dispatcher contract](docs/runtime-adapters.md#w6-native-cli-rdc-executor-one-shot-relay-worker-and-parallel-batch).
- **Operational readiness:** credential presence and catalog checks, opt-in sampled host-memory peaks, and offline matched-case benchmark comparison. See [W11](docs/runtime-adapters.md#w11-operational-readiness-and-benchmark-evidence).
- **Metered API orchestration:** persistent conservative request/cost/token reservations, streaming TTFT, provider quota evidence, mixed local/cloud council planning and bounded multi-device replication. See [W10](docs/runtime-adapters.md#w10-persistent-api-admission-streaming-and-mixed-council-planning).
- **Universal provider manager:** direct cloud and loopback API transports, catalogs, token receipts and explicit price cards; LM Studio and llama.cpp lifecycle support. See [W9](docs/runtime-adapters.md#w9-universal-provider-manager-and-direct-api-roles).
- **Model management:** explicit Ollama lifecycle and remote deployment, bounded public GGUF discovery, memory/context planning, local council assignment and inference smoke metrics. See [W8](docs/runtime-adapters.md#w8-explicit-model-management).
- **Cluster inventory and resource-aware planning:** explicit RDC targets, conservative device leases and RAM/VRAM admission, workload and benchmark-aware recommendations, restricted local hybrid replay. See [W7](docs/runtime-adapters.md#w7-cluster-inventory-device-leases-and-resource-aware-planning).
- **External role routing:** explicit full-prompt consent, six council phases, per-device slots, persistent receipt history, adaptive allowlisted selection and bounded exact-match benchmark. See [external roles](docs/runtime-adapters.md#w6-explicit-external-role-routing-and-distributed-slots).
- **External advisory claim review:** opt-in post-chair verification with explicit export consent, contradictory assessments, offline execution reliability and operator-owned MCP routes. See [external claim review](docs/runtime-adapters.md#w6-external-claim-review-in-opencode-and-hybrid-council).
- **State is files:** `.consilium/runs/<id>/run.json`, `report.md`, `experts/<agent>.md`;
  artifacts are written atomically and `run.json` goes last.
- **Safe by default:** project config is untrusted, read-only denies writes/shell/MCP tools,
  `--isolate` uses managed worktrees, results are redacted before output.

Full component map, pipeline, failure modes and extension points:
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Install and distribution

```bash
npm install -g lv24-opencode-consilium          # canonical
npx -y lv24-opencode-consilium --help           # no install
pip install lv24-opencode-consilium             # thin launcher; needs Node + OpenCode
docker pull ghcr.io/levapveeskela/lv24-opencode-consilium:1.14.0
```

The PyPI package installs `consilium` and `consilium-mcp` console scripts that delegate to npm.
The GHCR image contains Node, OpenCode and git for `linux/amd64` and `linux/arm64`; use
`--entrypoint consilium-mcp` for the server. Details: [docs/install.md](docs/install.md).

## Documentation

| Doc | What it covers |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | System design, pipeline, layers, surfaces, failures |
| [docs/architecture-deep-dive.md](docs/architecture-deep-dive.md) | Deep dive: barrels, shims, extension recipes |
| [docs/install.md](docs/install.md) | Install, requirements, GHCR, free/local models |
| [docs/cli.md](docs/cli.md) | Flags, reports, findings, gate, eval, audit, presets |
| [docs/mcp.md](docs/mcp.md) | MCP tools, V2 plugin, slash command, GitHub Action |
| [docs/config.md](docs/config.md) | Config keys, library API |
| [docs/security.md](docs/security.md) | Read-only, isolation, redaction, data flow |
| [CHANGELOG.md](https://github.com/LevapVeeskela/lv24-opencode-consilium/blob/master/CHANGELOG.md) | Release notes |
| [CONTRIBUTING.md](https://github.com/LevapVeeskela/lv24-opencode-consilium/blob/master/CONTRIBUTING.md) | Build, test, layer rules |
| [llms.txt](llms.txt) | Machine-readable index for agents |
| [docs/README.md](docs/README.md) | Full documentation index |

## For AI agents

```json
{
  "package": "lv24-opencode-consilium",
  "version": "1.14.0",
  "bins": ["consilium", "consilium-mcp", "lv24-opencode-consilium"],
  "mcp": { "command": "npx", "args": ["-y", "lv24-opencode-consilium", "mcp"] },
  "json_mode": "consilium -f json \"<task>\"",
  "config_schema": "schema/config.schema.json",
  "exit_codes": { "0": "success", "1": "run failed", "2": "usage error", "3": "policy gate failed" },
  "docs_index": "llms.txt"
}
```

stdout is data; stderr is progress. Errors are typed (`RATE_LIMITED`, `MODEL_UNAVAILABLE`,
`EMPTY_RESPONSE`, `AGENT_NOT_FOUND`, `COST_LIMIT`, `TIMEOUT`). Prefer `-f json`, MCP tools or
`consilium models --json` over scraping text. Full contract: [llms.txt](llms.txt).

## License

Apache-2.0 — see [LICENSE](LICENSE) and [NOTICE](NOTICE). Releases up to and including 1.12.1
were published under MIT and remain available under it.

If this project helped you, please [star the repository](https://github.com/LevapVeeskela/lv24-opencode-consilium).

### Managed local deliberation (advanced)

The managed runtime supports standard expert/debate/review/revision
phases with explicit local GGUF placement and optional consecutive
phase residency. Start with a dry run:

```sh
consilium model-manage -c examples/model-management/managed-deliberation.json --dry-run
consilium model-manage -c examples/model-management/managed-placement-study.json --dry-run
```

Replace placeholder paths and resource envelopes before execution.
The placement study can refuse a recommendation if held-out quality
fails. For MCP/native OpenCode plugin, configure an operator-owned
absolute `CONSILIUM_MANAGED_MANIFEST` path to the deliberation manifest;
the managed tool defaults to planning. Explicit execution requires
`CONSILIUM_MANAGED_ALLOW_EXECUTION=1` and tool input `execute: true`.
See [runtime adapters](docs/runtime-adapters.md) for security boundaries,
service controls, journals and current validation limits.
