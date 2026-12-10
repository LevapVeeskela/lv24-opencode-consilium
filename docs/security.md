# Security and safe runs

Documentation split from the v1.14.0 README (2026-11-27). Commands, flags and defaults are preserved; the landing page is [../README.md](../README.md).

## Read-only and isolated runs

Review tasks should not be able to modify the repository. `--read-only` restricts every expert and the chair to `read`, `glob` and `grep`; `write`, `edit`, `patch`, `shell`, `webfetch`, `websearch`, `subagent`, `question`, MCP tools and external-directory access are denied. `.env` files stay unreadable (`.env.example` is allowed).

```bash
consilium --read-only "Review the authentication design"
consilium audit --since origin/main --fail-on high   # audit is read-only by default
consilium audit --since origin/main --allow-write   # explicit opt-out
```

The restriction is enforced through a temporary `.opencode/opencode.json` layer, which OpenCode loads after the direct project config. Consilium takes a lock, backs up an existing layer, merges V2 `agents.<name>.permissions` and V1 `agent.<name>.tools`, and restores the original bytes in `finally` (including cancellation). A stale lock is recovered on the next run; an unreadable layer or an existing `.opencode/opencode.jsonc` fails closed instead of silently running without enforcement. With `--isolate --read-only`, the `.jsonc` check runs before any worktree or agent and exits `2`; rename it to `.opencode/opencode.json` or use `--allow-write`. While a read-only run is active, other interactive OpenCode sessions in the same project see the temporary restrictions.

`--isolate` creates a managed git worktree per agent under `.consilium/worktrees`, based on HEAD plus tracked working-tree changes (`git stash create`). Untracked files are not copied. With `--read-only`, the deny overlay is applied inside each worktree; the main project is never used as the agent cwd. Worktrees are removed after every call (success, error or cancellation), and a conservative stale cleanup handles crashed runs. A non-git project fails before any model call.

Both flags are recorded in `metadata.safety` (`readOnly`, `isolate`) and in the run artifacts. The GitHub Action enables `read-only` by default and exposes `read-only: false` for opt-out.


## Local-only model selection

`--local-only` / `localOnly: true` requires explicit `provider/model` references from the local-provider allowlist for every configured expert, chair and fallback, including run-time overrides. The execution boundary checks the effective model again before starting OpenCode. Arbitrary `opencodeArgs` are rejected in this mode because they can override the model or attach another server. New run artifacts preserve the local-only flag for replay; replay never relaxes an existing local-only policy. MCP calls cannot downgrade a configured local-only policy.

Local-only also requires standalone OpenCode and checks known OpenCode configuration layers before the version probe and again before each agent spawn. Explicit endpoints under local providers (V1 `provider/options`, V2 `providers/settings`, and model overrides) must be HTTP(S) loopback URLs (`127.0.0.1`, `::1`, `localhost`); unresolved endpoint templates, proxy environment variables and remote `OLLAMA_HOST` are rejected. Project/ancestor, user, managed, explicit and environment-supplied config layers are inspected conservatively, even when a later layer would override a rejected value.

This is **static configuration validation, not network isolation**. Missing endpoint fields, provider packages, local forwarding services, DNS, remote configuration discovery, plugins, MCP, subagents and other network-capable tools remain outside this guarantee. For confidential code, independently verify the effective runtime and enforce OS/container egress restrictions. Older artifacts without the local-only flag must be replayed with an explicitly trusted local-only config.

## Security

- Task text is never interpolated into a shell command — it is passed via stdin.
- Agent names and model IDs are validated before use.
- **Project config is untrusted by default.** A repo's `consilium.config.json` may define models, experts, prompts and presets, but process/path keys — `opencodePath`, `opencodeArgs`, `autoApprove`, `cwd`, `opencodeConfigPath`, string `output.file`, `reportFile`, string `artifacts` — are ignored with a warning. Pass the file explicitly with `-c` to trust it.
- **Read-only runs** write a temporary `.opencode/opencode.json` layer with deny permissions, hold `.consilium/read-only.lock`, and restore the original bytes on success, error, cancellation and `process.exit`. Invalid JSON, an existing `.opencode/opencode.jsonc`, or a symlinked layer fails closed. Other interactive sessions in the same project see the temporary restrictions while the run is active.
- **`--isolate`** creates a managed git worktree per agent under `.consilium/worktrees`, includes tracked uncommitted changes, does not copy untracked files, and removes the worktree after the call; read-only rules are applied inside each worktree. A conservative stale cleanup handles crashed runs.
- **Windows:** `.cmd`/`.bat` shims run through `cmd.exe` only after every argument passes a strict allowlist (no quotes, `%`, `!`, `^`, `&`, `|`, `<`, `>`, whitespace); `.exe` and POSIX binaries are spawned directly.
- **MCP:** `tools/call` requires an `id`, the queue is capped at 16, `output_file` and artifact paths are confined to the workspace, and `consilium_init_free` writes `.bak` files and requires `confirm: true` together with `force`.
- `autoApprove` (auto-approve permissions) is **off** by default; never enable it for untrusted prompts or tools.
- `--standalone` isolates the child server; no port takeover.
- Results are redacted before public output: token prefixes, PEM private keys, JWTs and quoted JSON secret fields are masked in stdout/JSON, `-o`, PR/HTML/SARIF/Jira/Linear reports, MCP and plugin results. Model outputs and error messages are also redacted before lifecycle hooks and progress events receive copies. Trusted application callbacks and configuration are not a security sandbox; the original task still goes to the configured model. Artifacts additionally mask `key=value` assignments. Redaction is pattern-based and cannot catch every secret. `.consilium/.gitignore` is created automatically, so runs are not committed by accident.
- **What leaves your machine.** The task, the diff and (with `--context auto`) file contents are sent to the model providers configured in OpenCode. Free and stealth/alpha models may log or train on prompts under terms Consilium does not control; use `--local-only` together with verified local endpoints and independent network restrictions for code that must not leave the machine.
- **Read-only is enforced by OpenCode, not by Consilium.** Consilium writes the deny rules and OpenCode applies them. On OpenCode V1 the fallback disables `write`, `edit`, `patch`, `bash`, `webfetch` and `task` only, and the `.env` rule covers the `read` tool. The test suite uses a fake OpenCode binary, so check the restrictions on your OpenCode version before relying on them.
- **The project `opencode.json` is loaded by OpenCode itself.** For read-only runs without explicit project-config trust, the preflight rejects unreadable or malformed project/ancestor configuration files, nonempty `mcp`, `plugin(s)`, `provider(s)` and `tool(s)` sections, and nonempty project `.opencode/plugin(s)` or `tool(s)` directories. Trusted runs retain the warning behavior. Review the configuration and executable extensions before explicitly trusting it with `-c`. This is not a sandbox; global extensions, other discovery paths and concurrent filesystem changes still require independent isolation.
- API keys are never printed or written by Consilium; `doctor` only checks whether expected environment variables are present, and OpenCode handles auth.
- `doctor` warns about missing keys and risky configuration.



### Managed runtime evidence and lease trust boundary (W28)

Stable bounded file reads check regular-file type, identity and metadata;
POSIX opens use no-follow/nonblocking flags. Lease release checks original
identity and content, journal appends check original identity, and API
reservation receipts correlate the synced descriptor with its named file.
These checks do not provide atomic conditional unlink or prevent hostile
changes to parent directories, rollback of evidence, hardlink aliases, or
malicious trusted binaries. Keep lease, ledger and manifest directories
private to the operator and use one stable device namespace across cooperating
processes. Native managed execution rejects concurrent execution within a
single host; it is not a distributed lock. Never automatically reclaim
ambiguous leases or replay unknown jobs.

### Managed worker and artifact boundaries

Managed council workers use owned Job Objects or POSIX watchdog groups, a bounded loopback channel with mutual HMAC authentication, fresh invocation keys and challenge-bound reports. Completion and queue advancement depend on verified cleanup, not only a direct child exit. Uncertain ownership is fail-closed. POSIX groups are not a security sandbox.

MCP canonical workspace confinement applies to the default and effective artifact roots and configured output paths. Artifact run.json uses a 1 MiB bound, with identifier-to-directory checks and bounded metadata updates. Replayed true read-only and isolation constraints remain sticky; MCP requests may tighten but cannot turn off configured true constraints or increase the configured cost ceiling. These checks assume an operator-controlled workspace and lease directory, not arbitrary concurrent hostile filesystem modification.

Durable managed operation records retain hashes and receipt metadata rather than task or answer text. Hashes are not encryption; low-entropy tasks may be guessable. Protect the ledger directory and do not reset incomplete records automatically.

### API budget initialization witness

An admitted API reservation now requires a durable policy-bound initialization witness beside the ledger. An initialized ledger that is missing or empty fails closed for both read and admission; a corrupt witness also denies dispatch. A valid nonempty legacy ledger is marked under its existing cooperative lease before a new admission or duplicate/quota response. This prevents accidental deletion/truncation-to-empty from silently granting a new budget. The witness is not a monotonic rollback-proof counter, does not detect all valid-prefix truncations, and does not defend against a same-user actor able to erase or restore both files. Existing unmarked ledgers must be migrated before relying on this protection. An operator must investigate missing or invalid evidence instead of resetting the ledger.

### API budget prefix checkpoint (schema 2)

The initialization witness now includes the count and SHA-256 of the canonical reservation-row prefix. Before admission, the ledger must preserve that entire prefix; valid shorter ledgers and modified valid rows are denied. A longer valid ledger after an interrupted reservation is conservatively counted in full and checkpointed under the existing budget lease before further admission. The new checkpoint is written exclusively to a sibling temporary file, fsynced, atomically replaced and read back before authorizing dispatch. Existing schema-1 witnesses and valid unmarked legacy ledgers migrate on reservation attempts, without refunding or granting a duplicate reservation. Read-only inspection does not migrate files. No directory-entry power-loss guarantee; the operator-controlled directory remains a prerequisite. Coordinated rollback or removal of both ledger and checkpoint cannot be detected by this mechanism. Older software that does not understand schema 2 must fail closed rather than reset the witness.

### Strict protocol boundaries and terminal evidence

MCP stdio requires valid JSON-RPC 2.0 envelopes, non-null string or safe-integer request IDs and newline-delimited UTF-8. Duplicate pending identities across control and tool methods are refused without answering the original identity; invalid notification envelopes cannot cancel work. Duplicate decoded JSON keys, excessive nesting, malformed UTF-8, oversized frames and unfinished EOF frames fail closed. The shared strict JSON parser also guards the authenticated service and worker message bodies. This is input validation, not a sandbox or transport encryption.

The foreground service publishes a completed answer only when the worker callback explicitly reports cleanupConfirmed=true. Missing cleanup proof stops the queue; a confirmed cleaned but failed worker can leave the service available. Service clients reject empty answers and inconsistent task counters. The cluster planner refuses contradictory duplicate device observations. No device idle claim follows solely from a missing lease.

Launch journals validate ownership modes and transition order and compare the prior serialized prefix before appending. A changed prefix or contradictory terminal fails closed. Operation ledger readers refuse surviving terminal receipts without the original intent and never recreate that intent to manufacture a replay. A completed result without affirmative execution is not returned as success. These checks assume an operator-controlled directory and do not provide atomic protection against arbitrary concurrent same-user filesystem mutation, coordinated whole-directory deletion, or rollback. The durability model still lacks a guarantee against directory-entry loss after power failure.

### Persisted evidence, atomic writes and ambiguous provider accounting

Strict duplicate-key JSON parsing now also covers persisted managed manifests, reservation and accounting files, leases, launch/council journals, operation receipts and artifacts. Accounting reads use bounded regular-file snapshots. Atomic sibling writes exclusively create unpredictable temporary files, fsync data before rename and avoid deleting a pre-existing colliding file. Dangling existing path objects fail closed rather than being treated as nonexistent future directories. These are cooperative trusted-directory protections, not a sandbox against malicious concurrent filesystem changes or a power-loss-proof directory transaction.

For known cumulative SSE usage fields, invalid values or decreases are refused. HTTP success followed by a transport/body failure retains the HTTP status so budgeted dispatch can block on missing correlated accounting. A failed accounting write likewise denies the answer and blocks further budget admissions when the marker is durably recorded. Previously admitted requests and real provider billing are outside that stop mechanism. An operator must resolve storage failures and investigate unknown usage rather than reset the budget.

### MCP serialized memory budgets and RDC page coverage

MCP bounds shared pending serialized input to 8 MiB, individual response frames to 4 MiB, buffered output to 8 MiB, and IDs to 256 UTF-8 bytes. A broken or saturated output closes admission and requests cancellation; it does not report truncated results as success. These are transport byte limits, not process memory or sandbox guarantees. RDC requires contiguous unfiltered event ranges and immutable terminal status across continuation pages. Thinking events are discarded locally. Contradictions or missing pages fail closed; an ambiguous remote stop retains uncertainty. Real physical gateway behavior remains subject to separate qualification.

API admission rechecks the budget stop marker after durable reservation/checkpoint publication. A stop observed during publication prevents new dispatch authority while retaining the charged reservation. The final check is not atomic with remote dispatch; previously granted authority and already in-flight requests are not revoked.

Reliability snapshots use bounded strict JSON reads and own-property model keys, so prototype names are ordinary data rather than inherited counters. Statistics remain advisory and best-effort; concurrent writers can lose updates. Artifact writes validate format version and size before allocation; explicit run.json reads correlate the artifact ID with its directory, and listing validates full records. Reserved DOS device names are escaped for expert markdown files. Existing operator-controlled directory assumptions remain.

Cluster inventory preserves a conservative observation timestamp rather than refreshing cached samples at receipt. Remote timestamps must be within the request interval plus five seconds clock-skew tolerance; admission rechecks identity and age. This is not authenticated hardware telemetry or a distributed memory reservation. Ambiguous external history receipts are excluded from advisory ranking via bounded strict JSON reads.

Artifact metadata annotation validates the existing v1 record and canonical directory identity before rewriting. New metadata and consensus values are normalized to JSON, bounded, and redacted, including structured credential fields; ordinary own keys such as __proto__ are preserved without prototype mutation. Newly saved artifact IDs reject DOS device names, trailing dots and IDs longer than 120 characters. These are compatibility and best-effort redaction controls, not comprehensive secret detection, transactional concurrency or protection against hostile parent-directory races. Legacy artifact reads are not retroactively migrated.

Gateway stdio does not normalize BOM or non-JSON Unicode whitespace before strict JSON parsing. Only text MCP tool content is accepted; incomplete frames, invalid UTF-8 and ambiguous JSON fail closed. These checks do not authenticate a gateway or independently attest remote execution.

MCP stdio observes writable close/finish/error and already-closed state, stops admission and requests active cancellation when output becomes unavailable. A shared limit of 32 pending requests applies regardless of control/tool arrival order, with a separate 16-tool cap and existing byte limits. Shutdown awaits the accepted control handlers and tool queue; a 15-second unconfirmed cleanup is an error rather than silent success. This detects observed stream closure, not arbitrary peer disappearance before the OS reports it, and does not attest descendant cleanup.

Operator-selected external registry/benchmark, model management (including inline operation), and inventory JSON inputs reject duplicate decoded keys and excessive nesting. External packet and result decoders apply the same strict parsing before correlation. File-based external dispatch and inventory inputs use the existing bounded stable regular-file reader, rejecting leaf symlinks and ordinary identity changes; trusted parent-directory assumption and UTF-8 BOM compatibility of that reader are unchanged. Other configuration formats and unrelated commands are not covered by this change.
