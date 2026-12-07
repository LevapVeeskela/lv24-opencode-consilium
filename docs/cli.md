# CLI, reports and automation

Documentation split from the v1.14.0 README (2026-11-27). Commands, flags and defaults are preserved; the landing page is [../README.md](../README.md).

## CLI reference

```text
consilium [options] <task>
consilium <task> -                  # read the task from stdin
consilium init [--free|--local] [--dry-run] [--force] [--no-verify] [--native-v2]
consilium models [--available] [--verify] [--limit N] [--refresh] [--json]
consilium doctor
consilium inventory --json   # offline host and local model inventory
consilium agent-dispatch --external-registry ./trusted-agents.json # list declared external agents
consilium agent-dispatch --external-registry ./trusted-agents.json --external-probe # explicit native version probes
consilium agent-dispatch --external-registry ./trusted-agents.json --external-agent a --external-benchmark ./examples/external-benchmark.json --dry-run # no execution
consilium agent-dispatch --external-registry ./trusted-agents.json --external-agent a --external-agent b --external-concurrency 2 --task-file ./review.txt
consilium agent-dispatch --external-registry ./trusted-agents.json --external-agent reviewer --task-file ./review.txt --dry-run
consilium mcp [--install] [--global]
consilium watch [--debounce <ms>] [task]
consilium hooks install|uninstall
consilium baseline accept <id|latest> [--dry-run]
consilium baseline prune [--older-than <days>] [--all --yes]
consilium eval [--fixtures <dir>] [--json] [--rounds <1|2>] [--compare-rounds] [--fail-under <pct>] [--max-cost <usd>]
consilium history [--limit N] [--json]
consilium stats [--json] [--html <file>]
consilium presets [--json]
consilium audit --since <ref> [--dry-run] [--fail-on <severity>] [--json]
consilium sarif [--run <id|latest>] [--output <file>]
```

**Core**

| Flag | Meaning |
| --- | --- |
| `-c, --config <file>` | Config file (otherwise auto-discovers) |
| `-e, --experts a,b` | Subset of experts |
| `--chair <agent>` | Chair agent name |
| `--preset <name>` | `fast`, `deep`, `security`, `review`, `free`, or a custom preset from config |
| `--deadline <ms>` | Expert-phase wall-clock budget; stragglers are cancelled and the chair synthesizes partial results (max 24 h) |
| `--run-deadline <ms>` | Total execution deadline including expert rounds and chair (max 24 h); separate from `--deadline` |
| `--rounds <1\|2>` | `2` adds an anonymized peer-review round; applies to run/watch/eval and doubles model calls (default 1) |
| `--compare-rounds` | `eval`: run every fixture with one and two rounds and print the delta table |
| `--local-only` | Require an explicit local model for every agent; reject non-local providers before running |
| `--read-only` | Experts and chair may only read/glob/grep; write/edit/patch/shell/webfetch/subagent/MCP tools are denied |
| `--allow-write` | Opt out of read-only (mutually exclusive with `--read-only`); `audit` is read-only by default |
| `--isolate` | Run each agent in a Consilium-managed git worktree under `.consilium/worktrees`; requires a git repo, includes tracked changes, removes the worktree after the call |
| `--expert-timeout`, `--chair-timeout` | Timeouts in ms (per attempt) |
| `-r, --retries <n>` | Retry count (0 = single attempt) |
| `-o, --output <file>` | Save the result (text/markdown/json by `-f`) |
| `--no-save` | Never write a file |
| `-f, --format <fmt>` | `text`, `markdown`, `json` (pure JSON on stdout) |
| `--task-file <file>` | Read the task from a file (`-` = stdin) |
| `-s, --silent` | Only the final result |
| `-V, --verbose` | Raw progress events |
| `-v, --version`, `-h, --help` | Version / help |

**Analysis and budget**

| Flag | Meaning |
| --- | --- |
| `--consensus` / `--no-consensus` | Lexical expert-agreement analysis (term overlap, Jaccard); summary into the chair prompt, full report into the result |
| `--smart-experts` | Heuristically pick 2–3 relevant roles from the task/diff (dropped roles are logged) |
| `--max-cost <usd>` | Cost limit; when exceeded before the chair, it is skipped (`COST_LIMIT`, partial result with consensus) |
| `--fallback-models a,b` | On `RATE_LIMITED` / `MODEL_UNAVAILABLE` / `EMPTY_RESPONSE` retry the same expert on the next model (chain capped at 10) |
| `--session <id>` | Base OpenCode session id; each agent gets `ses_<base>-<agent>` (parallel agents never share a session) |
| `--variant <name>` | Model variant for all agents (`provider/model` → `provider/model#variant`); invalid variant exits 2 |
| `--verify` / `--no-verify` | Probe models before selecting (`models` / `init --free`) |

**Artifacts, reports, automation**

| Flag | Meaning |
| --- | --- |
| `--artifacts` / `--no-artifacts` | Save / don't save run artifacts (off by default) |
| `--artifacts-dir <path>` | Custom artifact directory (instead of `.consilium/runs/<id>/`) |
| `--replay <id>` | Rerun a saved run (restores chair/expert models and consensus/smartExperts/fallbackModels/session flags) |
| `--diff-runs <a> <b>` | Print a markdown comparison of two saved runs |
| `--report <format>` | Report after the run: `html`, `pr`, `markdown`, `sarif`, `jira`, `linear` |
| `--report-file <file>` | Write the report to a file (`.html` → html, `.md` → pr, `.sarif` → sarif, `.jira` → jira, `.linear` → linear) |
| `--diff [--staged] [--base <ref>]` | Append the current git diff to the task |
| `--debounce <ms>` | Watch-mode debounce delay (default 400) |
| `watch [--debounce <ms>] [task]` | Watch the project and rerun on changes (until Ctrl+C) |
| `hooks install\|uninstall` | Install/remove a git pre-commit hook (staged review before commit) |
| `--native-v2` | Write native V2 config (`agents`/`system`) |
| `--install`, `--global` | Register the MCP server in the project or global config |
| `--findings` / `--no-findings` | Structured findings block in expert/chair answers (off by default) |
| `--fail-on <severity>` | Exit `3` when new findings reach the threshold: `critical`, `high`, `medium`, `low`, `info`, `none`; also exit `3` when the gate is inconclusive (an expert failed or a findings block was not parsed) |
| `--gate-allow-partial` | Do not fail an inconclusive gate: warn instead and let the exit code depend on the findings alone (off by default) |
| `baseline accept\|prune` | Manage `.consilium/baseline.json` (accepted finding fingerprints) |
| `--context <off\|auto>` | Add changed files, rules, related tests and commits to the task (`auto`; off by default) |
| `eval [--fixtures <dir>]` | Run the planted-bug evaluation suite (default `eval/fixtures`) |
| `--fail-under <pct>` | `eval` gate: exit `3` below the catch-rate percentage |
| `--reliability` | `models`: print per-model success/latency from `.consilium/reliability.json` |
| `history [--limit N]` | Recent runs from `.consilium/runs` |
| `stats [--html <file>]` | Aggregate success/latency/cost/findings/per-model errors |
| `presets [--json]` | List built-in and custom presets |
| `models --local` / `--probe-local` | Local-only ranking and Ollama/LM Studio probe |
| `audit --since <ref>` | Review `<ref>...HEAD` end-to-end; `--dry-run` builds without models |

Exit codes: `0` success, `1` run failed, `2` usage error, `3` policy gate failed.

```bash
consilium -e arch,sec "Threat-model the file upload endpoint"
consilium --preset deep "Design the migration plan"
git diff --staged | consilium - --diff "Review these changes"
consilium -f json "..." > council.json
consilium --smart-experts --consensus "Design the subscriptions DB schema"
consilium --artifacts --max-cost 0.5 "Design the migration plan"
consilium --replay 20261108-101500-ab12
consilium --diff-runs 20261108-101500-ab12 20261108-103000-cd34
consilium --report pr --report-file review.md "Review the current changes"
consilium --variant high "Design the subscriptions DB schema"
consilium watch --debounce 500 "Review the current changes"
consilium hooks install
```

## Artifacts, reports, watch, and git hooks

```bash
# HTML report to a file / PR markdown to stdout
consilium --report html --report-file report.html "Review the current changes"
consilium --report pr "Review the current changes"

# --report-file infers the format: .html → html, .md → pr, .sarif → sarif,
# .jira → jira, .linear → linear
consilium --report-file notes.md "Design the subscriptions DB schema"

# Rerun on file changes (ignores .git/node_modules/dist/.consilium/coverage/*.tmp/*.log,
# 400 ms debounce, the current git diff is appended)
consilium watch "Review the current changes"
consilium watch --debounce 800

# Pre-commit hook: reviews staged changes and blocks the commit on failure
consilium hooks install
consilium hooks uninstall   # removes only the managed block
```

- **Artifacts** are plain files, no database: `run.json`, `report.md`, `experts/<agent>.md` under `.consilium/runs/<id>/`.
- **PR report** is GitHub-comment markdown with an `<!-- consilium:report -->` marker and collapsible `<details>` blocks; the HTML report is self-contained with escaped text.
- **The hook** writes only its own block (`# >>> consilium >>>` … `# <<< consilium <<<`) into the git hooks directory (`.git/hooks`, `core.hooksPath`, worktrees) and preserves the rest.

How the analysis flags behave:

- `--consensus` computes lexical agreement (Jaccard over significant terms, RU+EN stopwords): per-pair scores, an average and an `agreement` level (`high`/`medium`/`low`). It is a deterministic count, not an LLM judgement. Summary → chair prompt; full report → result and `metadata.consensus`.
- `--smart-experts` picks 2–3 roles with a heuristic (role lexicons over task and diff); the selection lands in `metadata.smartExperts`.
- `--max-cost` tracks expert + chair spend. Over the limit before the chair → chair skipped, partial result with `errorCode: COST_LIMIT` and `metadata.cost` (`limit`/`spent`/`exceeded`/`byAgent`). It is a soft cap checked before each model subprocess, including retries, fallback calls and debate turns. Completed subprocess usage is charged immediately and once. In-flight calls can still exceed the cap, and providers that report no cost cannot be capped; reaching exactly the limit retains the existing strict-greater-than policy.
- `--fallback-models` retries the same expert on the next model (up to the configured list, capped at 10), summing usage into `metadata.fallbackModels`.
- `--session` gives the chair the base session and each expert `ses_<base>-<agent>`; unknown agents run on the default agent with `ses_<base>-default-<agent>`, so nobody else's session is polluted. Sessions are not hidden from `opencode session list` by design.

## Prompt profiles

The built-in prompts come in two profiles:

| Profile | Used when | What experts are asked for |
| --- | --- | --- |
| `advice` | Plain questions (`consilium "Design a rate limiter"`) | A short opinion (3–5 sentences) without tools; the chair returns a plan |
| `review` | Findings are on (`--findings`, `--fail-on`) or a diff is attached (`--diff`, `--staged`, `--base`, `audit`) | A code review: concrete defects with file, line and trigger scenario; reading files is allowed; no length cap; the chair returns a merge verdict with confirmed issues and rejected claims |

`promptProfile` in `consilium.config.json` overrides the choice: `auto` (default), `advice` or `review`. Custom `experts[].prompt` values and chair templates are never replaced. The `review` prompts are in English and ask the model to answer in the language of the task; in this profile the chair receives at least 8000 characters of each expert answer (3000 in `advice`), so longer answers cost more chair input.

## Findings and policy gate

Review runs can return structured findings instead of prose only — opt in with `--findings`:

```bash
consilium --findings --artifacts -f json "Review the current changes" > run.json
consilium --findings --fail-on high --diff "Review the current changes"
```

Each expert (and the chair) ends with one fenced `json` block:

````markdown
```json
{
  "findings": [
    {
      "severity": "high",
      "category": "security",
      "file": "src/auth.ts",
      "line": 42,
      "claim": "Deleting a project does not check ownership",
      "evidence": "the handler calls remove() without authorize()",
      "confidence": 0.9
    }
  ],
  "rejected": [
    { "claim": "Ownership is checked in middleware", "reason": "middleware is not mounted on this route" }
  ]
}
```
````

- `severity`: `critical` | `high` | `medium` | `low` | `info`; `claim` is required, everything else is optional.
- Experts report findings; the chair merges them and lists the positions it rejected in `rejected`.
- Findings are deduplicated by a stable fingerprint (category + file + normalized claim, line excluded), so the same issue maps to one entry across runs; severity is the maximum reported.
- `metadata.findings` = `{ items, counts, rejected, parseErrors }`; HTML and PR reports render the table plus a collapsible dissent ledger.
- Missing or malformed JSON never fails the run: prose is kept and the problem lands in `parseErrors`.

Baseline and gate:

```bash
consilium baseline accept latest           # accept the findings of the newest run
consilium baseline accept <runId> --dry-run
consilium baseline prune --older-than 90    # or --all --yes
consilium --findings --fail-on high --diff "Review the current changes"
```

`--fail-on` gates on **new** findings: fingerprints present in `.consilium/baseline.json` are ignored. Exit code `3` means the gate failed. `--fail-on` without `--findings` is a usage error. The baseline file is project-local and can be committed to share accepted findings with the team.

**The gate fails closed (behavior change).** With `--fail-on` other than `none`, the gate is *inconclusive* when the review was incomplete: a configured expert returned no usable answer (error, timeout, empty response, rate limit) or a findings block could not be parsed. An inconclusive gate exits `3` and prints `policy gate inconclusive: <agent: reason; …>` to stderr — agent names and machine codes only, never model output. Earlier versions exited `0` in this case, which reported success for a review that did not happen. `--gate-allow-partial` opts out: the inconclusive gate becomes a warning on stderr and in the report, and the exit code depends on the findings alone. The state is recorded in `metadata.policyGate` (`passed` / `failed` / `inconclusive`, with reasons) and shown in the PR, HTML, Jira and Linear reports and in the SARIF run properties. Without `--fail-on` nothing changes. A diff cut at the 60 000-character limit also makes the gate inconclusive, because the rest of the change was not reviewed; it is recorded in `metadata.diff` and in the reports. An empty diff exits `0` without calling any model.

For a focused logic review, use the ready-made task template in [`examples/logic-review/task.md`](../examples/logic-review/task.md); the recipe, checks and limitations are in [`docs/logic-review.md`](logic-review.md).

## SARIF and code scanning

```bash
consilium --findings --report sarif --report-file consilium.sarif "Review the current changes"
```

`--report sarif` writes SARIF 2.1.0 for GitHub code scanning and other SARIF viewers: one result per finding, `critical`/`high` → `error`, `medium` → `warning`, `low`/`info` → `note`, file/line locations, stable fingerprints and one rule per category. `--report-file` infers the format from `.sarif`/`.sarif.json`. Upload it with `github/codeql-action/upload-sarif` in CI; findings that were already accepted in the baseline still appear in the file unless you filter them.

Already have artifacts? Export the newest run without re-running the council:

```bash
consilium sarif --run latest --output consilium.sarif
consilium sarif --run 20260115-100000-ab12   # JSON on stdout
```


## Ticket-ready reports

```bash
consilium --report jira --report-file ticket.jira "Review the current changes"
consilium --report linear --report-file ticket.md "Review the current changes"
```

`jira` renders Jira wiki markup (`h2.`, `||...||` tables, `{code}` blocks) and `linear` renders clean Markdown. Both include the verdict, models, cost, duration, a findings table (severity, category, file:line, claim, evidence, contested) and rejected positions/parse errors; runs without findings produce a valid “no findings” report. `.jira` and `.linear` are inferred by `--report-file`; an explicit `--report` works with any filename.

## Deadlines and partial synthesis

Long free-model runs should not stall CI or a pre-commit hook:

```bash
consilium --deadline 180000 --diff "Review the current changes"
```

`--deadline <ms>` caps the expert phase (max 24 h; `deadlineMs` in config). When it fires, in-flight experts are cancelled, finished answers are kept, and the chair synthesizes them with an explicit note: how many experts finished and which roles are missing. `metadata.deadline` = `{ limitMs, hit, completed, missing }`. If no expert finished, the chair is skipped and the run fails with `errorCode: DEADLINE` (exit 1); a partial run with at least one expert succeeds.

## Debate rounds

`--rounds 2` adds a second expert round: each expert sees anonymized peer answers (A/B/C), critiques errors and omissions, and states a final position. The chair receives the final positions plus a note listing which experts changed their position; `metadata.debate = { rounds, participants, changed }`.

```bash
consilium --rounds 2 --preset deep "Design the migration plan"
```

Round 2 doubles model calls, so it is opt-in and skipped when fewer than two experts succeeded, when the deadline has fired, or when `--max-cost` is already exceeded. Round 2 continues each expert's session and findings are collected from the final answers. The first-round answer is included for the expert in its own second-round prompt; peer answers are anonymized and marked as data.

## Evaluation harness (`consilium eval`)

Measure what the council catches on planted bugs, deterministically. Whether it beats a single model has not been measured yet; compare with a single-expert run (`consilium eval -e sec`) on your own models. Besides catch and false-positive rates the summary reports `precision` — the share of reported findings that match an expectation — and the number of `unexpected` findings, so invented issues are visible:

```bash
consilium eval --fixtures eval/fixtures --json
consilium eval --fail-under 70        # exit 3 below 70% catch rate
consilium eval --max-cost 0.50        # stop when the budget is exhausted
```

Each fixture is a task, a small diff with a planted bug, and an `expected.json` (`mustFind` / `mustNotFind` claim substrings, optional `file`, `category`, `minSeverity`). Matching is a normalized claim substring check — no LLM judge — so results are reproducible. The report shows per-fixture caught/missed/false positives, aggregate catch and FP rates, p50 latency and cost. **Twenty-two seed fixtures** ship in [`eval/fixtures`](../eval/fixtures), covering injection, authorization, concurrency, reliability, SSRF/path traversal, data integrity, pagination/caching and prompt injection; add your own next to them.

The corpus is production; benchmark numbers must come from a real model run (CI has no model credentials). [`eval/README.md`](../eval/README.md#results) documents the exact commands and deliberately ships no invented table; [`docs/eval-results.md`](eval-results.md) is the reporting template for a measured run. Generate the report from recorded JSON with:

```bash
npm run eval:report -- --compare eval-compare.json --date 2026-11-10 --commit <sha>
```

Compare a single pass with debate rounds on the same fixtures:

```bash
consilium eval --compare-rounds
consilium eval --rounds 2 --json
```

`--compare-rounds` runs every fixture twice (one and two rounds) and prints a delta table for catch rate, false-positive rate, p50 latency and total cost, with a verdict. `--fail-under` gates the debate catch rate; `--max-cost` covers both runs.

## History and stats

```bash
consilium history --limit 10       # recent runs: success, cost, findings, agreement
consilium stats                    # success rate, p50/p95, cost, per-model errors
consilium stats --html stats.html  # self-contained static report
```

`history` reads `.consilium/runs/<id>/run.json` newest first (corrupt runs are skipped with a warning). `stats` aggregates success rate, latency percentiles, total cost, findings by severity and contested count, per-model attempts/errors and the top failure codes. Both support `--json`; `stats --html` writes an escaped, script-free page.

## Auditing a commit range

```bash
consilium audit --since v1.7.0 --fail-on high
consilium audit --since HEAD~5 --dry-run
```

`audit` builds an untrusted diff for `<ref>...HEAD`, runs the council on it, and reuses reports, artifacts and the policy gate. `--dry-run` prints the ref, file count and truncation flag without calling models; `--since` is required and validated (no shell metacharacters). Schedule it from cron, Task Scheduler or CI — there is no built-in daemon.

## Running on a schedule

[`docs/scheduling.md`](scheduling.md) has ready recipes for cron, Windows Task Scheduler, launchd and GitHub Actions, using `consilium audit --since <ref>` with `--deadline` and `--max-cost`. Runnable wrappers live in [`examples/consilium-audit.sh`](../examples/consilium-audit.sh), [`examples/consilium-audit.ps1`](../examples/consilium-audit.ps1) and [`examples/consilium-audit-nightly.yml`](../examples/consilium-audit-nightly.yml). The workflow example is deliberately outside `.github/workflows/`, so nothing runs automatically in this repository.


## Presets

| Preset | Experts | Behaviour |
| --- | --- | --- |
| `fast` | arch, sec | 3 min expert timeout, no retries |
| `deep` | all four | doubled timeouts, retries enabled |
| `security` | sec, arch, ba | security-focused review |
| `review` | arch, sec, ux | code review |
| `free` | all four | for a free-model bootstrap |

Custom presets live in `consilium.config.json` and merge over the built-ins:

```json
{
  "presets": {
    "docs": { "description": "Documentation review", "experts": ["arch", "ba"] }
  }
}
```

`consilium presets` lists the merged set (`--json` for scripts); `--preset docs` works in the CLI, MCP `consilium_run` and the V2 plugin. A custom preset can override a built-in name; its fields replace the built-in ones.


## Context pack (`--context auto`)

Experts normally see only the task and the diff. `--context auto` adds the changed files, project rules, related tests and recent commits:

```bash
consilium --context auto --diff "Review the current changes"
```

Priority and budget: rules → changed files → related tests → commits; 48k chars total, 12k per file, 20 files. Binary, lock and generated files are skipped; every section is wrapped in `<untrusted-*>` markers so repo text cannot masquerade as instructions. `--context off` (default) keeps the old behavior.

## How it works

For every expert and the chair, Consilium spawns:

```text
opencode run --standalone --format json [--auto] [--agent=NAME] [--model=provider/model]
```

The prompt goes to the child's **stdin** (UTF-8), so arbitrary task text is safe and never hits shell or command-line limits. NDJSON events are decoded incrementally (`text`, `step_finish` usage/cost, `error` with `type`/`status`/`retryAfterMs`). The model is always passed as `--model`, so behavior is identical on V1 and V2 where `--agent` does not apply the configured model. Exit codes, stderr tails and structured errors become typed `errorCode`s (`RATE_LIMITED`, `MODEL_UNAVAILABLE`, `AGENT_NOT_FOUND`, …). If an agent name is missing, the call is retried once with the same model on the default agent — the run keeps working without persona agents. Read-only runs temporarily add a project `.opencode/opencode.json` layer with deny permissions; isolated runs execute the child with the cwd set to a managed worktree.




### Total execution deadline and model provenance

`--run-deadline <ms>` (`runDeadlineMs` in config/API, `run_deadline_ms` in MCP run/replay) starts counting at run entry and cancels OpenCode subprocesses when the total budget expires. Completed experts remain available, the chair is skipped or cancelled, and the result fails with `DEADLINE` and `metadata.runDeadline`. An expert-phase deadline cannot reset an expired total deadline. Cooperative shutdown, synchronous preparation, arbitrary plugin/hook code and file persistence can take additional time; this is not a hard OS-level wall-clock kill guarantee.

`metadata.modelAttempts` records dispatch order, phase, agent, retry index, requested model, duration, outcome and available usage for each attempted call. `observedModels` is populated only from assistant-message model identifiers emitted by OpenCode; absent telemetry stays unknown. The legacy `model` field is the requested model, not independently verified identity. The ledger does not prove what an upstream proxy actually executed. Budget-skipped calls are not provider attempts.


## Independent review through LV24 Agent Bus

The optional `relay-review` command sends **only the explicitly selected text file** through the installed LV24-RDC relay MCP stdio helper. There is no automatic upload of council prompts, repository files, findings, or artifacts. It refuses `localOnly` (including a configured local-only policy). Review the file before sending: secret redaction is best-effort, not a confidentiality guarantee.

```powershell
node bin/cli.js relay-review --relay-command "C:\path\to\lv24-relay-mcp.cmd" --relay-reviewer local:codex --task-file review.txt --run-deadline 120000
```

Use the absolute path of the trusted installed helper (on POSIX, the executable `lv24-relay-mcp`). Alternatively specify a trusted absolute Node executable with repeated `--relay-arg` values for the device-agent CLI script and `relay-mcp`. The helper must have access to the running, enrolled device-agent. Consilium does not acquire or store gateway credentials.

The command creates a short-lived thread (six turns), posts a `review` request from `local:consilium`, polls for a `review` or `result` addressed back to that label, and accepts only the requested reviewer label and matching `replyTo` ID. It attempts to close the thread even on failure. A returned JSON result includes thread/request/reply IDs, the review text, status and cleanup status. Noncompleted review or unconfirmed cleanup exits nonzero. On an ambiguous transport failure, a thread may remain until TTL; check the Agent Bus monitor rather than replaying writes automatically.

The receiving agent must already be running or be separately dispatched, read the thread and reply with the exact request message ID. This command does not start remote models or execute instructions in replies. Participant labels are routing labels, not cryptographic proof of agent identity. Gateway authentication, account isolation and redaction are provided by LV24-RDC. The helper starts a fresh bounded stdio process for each RPC; polling is bounded by the configured deadline, with a separate five-second cleanup allowance.


## Evidence graph and skeptical review

With findings enabled, `metadata.evidenceGraph` (schema version 1) preserves distinct assertions and source provenance instead of treating fuzzy claim matching as evidence. Exact category/file/claim keys (SHA-256) identify claim nodes; source/ assertion/objection IDs are scoped to one run. Rejections link only when the exact claim wording identifies a single candidate; ambiguous and unmatched rejections remain explicit. Failed or unparsable responses are excluded. The graph reflects final available expert responses and the chair, not the full earlier debate transcript. Bounded collection reserves one chair source slot; graph truncation indicates graph-level limits, while the existing findings parser also limits each response to 50 findings and 50 rejected positions.

`evidenceStatus` is absent, reported, or literal-task-match (a whitespace-normalized quotation of at least 24 characters occurring in the task). The latter is not verification of the cited file, the semantics of the evidence, or the conclusion. Expert-role counts are not independent votes. The existing findings gate and merge behavior are unchanged.

```bash
consilium --findings --read-only --skeptic-model ollama/qwen "Review the authorization logic"
```

The optional skeptical phase is available as `skepticModel` in explicitly trusted configuration/library options, `--skeptic-model` in CLI, and `skeptic_model` in MCP consilium_run. It requires findings and read-only; it disallows raw OpenCode arguments and auto-approval. Untrusted project configuration cannot opt in implicitly. In localOnly mode its model must be local. It uses a separate call to the general agent with no requested session continuation, retry or model fallback, sharing the run deadline and cost tracker. An expert-phase deadline does not cover this additional phase; use the total run deadline for that.

The skeptic receives up to 20 severity-prioritized claims, at most four assertions and three objections per claim, and a bounded task excerpt. It produces advisory supported/challenged/insufficient assessments with claim IDs, reasons, and assertion references. Unknown references, duplicates and malformed assessments are not accepted; missing and omitted claims are explicit. The chair receives this report as untrusted data and may disagree. Failure or budget skips are visible in metadata.skeptic, not automatically treated as confirmation, rejection or a hard gate. A different requested model does not establish independent evidence or prove what an upstream proxy executed. The benchmark disables this optional phase to preserve its fixed topology. Existing replay artifacts do not automatically restore the skeptic model; opt in explicitly in trusted config if desired.


## Independent final-review judge

```bash
consilium --findings --read-only --skeptic-model ollama/qwen --judge-model ollama/other-model --run-deadline 180000 "Review authorization logic"
```

The optional `judgeModel` (CLI `--judge-model`, MCP `judge_model`, trusted config or library options) executes after the chair, using the final claim-evidence graph, task excerpt, chair answer and available skeptic assessments. It shares the run deadline and cost tracker; no requested session continuation, retry or fallback is used. It requires findings and read-only and disallows raw OpenCode args and auto-approval. Untrusted project configuration cannot opt in automatically. Local-only applies to the judge too. Use installed explicit model IDs; the example is illustrative.

The result includes `metadata.judge` with exact structural dispositions (chair reported, explicitly objected, ambiguous objection), bounded claim assessments and recommendation `accept`, `revise` or `unresolved`. Exact wording is not semantic coverage: the judge considers paraphrases and justified rejections. Assessment IDs must refer to the supplied claims and assertions. Missing, duplicate, malformed and foreign references cannot count as validated assessments. Truncated input or incomplete coverage prevents an accept recommendation; no claims is skipped rather than automatically accepted.

The recommendation is advisory: the original chair answer remains intact, a nonaccept recommendation is visible in the result text, and policy gates are unchanged. A total deadline reached during judging marks the overall run unsuccessful without discarding the already-completed chair answer. There is no automatic revision loop yet. A separate requested judge model is not independent proof, and provider identity remains telemetry-based. The fixed-topology benchmark disables both judge and skeptic. Replay does not automatically restore either model.


## Bounded revision loop

Enable with `--revision-rounds 1` (or 2), `revisionRounds` in trusted config/API, or `revision_rounds` in MCP consilium_run. Zero disables it by default. Requires the explicit judge model, findings and read-only safety controls. It runs only on a judge recommendation of revise. The chair receives the previous answer and bounded review evidence as untrusted data; each candidate receives a separate judge check. Revision and rejudge use no requested session continuation, retry or fallback, share the total deadline and cost tracker, and are included in usage/provenance.

A candidate replaces the original only if the repeat judge recommends accept, every original exact claim ID is still represented, the initial graph was not truncated, and budget/deadline/cancellation allow promotion. This deliberately conservative check can reject valid paraphrases or deletion of unsupported chair-only claims; it is not semantic proof. The original remains selected on failure, budget exhaustion, deadline, unresolved assessment or exhausted iterations. The original answer, graph, judge report and candidate history are preserved in redacted metadata.revision (selectedRound 0 means the original). The selected answer has its own metadata.judge and evidence graph. Existing gates remain unchanged. The original three-arm benchmark disables revision; the opt-in five-arm adversarial benchmark enables one attempt in its revision arm. Replay does not restore this opt-in automatically.

### Evidence reports

The autonomous HTML report now includes a collapsible argument graph when `metadata.evidenceGraph` is present: claims, assertion-to-source relationships, requested/observed models, evidence status, exact objections, ambiguous and unresolved objections, excluded responses and truncation warnings. Skeptic and judge assessments are displayed alongside revision history (original answer and each candidate, selected round and missing original claim IDs). It uses no scripts or external resources, escapes displayed strings and bounds the archived projection. It is an audit view, not a proof of correctness. Older reports without these metadata fields retain the previous layout. Raw artifacts and JSON remain the authoritative source for full text and attempt history.


## Offline Model Intelligence Registry

`models --intelligence <benchmark.json>` builds a versioned evidence registry from explicitly supplied fixed-model benchmark reports (schemas 1 and 2). Repeat the flag for up to 16 reports. The command does not download catalogs, probe endpoints, execute models or change the configured council.

```bash
consilium models --intelligence benchmark-qwen.json --intelligence benchmark-glm.json --json > model-intelligence.json
consilium models --intelligence benchmark-qwen.json --local --reliability
```

Profiles use the exact requested provider/model/variant ID. Each study retains its corpus, plan, runtime and evidence hashes, schema version, completion status and separate topology statistics. Quality metrics are recomputed from validated paired rows; reported summary fields are not used. Missing denominators produce null, rather than a fictitious zero quality score. Errors and skips remain in planned counts. The registry also exposes known token/cost totals and their completeness, phase-level operational outcomes, and counts of matching, mismatching and unknown model identity telemetry. A missing variant identifier is unknown; neither matching telemetry nor a runtime-reported flag proves the actual model weights. Injected test runs and absent runtime metadata are explicitly marked. Identical projected evidence (including reordered copies of the rows) is deduplicated; different studies remain separate, not automatically pooled.

The optional reliability table is the existing project-local operational history, not a measure of reasoning quality. The local filter checks requested provider labels only, not the physical location of inference. The command rejects catalog/probe/verify options in intelligence mode. Inputs must be explicit regular JSON files, at most 32 MiB each and 64 MiB total. Plan/runtime hashes are checked against the supplied objects, but the registry does not authenticate the benchmark or prove that independent trials occurred. Review source files and do not import untrusted reports as production routing policy.

The JSON output is an offline snapshot intended for later adaptive routing. No automatic model selection, persistent registry mutation, competency ranking across different corpora, or implicit import is enabled yet.


## Advisory Adaptive Router

Use the offline registry with an explicit JSON routing policy:

```bash
consilium models --intelligence benchmark-qwen.json --intelligence benchmark-glm.json --route-policy routing-policy.json --local-only --json
```

Example policy (replace the placeholder with the actual 64-character corpus SHA-256 from the registry; choose installed model IDs):

```json
{
  "corpusHash": "<actual corpus SHA-256>",
  "arm": "council",
  "allowedModels": ["ollama/qwen", "ollama/glm"],
  "objective": "cost",
  "minRecall": 0.8,
  "minPrecision": 0.8,
  "minFixtures": 4,
  "maxCostPerCell": 0.05,
  "maxLatencyMs": 120000,
  "localOnly": true,
  "allowUnknownIdentity": false
}
```

The objectives are quality (worst-study F1), cost, latency or tokens (minimize worst observed per-cell resource use, with quality as a tie-breaker). Resource objectives require explicit minimum recall and precision. Optional maxTokensPerCell limits observed tokens. Every comparable study of a candidate must satisfy the policy: the router rejects incomplete arms, missing attempts, missing requested model IDs, identity mismatches, undefined quality, and insufficient distinct fixtures (four by default, not four repeats of one fixture). Unknown observed identity is excluded unless explicitly allowed; that opt-in does not permit mismatches. Missing cost/token telemetry excludes candidates when the corresponding resource is constrained or optimized.

A comparisonHash identifies a cohort with identical corpus, schema, runtime hash and plan settings except the requested model. When multiple cohorts exist the router abstains until the policy explicitly selects one of the returned comparisonHashes. This intentionally conservative rule can exclude valid experiments whose explicit configuration fingerprints differ. Test/injected and unknown runtime records are not eligible. The comparison is conditional on the supplied data; runtime reports and hashes do not authenticate the evidence. Repeated studies are not pooled or cherry-picked: all included studies must pass, and conservative worst observed metrics are reported. This is not a statistical confidence bound.

The decision lists the selected model, evidence IDs, reasons for excluded candidates and comparison cohort. A recommendation exits 0; ambiguity or no eligible model exits 1. CLI --local or --local-only can tighten the policy, never relax it; provider labels do not establish network isolation. The explicit allowedModels list is a candidate allowlist, not a live availability check. The router does not read historical operational reliability into its quality score or infer task complexity automatically; the caller explicitly selects the relevant corpus and topology. It does not execute, switch, or install models, change configuration, or substitute a fallback. Observed resource maxima do not guarantee future budget or latency. Actual execution must still enforce the runtime's independent safety and budget controls.


## Advisory Expert Selection Engine

The offline expert planner combines the existing keyword relevance heuristic with evidence-constrained routing for each role. It does not modify the existing smartExperts algorithm or the run configuration. Supply benchmark reports, an explicit policy and a local task file:

```bash
consilium models --intelligence architecture.json --intelligence security.json --expert-policy roster.json --task-file task.txt --local-only --json
```

The policy has a roles array of 2–6 unique entries, each with role (agent name), kind (expert or chair), required (defaults to true), and routing (a routing policy as above, with arm single-agent, objective quality, at most six allowed models). Exactly one chair and at least one expert must be required. Optional experts must have a known relevance lexicon (arch, ux, ba, sec, generic); they are considered only on positive keyword matches in the task. Required roles are never silently dropped. Each role may select its own corpus and comparison cohort; selecting a corpus is an explicit user's judgement, not learned specialization.

Additional policy fields: maxExperts (1–5, excluding the chair), minDistinctModels (counts distinct requested provider/model IDs without #variant), minDistinctFamilies (default zero), families (explicit model-ID to family-label map; all allowed models must have a label if family diversity is required), localOnly, maxEstimatedCost (USD), maxEstimatedTokens. The CLI's local flags can only tighten localOnly; per-role local restrictions remain effective.

The bounded exhaustive assignment search considers eligible models and optional skips jointly. It enforces all required roles, maximum experts, diversity minima and optional summed worst observed per-cell resource limits. Among feasible rosters it maximizes optional keyword relevance, then sum of conservative role F1 values, distinct base model IDs, declared families, and lower known cost, with deterministic tie breaking. Missing telemetry cannot satisfy a resource limit. No feasible roster returns exit 1 and no partial assignments. The JSON includes role assessments, routing evidence IDs, selected assignments, omitted roles, search nodes and estimated resources.

Single-agent benchmark quality is a proxy for competence on a chosen corpus, not directly measured role or chair performance. Model names and declared families do not establish independence; variants of one base ID count as one for base diversity. Summing single-agent maxima is an advisory resource proxy, not a forecast of council prompts, debate, reviewer phases or actual expenditure. No actual model execution, automatic configuration changes, installation, provider availability check or fallback is performed.


## Adaptive Deliberation

Opt in with `--adaptive-deliberation` (or `adaptiveDeliberation: true` in trusted configuration / RunOptions, `adaptive_deliberation` in MCP consilium_run). Requires findings and read-only; rejects arbitrary OpenCode arguments and auto-approval. Untrusted project configuration cannot opt in automatically. Use `--no-adaptive-deliberation` to disable a trusted configured mode.

```bash
consilium --adaptive-deliberation --rounds 2 --findings --read-only --skeptic-model ollama/qwen --judge-model ollama/other-model --run-deadline 180000 "Review this code"
```

The existing rounds setting remains the upper bound: one by default, two when explicitly requested. The first expert round and chair are still the base topology. The second round is skipped only when every reported claim is low/info severity, has literal-task-match evidence from at least two distinct expert roles, no objection or incomplete evidence is reported, and at least one claim exists. Missing or malformed structured output, empty claims, medium/high/critical severity, unmatched evidence and objections are escalation signals. This is a conservative heuristic, not a proof of correctness or independence; a literal quote can be irrelevant or misleading. The stricter completeness check is used only for adaptive decisions and does not change legacy findings parsing.

If a debate runs, the engine compares risk indicators and exact claim IDs and records improved/unchanged/changed/regressed progress. It does not exceed the existing two-round cap. If original claim IDs disappear, retain the first-round positions for synthesis, preserve both graphs in metadata, and keep combined per-expert usage. This can reject legitimate corrections or paraphrases and can omit new candidate claims from the selected synthesis; inspect the candidate graph. Failed second-round calls are visible in attempt provenance and the incomplete-debate signal.

Only explicitly configured reviewer models can be requested. The skeptic is conditional on remaining evidence risks; the judge also considers exact chair coverage, attempted skeptical review, and explicit revision settings. If no claim is available, a reviewer may be skipped even when uncertainty remains. An adaptive skip is not acceptance. The metadata.deliberation report records round limit, performed/skipped/blocked debate, initial and final expert signals, progress, retained original claims and reviewer decisions. Existing policy gates and the meaning of operational run success are unchanged. `requested` is a review decision, not a guarantee of successful model execution; consult the corresponding reviewer report and modelAttempts.

Optional phases check the shared total deadline, cancellation, and reported cost before dispatching. With a configured cost limit, optional phases abstain at the limit or when previous attempt cost is unknown. The existing per-attempt budget guard still applies; in-flight calls can overshoot and missing/late telemetry prevents a hard cost guarantee. The base chair follows the existing budget/deadline rules. No third debate round or unconfigured review model is inferred. Fixed-topology benchmarks explicitly disable adaptive mode; replay does not restore this opt-in automatically.
