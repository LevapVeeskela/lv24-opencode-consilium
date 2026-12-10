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
