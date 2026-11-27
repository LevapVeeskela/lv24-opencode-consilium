# Install and first run

Documentation split from the v1.14.0 README (2026-11-27). Commands, flags and defaults are preserved; the landing page is [../README.md](../README.md).

## Install

```bash
npm install -g lv24-opencode-consilium

# or run without installing
npx -y lv24-opencode-consilium --help

# or install the thin Python launcher from PyPI (still needs Node.js + OpenCode)
pip install lv24-opencode-consilium
```

`pip` installs `consilium` and `consilium-mcp` console scripts that delegate to the npm package via `npx`; npm remains the canonical distribution. Python 3.9+ is required for the launcher. Details: [pypi.md](pypi.md).

**Requirements**

| Need | Details |
| --- | --- |
| Node.js | **>= 18** |
| OpenCode CLI | `npm install -g opencode-ai`, authenticated, **V1 or V2** |
| Optional | `OPENROUTER_API_KEY` for OpenRouter's free models |

### Container image (GHCR)

A self-contained image (Node.js, OpenCode CLI, `git`) for `linux/amd64` and `linux/arm64`:

```bash
docker pull ghcr.io/levapveeskela/lv24-opencode-consilium:1.14.0   # or :latest
docker run --rm ghcr.io/levapveeskela/lv24-opencode-consilium:latest --version
# consilium v1.14.0
```

Run it on a project — mount credentials and config, keep the project writable:

```bash
docker run --rm -it \
  -v "$PWD:/workspace" \
  -v "$HOME/.local/share/opencode:/home/node/.local/share/opencode" \
  -v "$HOME/.config/opencode:/home/node/.config/opencode:ro" \
  -u "$(id -u):$(id -g)" \
  ghcr.io/levapveeskela/lv24-opencode-consilium:latest \
  "Design a rate limiter for a public API"
```

The entrypoint is `consilium`, so every flag works (`doctor`, `init --free`, `models`, `mcp`). For the MCP server use `--entrypoint consilium-mcp`. Inside the image `HOME=/home/node`; config mounts to `/home/node/.config/opencode`, credentials to `/home/node/.local/share/opencode`. On Windows omit `-u` and use `%CD%` / `%USERPROFILE%` in `-v`.

## Quick start

```bash
# 1. Check the environment: CLI, config, agents, models
consilium doctor

# 2. Pick the strongest working free models and write the config
consilium init --free

# 3. Run the council
consilium "Design a rate limiter for a public API"
```

`init --free`:

1. downloads `https://models.dev/api.json` and `https://openrouter.ai/api/v1/models`;
2. keeps only free (`cost = 0`), active, chat models with tool calling and >= 32K context;
3. ranks them and probes the top candidates (up to 12) with a tiny real request (unless `--no-verify`);
4. writes the winners into `opencode.json` (agents `arch`, `ux`, `ba`, `sec`, `consilium`) and `consilium.config.json`;
5. never overwrites existing agent models unless you pass `--force`.

```bash
consilium init --free --dry-run      # preview, write nothing
consilium init --free --native-v2    # native V2 agents (agents + system)
```

## Works on OpenCode V1 and V2

Both branches are supported and the config shape is detected automatically.

| Area | OpenCode V1 | OpenCode V2 |
| --- | --- | --- |
| `opencode.json` agents | `agent` + `prompt` | `agents` + `system` |
| MCP servers | `mcp.<name>` + `enabled` | `mcp.servers.<name>` + `disabled` |
| Commands | `command` + `subtask` | `commands` + `subagent` |
| Agent model on `run --agent` | applied from config | **ignored**, `--model` required |

- **V1 shape is the safe default** — both versions read it, so `init --free` writes it.
- **Native V2 agents** only with `--native-v2` or when the file already uses V2 keys.
- **Models are always passed via `--model`**, so V2 cannot silently fall back to the root model.
- **Agents are read from both sections**, including `.opencode/opencode.json(c)` and parent directories.
- `RATE_LIMITED` retries short limits (up to 30 s) and fails fast with the retry delay for long ones.
- `doctor` reports CLI major, config flavor, `agent`/`agents` duplicates, dead V2 fields and flat MCP entries.

One-command MCP registration:

```bash
consilium mcp --install            # ./opencode.json
consilium mcp --install --global   # ~/.config/opencode/opencode.json
opencode mcp list                  # verify
```


## Free models, automatically

```bash
consilium models                 # top 20 ranked models
consilium models --available     # only providers you can use
consilium models --verify        # probe the shown models with a real request
consilium models --refresh       # ignore the 12 h cache
consilium models --json          # machine-readable
```

| Source | What it gives |
| --- | --- |
| `https://models.dev/api.json` | Full catalog, cost/limits/capabilities, links to paid siblings |
| `https://openrouter.ai/api/v1/models` | `:free` variants, context, `tools` support, expiry |
| Built-in curated list | Known-good OpenCode free models if a catalog rotates them out |

Cache: `%TEMP%/lv24-opencode-consilium/models-cache.json` (or `CONSILIUM_MODELS_CACHE`), TTL 12 h.

The `opencode-go` provider is not excluded wholesale: its free models (`*-free`, `iceman-contributor-free`, …) take part in ranking. Paid models such as `opencode-go/muse-spark-1.3-contributor` are not selected by `--free`; set them manually in `experts[(.model` or `chair.model`.

Current recommended set (catalog as of 2026-11-08):

| Role | Model | Why |
| --- | --- | --- |
| arch | `opencode/flint-40b-free` | coding agent, structured output, 262k |
| ux | `opencode/inkling-2-small-free` | 1M context, multimodal, fast |
| ba | `opencode/deepseek-v4.1-flash-free` | reasoning + agentic coding, 200k |
| sec | `opencode/iceman-free` | newest reasoning model, 262k (stealth) |
| chair | `opencode/beam-free` | top score, 1M, structured, coding/agentic |

Free models rotate: `init --free` re-checks the catalog and real responses. Stealth/alpha models (`iceman`, `crouton`) can disappear — `--refresh` picks replacements.

Ranking (0–1.2) is deterministic: context window 30%, tool calling 20%, structured output 10%, reasoning 10%, recency 10%, output limit 10%, family prior 10%, paid-sibling "shadow price" 15%, plus alpha/preview/stealth penalties.

Call outcomes are remembered in `.consilium/reliability.json` (successes, rate limits, timeouts, latency per model). `consilium models --reliability` prints the table; the ranking accepts an optional reliability bonus once a model has at least 3 attempts. The file is local and safe to delete.

## Local and privacy mode

Run only on local providers (Ollama, LM Studio, llama.cpp, vLLM):

```bash
consilium models --local              # only local models in the ranked catalog
consilium models --probe-local        # are Ollama / LM Studio running?
consilium init --local                # probe and write a localOnly config
consilium init --local --dry-run      # show the assignment without writing
consilium --local-only "Review the changes"
```

`init --local` asks Ollama (`/api/tags`) and LM Studio (`/v1/models`) for their model lists, assigns models round-robin to `arch`, `ux`, `ba`, `sec` and the chair, and writes `consilium.config.json` with `localOnly: true` (refuses to overwrite without `--force`).

`--local-only` is a hard guarantee: every expert and the chair must have an explicit model whose provider is local, otherwise the run is rejected before spawning (exit 2, MCP tool error, or a library error). A missing model is an error, not an implicit cloud fallback. `doctor` adds a `local-providers` check that fails when `localOnly` is on and no local provider is reachable.


## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `OpenCode CLI не найден` | `npm install -g opencode-ai` or set `opencodePath` |
| `Model unavailable` | Model rotated out/region-blocked; run `consilium models --verify --refresh` |
| `Agent not found` | Persona agent missing; Consilium falls back to the default agent + your model. Add agents via `consilium init --free` |
| Timeouts | Free models can be slow; raise `--expert-timeout` or use `--preset fast` |
| `RATE_LIMITED` / 429 | Free-model quota exhausted; the error shows the retry delay. Switch model/provider |
| Agent model ignored on V2 | Consilium already passes `--model`; run `consilium doctor` (`opencode-v2-compat`) |
| `COST_LIMIT` | Chair skipped by design; expert opinions and consensus are in the partial result, spend in `metadata.cost.byAgent` |
| Fallbacks still hit 429 | Spare models often share free quotas; switch providers or wait for the retry delay |
| Sessions pile up in `session list` | By design: each agent owns a session; clean up with `opencode session delete <id>` |
| `replay` can't find the id | Ids resolve under `.consilium/runs/`; check the directory or pass that run's `--artifacts-dir` |
| MCP server missing on V2 | Flat `mcp.<name>` is ignored; run `consilium mcp --install --force` |
| `Managed service port ... in use` | Keep `standalone: true` (default) |
| Empty result | `consilium doctor`, then rerun with `-V` |


