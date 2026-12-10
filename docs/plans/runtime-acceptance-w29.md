# W29: conservative service supervision and wider local qualification

Base W28 580daa2. Its hosted Linux job passed; macOS missed one immediate filesystem-watcher event, and Windows two tests exceeded the 30s launcher startup budget (one wrapper exited with pre-create cancellation code 72). These are observed qualification failures, not proof of a specific compiler-performance root cause.

## Changes

- Watcher integration tests now synchronize on observed real file writes (fs.watch has no ready event), retain bounded failure timeout and confirm a second distinct file still triggers after an exception. No production watcher semantics or test skips changed.
- Windows launcher emits strict compiling/compiled/ready/no-start markers. Cancellation before CreateProcessW emits no-start proof with code 72; only that exact terminal combination is accepted without a child-ready marker. Missing, malformed or killed wrapper evidence remains unconfirmed. Windows qualification startup budget is 90s within existing production manifest bounds, no relaxation of cleanup assertions.
- Model-manage CLI now uses the same bounded stable regular-file reader as managed tool manifests; the advertised --json alias is accepted with its internal JSON format field, while unrelated formats remain rejected.
- Explicit supervisedManagedService action is local-only, foreground, max 1–4 starts, bounded total deadline and delay. A replacement is allowed only after listener error or owned server loss before accepting any task, matching current receipt and persisted intent/terminal record (run/lease IDs, hashes, ports, service counters), confirmed owned-process cleanup, released lease and closed ports. New admission still occurs normally. No automatic replay, PID-based kill, lease reclamation, restart after accepted jobs, or restart on clean idle/operator stop. Missing evidence refuses restart; a thrown runner is marked execution unknown. Cleanup can extend the overall requested wall-clock deadline by the existing bounded cleanup interval.

## Evidence

Ubuntu/WSL real synthetic owned HTTP runtime: first process served authenticated model readiness and self-exited before accepting work; second launch passed admission, ended idle and cleaned up. Two distinct terminal receipts, one restart, zero accepted jobs. This exercises the real POSIX process lifecycle and service listener, not LLM inference or physical macOS.

Home live Qwen3-1.7B-Q4_K_M service (stock v1.1.1, RTX 5080): authenticated readiness, one submitted arithmetic task, status completed, returned 7, clean job-limit termination, no restart. Initial run bd1cf121-4092-4f94-8f08-ad7042138b8b preceded additional lease ID correlation; final live run 3f18876e-3b47-4653-8d98-8a0d8859885a also passed with matching lease ID and validated service rows. Windows startup cancellation and owned listener/grandchild failure regressions passed locally.

Native autonomous routing: Gemma 4 E2B Q4_K_M (stock runtime) generated one structured managed tool call and terminal tool_calls event in OpenCode 2.4.5; result planned, execution=false, cleanup confirmed, journal c6cf0f34-c4b7-4f9e-b26d-80bb001b1658. Together with W28 Qwen3, two local model families independently passed the same prompted choice. Not a multi-tool autonomous workflow or proof of arbitrary task routing.

## Wider exact-match corpus

examples/model-management/quality-corpus-w29.json: 12 main cases (coding, review, reasoning, writing, translation selection, retrieval), two independent loads per profile and six disjoint conditional holdout cases. Predeclared strict gate 12/12 in each trial and 6/6 holdout. Same main case hash d2ae383d411c1f9e45b502a139c4d406709420d91345aa7aedb31a714571bab8, rotated profile order Qwen/Ternary/Ternary/Qwen.

| Profile | Trial 1 | Trial 2 | Host VRAM peak observed | Result |
|---|---:|---:|---:|---|
| Qwen3.6-35B-A3B Q4_K_M, CPU MoE, Q8_0 KV, context 4096 | 9/12 | 8/12 | 6523 MiB | rejected |
| Ternary-Bonsai-2.5-27B PTQ1_0, F16 KV, context 4096 | 10/12 | 10/12 | 8528 MiB | rejected |

All four completed with released leases and durable launch evidence. Qwen run IDs 9facd602-32d3-4030-9519-83e830522ee2 and bb62b2dd-eb85-4f77-84c1-9e67a0b17e6b; Ternary abc5da00-2754-41b1-9102-ab656e021bb5 and 6ac4e5b7-bee1-4259-a09f-ea8b1fa4af71. Both failed exact-match coding and dependency-schedule questions; Qwen additional mismatches. Exact-match failures are not necessarily reasoning failures. No holdout dispatched and no profile recommended. Whole-host VRAM depends on other processes, not controlled process VRAM. This remains a small synthetic benchmark, not representative of full repository coding/RAG.

## Operator usage

Adapt examples/model-management/supervised-managed-service.json to approved absolute files and private lease directory, supply an explicit CONSILIUM_SERVICE_TOKEN via the operator's environment and use model-manage with the manifest. Dry-run validates topology without dispatch. Supervisor is opt-in and does not change ordinary service behavior. No release, no cloud dispatch, no physical Job authorization. Independent security review and broader model/tool qualification remain open.
