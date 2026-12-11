# CPU-only autonomy, recovery and endurance qualification

Scope: operator requested continuation without using the GPU. This package uses synthetic callbacks, deterministic tool-call fixtures and an actual Node HTTP fixture in an isolated copy of the built distribution. No new LLM inference, GPU sampling for the drill, cloud requests, external execution, production model or foreign process mutation. Real model/host autonomy, multi-hour inference soak and physical cluster gates remain open.

## W31/W32 integration

The new test/w31-cpu-integration.test.mjs drives the native qualification gate with deterministic status/council/stop replies and exact arguments. It opens a real MCP CLI subprocess and registers the actual Native plugin adapter. A private copy of dist redirects only the owned model launch to a Node HTTP fixture; its inert GGUF header is never used for inference. The fixture accepts only its randomly generated API key, expected local alias, zero GPU layers and device none. The router's ownership transitions use a real cooperating lease but no router process. Actual council execution uses the ordinary resident Expert and Chair roles, HTTP provider stream parsing, real Windows Job or POSIX watchdog, launch journal and idempotent operation ledger.

Observed on Windows and WSL: one fixture launch, two completion requests, exact task result 5, correlated handoff, terminal launch evidence, released lease and closed listener. Replay from MCP with an explicit correlation ID, then from Native without the ID, returns only a receipt. A changed task under the bound ID is refused; a corrupt terminal receipt blocks subsequent MCP execution. Counters stay at one launch and two requests. No actual OpenCode executable or real routing model is used in this new test, so this is not a substitute for W31 live autonomy.

The qualification parser shares the bounded duplicate-key JSON validation used by MCP. Non-200 provider replies, oversized bodies and legacy function history fail before handoff. New loopback tests reject repeated decoded keys and a tool delta concealed behind duplicate keys, in both JSON and SSE. No provider-specific live parity claim.

## W34 recovery

Resident close aborts queued or active work; a late response after cancellation cannot become a completed call. The supervisor independently derives the configuration and case hashes from the exact per-attempt invocation. It checks matching persisted intent/terminal and request identities, not merely mutually consistent supplied hashes. A substituted configuration with consistent forged receipt files and changed job identity both fail closed. Existing zero-job recovery, no-replay, occupied-port refusal and crash cleanup tests retained. The WSL real POSIX synthetic self-terminating owned server recovers before accepting any job. Windows and WSL are not macOS qualification.

## W39 bounded synthetic endurance

Reproduce: node scripts/soak-synthetic-service.mjs --execute. Without the flag it prints only the plan. The drill uses 32 fresh loopback service generations of 16 jobs, four concurrent clients per wave, one active callback at a time, fixed 50 ms delay and 90-second overall budget. In every fourth generation two predefined jobs return unconfirmed with positive cleanup proof. No replay. A rejected wrong key and duplicate request are checked in every generation; no task text, answer or service key is persisted. Fresh ports only.

Observed Windows run:

| Metric | Observation |
|---|---:|
| Planned/attempted | 512/512 |
| Correctly completed | 496 |
| Expected unconfirmed | 16/16 |
| Unexpected failures | 0 |
| Generations reaching job-limit | 32/32 |
| Wrong-key refusals | 32/32 |
| Duplicate refusals | 32/32 |
| Closed listeners | 32/32 |
| Maximum active callbacks | 1 |
| Elapsed | 31,292 ms |
| Nearest-rank client wall p50/p95 | 134/247 ms |
| Process RSS before/after | 68,112,384 / 86,396,928 bytes |

The RSS snapshots include test/evidence accumulation and garbage collection effects; no leak-freedom claim follows from them. The 31-second drill exercises repeated lifecycle and deliberate failure handling, not a long-duration production capacity or LLM latency test.

Raw evidence: D:/TEMP/consilium-cpu-soak-3tmNn5/result.json.
SHA-256: b6ac35a5be930fe11b6ee032fa6ef2c154fad1b50652374d8902183f8e178e94.

## Local verification and limitations

Targeted Windows integration/provider/cancellation suite 48/48; supervisor/integration 6 passed, one POSIX-only skip. First WSL run collided with Windows clean/build of shared dist (four missing-module test failures); isolated rerun after build finished passed 54/54, including actual POSIX supervisor and MCP integration. Node module graph: 266 modules, 1140 unique edges, zero cycles or forbidden layer edges. No new independent safety audit, no proof of adversarial whole-directory rollback protection and no arbitrary descendant sandbox guarantee. Hosted final-SHA CI, external independent review/custody and live inference still required.

## W31 next live smoke cases (prospective, no inference)

The existing arithmetic-legacy smoke remains the historical default; do not repeat its completed operation or remove its durable ledger. Three distinct fixed synthetic tasks are preregistered in scripts/native-qualification.mjs: record-selection-v1 (record ID selection), dependency-order-v1 (unique dependency order), literal-transform-v1 (ASCII transformation). These are intentionally small public diagnostic cases, not blind holdout tasks or a broad benchmark.

The operator must explicitly select one of these cases with the existing autonomous execution flag:

    node scripts/smoke-native-opencode.mjs <absolute-opencode-executable> <absolute-managed-manifest> --router-manifest <absolute-router-manifest> --autonomous-execute --case record-selection-v1

Use the same command with dependency-order-v1 and literal-transform-v1, sequentially only, following hardware and shared lease admission. The current authorization is CPU-only; do not execute these commands until separate GPU authorization. Use the existing approved manifests and budgets; do not reclaim a retained lease, retry ambiguous execution, bypass the durable operation ledger, or change the case suite after seeing live results. Stop on resource, ownership or cleanup failure. Preserve negative receipts. No arbitrary task or answer may be supplied through the new flag.

For new cases, the gate requires exact trimmed answer in the correlated council result and final stop, plus the exact case task hash, one status call, one managed execution call, prior router cleanup, one council launch/two phases, journal correlation, router readmission, natural host exit, port closure and lease release. No thresholds or safety checks are relaxed. Evidence records case ID, task hash and frozen suite hash without writing the task or answer into the public evidence report. Tests exercise the case matrix with synthetic provider responses and the existing CPU-only integration remains an arithmetic fixture; none are new real OpenCode/model execution. The legacy arithmetic case retains its previously declared accepted council formats.

For W34, macOS run 48610263789 failed with ECONNRESET while observing a terminating listener after killing a synthetic coordinator (1117 pass, 1 fail, 8 skips). The fixture now treats reset/timeout as inconclusive, retries at most five times, and only returns false on ECONNREFUSED. Repeated uncertainty fails the test rather than counting as closure. Existing production confirmLoopbackClosed behavior is unchanged; the test changes do not establish physical macOS inference or arbitrary process-tree attestation.

Frozen diagnostic suite SHA-256: ee335c161fb42a1eb148e53ead55ebba49afab399abe5de7b6948d5afb080dc4. WSL targeted W31/W34: 41/41 passed. This records local synthetic diagnostics, not model performance.

### Prospective W31 negative-evidence diagnostics

On the pinned df9cbc1 candidate, record-selection-v1 and literal-transform-v1 passed real OpenCode/Gemma/Bonsai autonomous execution. dependency-order-v1 was rejected at the council answer check, despite both phases completing and resources being released. The public receipt did not retain model text, so the exact reason for the mismatch cannot be reconstructed from that receipt. Preserve the original failure without replay or changing the frozen case suite.

Future receipts add a finite answer-shape diagnostic category for council and final router output (exact, legacy-accepted, empty, missing, case-only, whitespace-only, markdown-wrapper, other, unexpected-finish). These are diagnostic only; none relax the exact scoring rules. A structurally valid but rejected result can expose an observed launch ID for read-only cleanup verification, separate from a successfully correlated council or full three-launch qualification. No answer content, substrings or low-entropy answer hash is published. A mismatch never authorizes the next inference. New changes are developed in an isolated worktree while the pinned multi-generation W39 campaign runs; do not change its source or dist.

## W39 multi-generation endurance evidence verification

The operator-started two-hour campaign uses the pinned df9cbc1 candidate and the existing 12-job live service drill. Two pre-admission failures in the reduced Windows environment are retained. NVIDIA telemetry requires Windows ProgramFiles variables; the corrected external runner adds those system variables and measures resources in its own reduced environment. It does not change reserve thresholds or retry accepted work.

The read-only verifier checks the externally retained plan SHA-256, the manifest digest, exact service-receipt and stdout hashes, contiguous generation numbers, unique request/run IDs, status and authentication/duplicate refusal, the corresponding council intent/terminal/event journal (one server and twelve worker starts per generation), cleanup, duration and recomputed nearest-rank latency. It never acquires or clears a lease or invokes a model. Use an absolute directory and the retained plan digest:

    node scripts/verify-w39-endurance.mjs <absolute-campaign-directory> <pinned-plan-sha256> --allow-incomplete

Omit the last flag to require a complete successful terminal campaign. Prefix inspection deliberately ignores the active generation's mutable log and only credits committed generation receipts; a failed or unfinished campaign cannot be reported as completed. A concurrently published receipt can make a snapshot fail verification, which is not permission to restart work. The first-party evidence correlates recorded data; it is not independent execution attestation, continuous model residency, model accuracy or general production capacity. The source and dist of the executing pinned master remain untouched during the soak. Six synthetic verifier tests pass; the live prefix has been verified separately. Keep external evidence paths local or review privacy before sharing.

## W31 prospective three-case suite

On 2026-12-11, read-only review of the three original receipts confirmed two passes. The `dependency-order-v1` receipt records `request-validation / invalid-council-result` and `answerCorrect=false` with the other council checks true. Host cleanup, both listener closures and absent lease were recorded. Successful host completion and full journal correlation were absent from the failed receipt. The missing model answer leaves the cause of the mismatch unresolved. Future receipts can distinguish wrong task sets, wrong order and formatting mismatches without retaining answer text.

The prospective suite is separately pinned at SHA-256 `ef0f356a0412c7152e5b1bdd41f54ddd8a3f1dee6bd96f5b56ce044b6ec5b8da`. It covers constrained selection with a tie-break (`filter-tiebreak-v2`), composition of literal operations (`ordered-composition-v2`) and ordered work with independent branches (`independent-branches-v2`). For each case, require the exact correlated task, one status tool call, one managed execution call, expected two council roles, exact council and router answers, natural host exit, correlated journals, closed ports, and released lease. All three must pass individually.

The CPU gate tests run each new case against prepared provider frames, including a rejected wrong task, council answer and final answer. The live smoke uses `--case <id>` with the existing explicit `--autonomous-execute` command. Run the new cases individually only after the owner authorizes the campaign and device admission and lease state are confirmed.
