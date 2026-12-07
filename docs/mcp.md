# MCP, OpenCode plugin and GitHub Action

Documentation split from the v1.14.0 README (2026-11-27). Commands, flags and defaults are preserved; the landing page is [../README.md](../README.md).

## Use it from any harness (MCP)

```bash
consilium mcp          # stdio server
consilium-mcp          # same, direct binary
```

**Claude Desktop** (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "consilium": {
      "command": "npx",
      "args": ["-y", "lv24-opencode-consilium", "mcp"(
    }
  }
}
```

**Codex** (`~/.codex/config.toml`):

```toml
[mcp_servers.consilium(
command = "npx"
args = ["-y", "lv24-opencode-consilium", "mcp"(
```

Any MCP client with stdio JSON-RPC 2.0 works. Logs go to **stderr**; stdout carries only the protocol.

| Tool | Arguments | Result |
| --- | --- | --- |
| `consilium_run` | `task` (required), `experts`, `chair`, `timeout_ms`, `deadline_ms`, `local_only`, `read_only`, `isolate`, `rounds`, `format`, `preset`, `output_file`, `consensus`, `smart_experts`, `max_cost`, `fallback_models`, `session`, `artifacts`, `findings` | Chair synthesis + expert opinions + JSON metadata (time, usage, cost, models, findings, safety, deadline, debate) |
| `consilium_list_agents` | — | Configured experts, models, chair, presets, config path |
| `consilium_free_models` | `limit`, `available_only`, `refresh`, `local_only`, `probe_local` | Ranked free models table + local provider probe |
| `consilium_doctor` | — | Environment/config diagnostics |
| `consilium_inventory` | — | Offline CPU/RAM/NVIDIA and local model inventory (JSON, standard loopback ports) |
| `consilium_init_free` | `apply`, `force`, `confirm`, `verify` | Proposal (default) or writes `opencode.json` + `consilium.config.json` |
| `consilium_replay` | `run` (id or `latest`), optional `read_only`, `isolate`, `artifacts`, `output_file`, `max_cost`, `deadline_ms`, `rounds`, `findings`, `session`, `timeout_ms` | Re-run a saved artifact with its task/models/options and stream progress like `consilium_run` |
| `consilium_list_runs` | `limit` (1–100, default 10) | Saved runs newest first: id, time, task, success, finding counts |
| `consilium_get_run` | `run` (id or `latest`, default `latest`) | Full `run.json` as JSON |
| `consilium_sarif` | `run` (id or `latest`), optional `output_file` | SARIF 2.1.0 JSON, or an atomic workspace-confined file |
| `consilium_diff_runs` | `left`, `right` (ids or `latest`) | Markdown comparison of two saved runs |

`consilium_init_free` is dry-run by default - pass `"apply": true` to write files; `force: true` also requires `"confirm": true` and creates `.bak` copies. `consilium_run` and `consilium_replay` report live progress when the client sends a `progressToken`; their responses include `cost`, a consensus summary and an `**Artifacts:**` line when artifacts are enabled. The artifact inspection tools are read-only, never call a model, and are confined to `.consilium/runs` and the workspace.


## OpenCode V2 plugin

A native plugin that runs the council **inside the OpenCode V2 TUI**, no MCP or external CLI — via the `consilium.run` tool. It does not work in V1 (the V1 plugin API is incompatible).

```json
{
  "plugins": [{ "package": "lv24-opencode-consilium" }(
}
```

The server part is published as `./server` (`dist/plugin.js`); no runtime dependencies (`@opencode/plugin` is types-only). The tool accepts `task`, `experts`, `chair`, `timeout_ms`, `consensus`, `smart_experts`, `max_cost`, `fallback_models`, `session`, `artifacts`, `preset`.

| Way | When |
| --- | --- |
| Plugin (`consilium.run`) | Inside the OpenCode V2 TUI, advice in the conversation |
| MCP server | External harnesses (Claude Desktop, Codex, Cursor, VS Code, custom agents) |
| CLI | Terminal, scripts, CI, hooks, watch |

### Slash command (OpenCode V2)

The repository includes `.opencode/commands/council.md`, so `/council <task>` asks the current agent to run the council on your task. It calls the `consilium.run` plugin tool and falls back to the MCP `consilium_run` tool when the plugin is not loaded.

- **Project:** `.opencode/commands/council.md` (already in this repository).
- **Global:** copy the file to `~/.config/opencode/commands/council.md`.
- **Usage:** `/council Review the authentication design`.
- **Requires:** the [V2 plugin](#opencode-v2-plugin) **or** the [MCP server](#use-it-from-any-harness-mcp) to be registered. Without either, the agent reports what is missing instead of running a council.

V1 note: OpenCode V1 reads the singular `command/` directory (`.opencode/command/`, `~/.config/opencode/command/`) and has no V2 plugin API. Copy the file there and use the MCP server or CLI fallback.

## GitHub Action

A composite action reviews a pull request diff, posts or updates exactly one comment with the `<!-- consilium:report -->` marker, and uploads findings to GitHub code scanning as SARIF by default:

```yaml
permissions:
  contents: read
  pull-requests: write
  security-events: write   # required for the SARIF upload

- uses: LevapVeeskela/lv24-opencode-consilium/.github/actions/consilium@v1.14.0
  with:
    fail-on: high
    github-token: ${{ github.token }}
    read-only: true          # default; false passes --allow-write
    gate-allow-partial: false  # default; true keeps an inconclusive gate from failing the job
    sarif: true              # default; set false to skip SARIF
```

It runs `consilium --diff --base origin/<base> --artifacts --read-only --report pr --report-file consilium-review.md --fail-on <level>`, comments once, exports `consilium sarif --run latest` and uploads it with `github/codeql-action/upload-sarif`, then propagates the gate exit code (`3`). The gate fails closed (behavior change): an inconclusive review — a failed expert or an unparseable findings block — also exits `3` unless `gate-allow-partial: true` is set. SARIF and upload failures never mask the gate. The example workflow skips fork PRs because no secrets are available there. By default the action takes the review configuration (`consilium.config.json`, `.consilium/baseline.json`, `opencode.json`, `.opencode/`) from the base ref, so a pull request cannot weaken its own check (`config-from-base: false` opts out). An action pinned to a release tag installs the matching npm version; `opencode-version` pins OpenCode. It runs on your runner — no hosted app, no paid service. Full guide: [github-action.md](github-action.md).


