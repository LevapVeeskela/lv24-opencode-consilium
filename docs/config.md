# Configuration and library API

Documentation split from the v1.14.0 README (2026-11-27). Commands, flags and defaults are preserved; the landing page is [../README.md](../README.md).

## Configuration

Config discovery in the current directory: `consilium.config.json`, `consilium.json`, `.consiliumrc`, `.consiliumrc.json`. Use `-c` for an explicit path. JSONC comments are allowed in `opencode.json`/`opencode.jsonc`.

```json
{
  "experts": [
    { "name": "arch", "model": "opencode/flint-40b-free" },
    { "name": "sec",  "model": "opencode/iceman-free" }
  ],
  "chair": {
    "agent": "consilium",
    "model": "opencode/beam-free"
  },
  "retry": { "maxConcurrency": 3 }
}
```

| Key | Default | Notes |
| --- | --- | --- |
| `experts[].model` | — | `provider/model`; passed as `--model`, overrides the agent's model |
| `chair.model` | — | Chair model override |
| `runtime` | `opencode` | Explicit trusted config: `opencode`, `ollama-text`, `lmstudio-text`, `mixed-text`, or `hybrid`; [runtime restrictions and examples](runtime-adapters.md) |
| `hybridRoutes` | unset | Hybrid only: exact model ID to physical runtime mapping, explicit trusted config |
| `externalRolePolicy` | unset | Trusted hybrid-only full role prompt export, per-phase permissions, run-scoped distributed slots and optional persistent receipt-based selection. Optional `clusterResources` adds RDC-only memory admission and cross-process device leases. See [external roles](runtime-adapters.md#w6-explicit-external-role-routing-and-distributed-slots) and [W7](runtime-adapters.md#w7-cluster-inventory-device-leases-and-resource-aware-planning). |
| `externalReviewPolicy` | unset | Trusted OpenCode/hybrid post-chair advisory claim review; explicit export consent, findings, read-only, no localOnly or monetary budgets. See [external claim review](runtime-adapters.md#w6-external-claim-review-in-opencode-and-hybrid-council). |
| `hybridAllowCloud` | `false` | Hybrid only: explicit permission for configured cloud roles to receive shared council data |
| `localRuntimeFailover` | `false` | Mixed-text or hybrid: opt in to fallback on verified local connection refusal |
| `localInferenceConcurrency` | unset | Direct text calls only (including hybrid): shared FIFO inference slot limit (1..8), explicit trusted config |
| `localResourcePolicy` | unset | Direct text calls only (including hybrid with no local OpenCode routes): explicit per-model RAM/VRAM profiles, live memory admission and aggregate budget; see [resource admission](runtime-adapters.md#w5-explicit-local-resource-admission) |
| `ollamaPort` / `lmstudioPort` | 11434 / 1234 | Numeric loopback ports; explicit trusted config only |
| `timeouts.expert` / `.chair` | 300000 / 600000 | Per attempt, ms |
| `retry.expertRetries` / `.chairRetries` | 1 | `0` = single attempt |
| `retry.jitter` | `false` | Randomized retry delay (50–100%) so experts don't hit the limit together |
| `retry.maxConcurrency` | 3 | 1–8 parallel agents |
| `output.file` | `false` | `false` disables saving; a string enables it |
| `standalone` | `true` | Private server; avoids port conflicts when OpenCode is already running |
| `autoApprove` | `false` | Config-only; auto-approves permissions. Ignored from project config unless `-c` |
| `autoDiscoverAgents` | `true` | Reuse agents from `opencode.json` |
| `artifacts` | `false` | `true` → `.consilium/runs/<id>/`; a string sets a custom directory |
| `consensus` | `false` | Lexical expert-agreement analysis |
| `smartExperts` | `false` | Heuristically pick 2–3 roles |
| `maxCost` | — | Cost limit in USD (number >= 0) |
| `fallbackModels` | — | Array of `provider/model` strings for model-error retries |
| `session` | — | Base OpenCode session id |
| `report` | — | Report format: `html`, `pr`, `markdown`, `sarif`, `jira`, `linear` |
| `reportFile` | — | Report file path (`.html`/`.md`/`.sarif`/`.jira`/`.linear` picks the format) |
| `variant` | — | Model variant for models without `#variant` (explicit variants win) |
| `debounceMs` | 400 | Watch-mode delay, ms |
| `findings` | `false` | Structured findings block in expert/chair answers |
| `context` | `off` | `auto` adds changed files, project rules, related tests and commits to the task |
| `promptProfile` | `auto` | Built-in prompts: `advice` (short opinion) or `review` (code review with file/line evidence). `auto` picks `review` when findings are on or a diff is attached |
| `deadlineMs` | — | Expert-phase budget in ms (max 24 h); partial synthesis on timeout |
| `rounds` | `1` | `2` = anonymized peer-review round; doubles model calls |
| `localOnly` | `false` | Require an explicit local model for every agent |
| `readOnly` | `false` | Restrict experts/chair to read/glob/grep; `audit` forces it unless `--allow-write` |
| `isolate` | `false` | Run each agent in a managed git worktree under `.consilium/worktrees` (requires git) |
| `presets` | — | Custom presets merged over the built-in set |
| `opencodePath` | `opencode` | Custom CLI path (ignored from project config unless `-c`) |
| `cwd` | current | Working directory for OpenCode (ignored from project config unless `-c`) |

Full schema: [`schema/config.schema.json`](../schema/config.schema.json) · example: [`consilium.config.example.json`](../consilium.config.example.json).

## Library API

```ts
import { Consilium, runConsilium, fetchFreeModels, selectCouncilModels } from 'lv24-opencode-consilium';

const council = new Consilium();
council.onProgress(event => console.error(event.type, event.agent ?? ''));

const result = await council.run('Design a cache invalidation strategy');
console.log(result.text);           // chair synthesis
console.log(result.usage?.cost);    // total cost (0 for free models)

// one-shot
const oneShot = await runConsilium('...'); // returns ConsiliumResult
console.log(oneShot.text);

// discover + pick models
const { models } = await fetchFreeModels({ includeUnavailable: true });
const top = selectCouncilModels(models, 5);
```

`Consilium` instances are reusable: `run()` can be called again after a completed, failed or cancelled run. `cancel()` stops all child processes of the current run.


