# Final engineering and production qualification

Status as of 2026-12-10. Production qualification is **PARTIAL**. This report tracks verified gates and open work for W31–W39.

Project path `C:\0project\lv24-opencode-consilium\main`. Baseline release version `1.14.0`. The initial `master` and GitHub `master` agreed at `e6809c10842de63f6ba0ec81505e7067300285dc`, with no open PRs. [Repository](https://github.com/LevapVeeskela/lv24-opencode-consilium)

## Qualification map

| Wave | Status | Evidence and remaining acceptance checks |
|---|---|---|
| W31 Autonomous orchestration | PARTIAL | Strict real-router plan stage tested on Gemma and Qwen. The autonomous execution path needs a real correlated council receipt and final answer, followed by cancellation, error and interface-parity checks. W32 supplies protection beyond one smoke conversation. |
| W32 Idempotency | NOT TESTED | Existing native/MCP single-flight is process-local. Durable atomic admission, terminal receipt replay, conflict rejection and restart recovery remain to be verified across all entry points. |
| W33 Council quality | PARTIAL | Frozen [protocol](runtime-quality-w33-protocol.md), 14-case public development split and two real model families. The seven-arm matched experiment, frozen validation set and independently held corpus remain open. |
| W34 Ownership and crash reliability | PARTIAL | A Windows CPU-only drill confirmed the direct managed worker could exit while its owned listener remained live. OS ownership, missing-receipt and crash drills need qualifiable changes and cross-platform regression. |
| W35 Architecture | PARTIAL | Static dependency scan across 251 tracked TS files. One runtime cycle, two additional type-inclusive cycles and eight dependency-direction violations. Code and design review remains open. |
| W36 Security | PARTIAL | Independent internal reviews identified MCP artifact confinement, request and replay identity, and smoke evidence gaps. Production npm audit reported zero advisories. Development audit findings and targeted fixes remain open. |
| W37 Cluster | BLOCKED | RDC Home is reachable and Job is offline. The synthetic and receipt validation work can advance independently of the physical two-node run. |
| W38 Providers | PARTIAL | Provider architecture reviewed and selected request fields checked against official contracts. Adapter error and cancellation coverage remains open. Real cloud inference requires authorization and an approved budget. |
| W39 Operations | PARTIAL | Windows offline clean-room install, reproducibility, public subpaths and offline upgrade qualified on the baseline development build. Repeat after final integration. Soak, update compatibility beyond the tested version pair, and platform-specific runtime checks remain open. |

## Baseline verification

- Windows Home, Intel Core Ultra 9 185H, 95.50 GiB OS-reported RAM, NVIDIA GeForce RTX 5080 with 16,303 MiB reported VRAM, driver 617.14. Node 24.22.1 and OpenCode 2.4.5 on Windows. Ubuntu WSL native Node 24.14.1 is available.
- Windows JavaScript, 989 passed, 4 skipped, 0 failed out of 993. Python, 16 passed. Typecheck passed. Hosted Windows, Linux and macOS matrix passed for the baseline SHA. [W30 GitHub Actions](https://github.com/LevapVeeskela/lv24-opencode-consilium/actions/runs/48499333458)
- Baseline npm archive SHA-256 `87dab0982c9f775079cf9a8922b85c7d55f7c3912392231d24c38ac9c0ffd803`, 1,178 entries and 22 imported subpaths. Two packs matched. Install and CLI smoke used an isolated npm configuration, empty cache and offline mode. The verified development-corpus snapshot added one file and produced SHA-256 `25775d1523a7e0a24100c085e288b1ae59e16faafe20e32c828d273a3d4d14f6`. Installed the public 1.13.0 tarball offline and upgraded to that 1.14.0 snapshot in the same disposable consumer. CLI version and help were verified after upgrade.

## Real local trials

| Trial | Result | Receipt and cleanup |
|---|---|---|
| Gemma 4 E2B Q4_K_M, strict native plan flow | PASS | Model emitted status, then one managed plan. Both tool-call IDs matched the returned results. Final stop and natural native exit. Launch `a753b094-ff54-4f3e-bdfe-9b6a7987176e`. |
| Qwen3 1.7B Q4_K_M, strict native plan flow | FAIL | Model emitted two managed calls. The old smoke mode kept both calls in dry-run and rejected the overall result. Launch `7375b40d-bdd4-4509-9348-b5076c9b27a0`. |

Both trials used one stock llama-server v1.1.1 at a time under the same cooperative lease. Owner, port closure, lease release and journal recording were confirmed for both trials. The persisted result and cleanup receipts are under `D:\TEMP\consilium-native-smoke-lVkVBR` and `D:\TEMP\consilium-native-smoke-9OJfm1`.

### W33 development pilot

Corpus file `eval/w33-development.json`, SHA-256 `a19ba9556c80f2ecc22b67f3bf42b17bf7ea6c4be33bb8315ed965bd93f240a1`. The first Gemma attempt stopped after five replies, two exact matches, and released the lease (`78312e83-59b7-4660-926c-5a0a6dc07de6`). A second invocation retained per-case request errors and continued through independent cases. Each stage used one owned server launch and a 128-token cap per request. Review re-read the direct output and used additional inference. Timing totals sum successful request wall time, excluding server startup and teardown.

| Family | Direct exact | With self-review exact | Successful replies per stage | Direct plus extra input tokens | Direct plus extra output tokens | Direct plus extra request ms |
|---|---:|---:|---:|---:|---:|---:|
| Gemma 4 E2B | 8/14 | 8/14 | 13 each | 723 + 1,306 | 180 + 64 | 2,027 + 1,370 |
| Qwen3 1.7B | 5/14 | 5/14 | 12 each | 693 + 1,329 | 300 + 241 | 1,139 + 966 |

Both families returned `invalid-response` from the resident adapter on mathematics. Qwen additionally returned `invalid-response` on planning. Those cases and their skipped reviews count as misses. All four later sessions returned verified cleanup and released leases. Raw development evidence is under `D:\TEMP\consilium-w33-development-t22xVo`. The pilot measures an exact-output smoke corpus with unequal actual compute between arms. Configuration selection and a production quality verdict require the frozen validation and holdout phases.

## Internal reviews

- **Security:** default `.consilium/runs` symlink or junction ancestry, mismatched artifact IDs and size limits, replay's handling of prior safety constraints, and MCP request/cancellation identity need targeted tests and fixes. W30 SSE parsing accepted a finish marker without binding it to a single choice. These findings are based on source review.
- **Reliability:** managed-worker direct exit permitted a surviving detached grandchild in a Windows drill. Ownership evidence must gate worker report acceptance, service queue advancement and lease release.
- **Providers and cluster:** reviewed malformed HTTP 200 handling, early cancellation, contradictory GPU telemetry, remote inventory deadlines and receipt consistency. Token request fields for Groq and Cerebras were checked against provider documentation. [Groq API](https://console.groq.com/docs/api-reference) · [Cerebras API example](https://inference-docs.cerebras.ai/resources/glm-47-migration)
- **Architecture:** import graph of 251 TS files with 1,056 resolved local edges, including literal dynamic imports. The runtime cycle is among `opencode/calls`, `opencode/runner`, `opencode/version` and `runtime`. The other cycles involve domain types and the model catalog type surface. Eight layered edges merit review, including the domain ranking import of infrastructure reliability. The scan does not resolve computed dynamic imports or establish runtime behavior.
- **Supply chain:** baseline `npm audit --omit=dev` reported zero advisories. Full audit reported 3 critical, 2 high and 16 moderate entries, all dev-only. They trace to the development installation headed by `@opencode/plugin`. Audit results are supplemental evidence.

## Integration and external gates

- The baseline commit is `e6809c1`. The running commit list and final CI will be recorded after integration.
- Hosted qualification uses the three standard public-repository runners and a manual-only workflow. Push also reaches an existing Snyk GitHub webhook. Keep the existing workflow and webhook configuration. Standard public GitHub runners have free usage. Snyk documents the public-repository exemption for test-count plans and separate terms for credit-based plans. [GitHub billing](https://docs.github.com/en/actions/concepts/billing-and-usage) · [Snyk test accounting](https://docs.snyk.io/snyk-data-and-governance/what-counts-as-a-test)
- Physical Job qualification is blocked by its RDC offline state at this check. Cloud inference qualification is blocked pending explicit provider authorization and spend limits. The last hosted macOS baseline result is CPU-only.
- Production readiness remains open until the critical findings, durable replay, independent quality and OS qualification, and integrated regression are resolved. No npm, PyPI, image or GitHub release has been published for this work.

## Continuation: integrated W31-W38

The prior W31 and W34 worktrees were inspected and integrated without deleting either worktree. The baseline dependency-removal commit is a518a5f. The original qualification map above is the starting checkpoint, not a final verdict.

- **W31:** PASS for one real controlled autonomous execution. Gemma 4 E2B Q4_K_M called status and managed with strict correlated IDs, relinquished its owned runtime, Ternary-Bonsai-2.5-27B PTQ1_0 F16 completed Expert and Chair under one resident load, then Gemma restarted and emitted exactly 5. All three journal entries, port closure, natural host exit and lease cleanup verified. Evidence: `D:/TEMP/consilium-native-smoke-1wRHFW/evidence.json`. Earlier Gemma report-format and Qwen duplicate/invalid delta failures remain negative evidence; task-format Chair is an explicit operator setting, not a relaxed answer gate. General autonomy and a second independent live router remain unqualified.
- **W32:** PASS for cooperative exact-task, same-device/private-ledger dispatch across Native and MCP, with opt-in CLI parity. The real W31 operation was retried through MCP, Native handler and a new CLI process: all returned replayed, no new execution, identical operation identity, journal count 33 -> 33. Evidence: `D:/TEMP/consilium-w31-task-format-mmCC7o/idempotency-evidence.json`. Tests include concurrent admission, changed payload, changed caller ID, corruption and process crash. Replayed is receipt-only, not a cached answer. No automatic reclamation, semantic paraphrase deduplication, cross-namespace guarantee or exactly-once claim.
- **W33:** PARTIAL. The frozen protocol and development corpus are retained unchanged. The earlier pilot did not demonstrate a quality improvement; no holdout was opened or qualification threshold changed.
- **W34:** PASS for targeted Windows (18 passed, one platform skip) and WSL (15 passed) fault tests. Managed council workers use owned process trees and a bounded mutually authenticated HMAC loopback protocol with a fresh invocation key, challenge and report binding. A confirmed cleaned worker failure can advance the queue; uncertain cleanup retains the lease and blocks success/advancement. POSIX process groups do not provide a sandbox. Hosted macOS final-commit verification remains open.
- **W35:** PARTIAL. Removed the ranking-to-infrastructure scoring dependency and the OpenCode version-to-runner facade edge that closed the runtime cycle. Pure reliability types and scoring now live in domain; compatibility exports remain. Full graph re-audit and remaining layered edges are not yet qualified.
- **W36:** PARTIAL. Artifact root and effective output paths are checked against the canonical workspace before MCP use; saved IDs must agree with their directory; run.json reads, writes and metadata updates are bounded to 1 MiB. Replay preserves recorded true readOnly/isolate and tool callers cannot relax configured true flags or raise a configured monetary ceiling. Strict W31 tool-choice/ID validation and W32 durable admission address the reviewed replay risks. Earlier internal reviews do not constitute a fresh independent security certification. Full npm audit after removing unused SDK: 0 advisories, including development dependencies.
- **W37:** PARTIAL locally, physical test BLOCKED. Reject contradictory GPU memory accounting and require GPU telemetry for GPU demand; clamp rounding conservatively; do not dispatch remote inventory below the gateway timeout floor and discard cancelled results. Job remained offline.
- **W38:** PARTIAL. Catalog/quota inspection honors pre-cancellation and late cancellation; malformed HTTP 200 remains invalid-result with uncertain cleanup, preserving correlated usage accounting. Provider regression tests passed 20/20. No live cloud request or charge.
- **W39:** Baseline upgrade evidence remains valid only for its baseline archive. Final integrated regression and package verification recorded below.

No push, workflow dispatch or release is authorized by this local qualification alone. The Snyk webhook's credit-based billing status is not visible from GitHub; keep the webhook unchanged and hold the new commits locally until the operator confirms the push budget.

### Integrated verification

- Windows Node 24.22.1: 1,039 tests, 1,035 passed, 4 platform skips, 0 failed; Python 16/16.
- Node 20.18.0: 48/48 targeted tests (native qualification, operation ledger and replay). Installed CLI version also verified.
- Ubuntu WSL: 52/52 final integrated targeted tests (worker ownership, supervisor, operation ledger, replay and MCP artifacts).
- Full npm audit: 0 advisories. This does not substitute for independent security review.
- Final npm pack: reproducible, 1,195 entries, 22 public import subpaths, offline clean installation. SHA-256 `bc7327dc7d3521d0b1df2106047436627d15e67d25029682a1c95d3cc4ed6ac9`.
- Offline upgrade from 1.13.0 to this exact 1.14.0 archive passed, including CLI help and Node 20 version smoke. Archive and receipt: `D:/TEMP/consilium-w39-integrated-00c6ae94`.
- Final verdict: PARTIAL. Local integration and package gates passed; production quality comparison/holdout, broader real autonomy, independent final audit, hosted final-SHA macOS/Windows/Linux matrix, two-node physical run, live authorized cloud inference and long-duration soak remain open. No release or remote mutation.

### Committed archive verification

Code commit `f1c534248236f2a787abfef4e5bb58bf339daf2e` includes a trailing-blank-line cleanup after the integrated test run. Rebuilt and repeated package:verify on this commit: reproducible, 1,195 entries, 22 public imports, offline install. The committed archive hash is `abfc9f64bfd6c3d61fb410cbc6dc5194b77d7f3624536eee9d5549ae626b1860` (supersedes the pre-commit hash above). A fresh isolated offline 1.13.0 -> 1.14.0 upgrade passed for this exact archive, CLI help and Node 20 CLI version confirmed. Archive and receipt: `D:/TEMP/consilium-w39-commit-a84d763a`. No release or remote mutation.

## Next continuation — W33 development, W35 architecture, W37 receipts and W39 service

W33: complete seven-arm, two-repeat development comparison, 196/196 cells, 436 real calls and 8/8 clean sessions. Read-only evidence reconstruction passed. Reviewer and Chair both score 20/28, compared with Single 15/28; Reviewer uses 56 calls vs Chair 84 and improves 5 paired misses without regression. Neither meets the frozen 80% per-repetition gate. No production configuration selected. Independent validation and sealed holdout remain blocked by missing independent custodian; see [development result](runtime-quality-w33-development-result.md).

W35: reproducible AST dependency audit and regression guard. 260 files, 1,120 unique edges, zero runtime cycles, one type-inclusive SCC, two explicit composition-boundary debts (down from seven edges in the preceding scan). Pure ranking, deadline and transport/admission contracts moved to domain, public compatibility exports retained. Independent architecture review remains open.

W37: cluster role success now depends on verified local lease release before publishing the answer or recording successful history. A synthetic gateway changes the owned fixture lease after returning a valid terminal reply; the result is failed, no answer, lease retained and subsequent dispatch is blocked for the group. Targeted hybrid/cluster/provider/reliability/development suite 68/68 passed. Physical Job remains offline.

W39: real authenticated Gemma service completed all 12 tasks with five-second idle gaps, one model launch and 12 owned worker launches, 74.091 s total. Wrong key rejected, duplicate ID busy, status counts correlated, supervisor ended at job-limit with one start and no restart. Both ports closed, lease missing, durable cleanup verified. Evidence D:/TEMP/consilium-service-soak-rSN3uc/result.json; council run 014fbbc2-0cba-496a-b362-b500f4864420. This is bounded idle/resume operational smoke, not a long-duration production soak or quality score. No answers or tokens persisted by the harness. No cloud requests or remote mutation.

Final continuation checks: Windows 1,046 JS/TS tests, 1,042 passed, 4 platform skips, zero failed; Python 16/16. WSL targeted 14/14; Node 20 targeted 7/7. Package reproducible, offline installation, 1,215 files, 22 public import subpaths, SHA-256 a61443b4200c384a9395c8d39611fc452ff047cc7eedd82e807d823d074ae760. Version remains 1.14.0. No new dependency or release. Local qualification remains PARTIAL; hosted final-SHA CI and Snyk push approval are outstanding.

## Large-model comparison and final static architecture pass

W33: same seven-arm/two-repeat development protocol, Bonsai 27B primary and Qwen3.6 35B-A3B reviewer in mixed arm. Mixed 13/14 and 14/14, 27/28 versus single 22/28; five paired improvements, zero regressions. Mixed request-sum p95 6204/5367 ms versus single 2029/1882 ms; above the 2x reference even without inter-stage waits. One single request failed and remained in denominator, no retry. 195/196 completed, 436 calls, 435 replies, eight confirmed clean sessions, 268.396 s. No production qualification. Read-only failed-cell verification passed; [large-model result](runtime-quality-w33-large-model-result.md).

W35: final static AST gate PASS on 265 modules, 1134 typed edges and zero cycles (including types), zero forbidden layer edges, no exception list. Single-dispatch/relay adapters moved down to infrastructure, worker composition moved to interfaces, pure contracts separated. Public exports preserved. Independent review remains open.

W36/W38: initialized API budget now refuses deletion/truncation-to-empty, validates the policy-bound witness and upgrades legacy ledgers without granting a new reservation. The read path no longer treats a post-observation ENOENT as a fresh empty ledger. Targeted transport/architecture/evidence/budget suite 49/49 PASS. No live cloud dispatch. Full-directory rollback and valid-prefix truncation remain outside the witness guarantee.

W39 post-refactor live service: 12/12 completed, one model launch, 12 owned worker launches, 76.583 s, authenticated status, wrong key and duplicate ID denied; verified terminal cleanup, ports closed and lease released. Evidence D:/TEMP/consilium-service-soak-1xODL3/result.json, run 30f5bd7a-c22a-4f5f-ad16-837ee6753744. Windows regression on rebuilt distribution: 1,049 tests, 1,045 passed, four platform skips, zero failed. No long-duration soak claim.

Final checks: Python 16/16, Ubuntu WSL targeted 25/25, Node 20 targeted 16/16. Package verification PASS (offline install, reproducibility, all 22 public import subpaths and private worker entrypoint), 1235 files, archive SHA-256 5b835a4c8f3250ad7b73b8beb9509796e77213771e600bd07454719f53613d06. Version unchanged. Hosted CI and independent validation/review remain outstanding. Job device offline. No cloud requests or release; push held pending Snyk billing confirmation.

## Mixed optimization and budget prefix integrity

W33: implemented an explicit five-arm development-only optimization study with secondary single-model baseline, direct mixed reviewer and exact agreement chair bypass. Historical seven-arm verifier remains compatible. Planned 140 cells, dry-run prompt hash a8e8666bd45ed9f14053bf90dd98e0b9c1adbb33f019630915b8dd47f728a7ff. First live attempt interrupted at resource admission (1,238 MiB free versus 12,200 MiB needed); zero inference requests, all cells pending, lease released. Evidence D:/TEMP/consilium-w33-opt-Krj9C3. A separate llama-server was observed later; no process was terminated, reserve lowered or automatic retry performed. No new quality result. See [optimization study](runtime-quality-w33-optimization.md).

W36/W38: API budget witness upgraded to schema 2 count/hash checkpoint. Valid-prefix truncation and row replacement fail closed; an interrupted append is counted in full; legacy schema-1 witness migration preserves previous reservations. No claim of whole-directory rollback protection or independent audit. All tested provider operations were fixtures/loopback, no paid requests.

Final local gates: Windows 1053 JS/TS tests, 1049 passed, four platform skips, zero failed; Python 16/16; WSL targeted 38/38; Node 20 targeted 22/22. Both historical live development evidence sets verified, including the original failed cell. Architecture audit remains at 265 modules, 1134 edges, zero cycles or forbidden layer edges. Package reproducible, offline installation, 1235 files, all 22 public imports; archive SHA-256 095fb001e2ea3aca7b7e43ddacb2f49f37ade2730213c2a9b03faedbed223bb7. No new quality observation, no release, no push.

## CPU-only continuation

W31/W36: MCP request IDs are correlated across control and tools; invalid version, invalid notification IDs, duplicate keys (including escaped aliases), invalid UTF-8, oversized frames, and incomplete EOF are refused. Shared strict JSON parsing also covers managed service and worker bodies. No GPU or cloud inference.

W32/W34: launch journal append checks its existing prefix and valid transitions; lease snapshots reject malformed UUIDs and no longer interpret a failed read after initial existence as missing. Operation ledger refuses missing intent with a surviving terminal and suppresses a contradictory completed result without execution proof. Targeted ledger/boundary/gate tests 19/19 PASS.

W33: CPU-only deterministic score gate and independent custodian handoff added; five synthetic score tests validate paired coverage, per-repeat accuracy/usage/safety/p95, ranking, frozen selection and separate holdout metadata. No independent corpus authored or inspected; no new model score. See [custodian handoff](runtime-quality-w33-custodian-handoff.md). Optimization experiment remains pending; no GPU launch.

W37: contradictory repeated observations for a device no longer produce an eligible recommendation. No physical two-node qualification.

W39: service demands affirmative worker cleanup before publishing an answer; rejects ambiguous JSON, empty answers and contradictory client counters. Four synthetic service generations completed 64/64 tasks, serial peak one, no listener leak. Combined final targeted suite 52/52 PASS before additional W32 regressions. Not a real LLM soak.

Final CPU-only checks: 1071 JS/TS tests, 1067 passed, four platform skips, zero failures; Python 16/16; WSL targeted 58/58; Node.js 20 targeted 33/33. Architecture: 266 modules, 1137 unique edges, zero runtime/type-only cycles, forbidden layer edges, unresolved or computed imports. Both historical live W33 evidence sets reverified with unchanged hashes. Reproducible offline npm archive verified: 1239 files, 22 public import subpaths, SHA-256 17f75b49dc26c6d674173585d68991249c20c58825746858106dbea78869b710. Version remains 1.14.0. No new GPU model execution, paid requests, push or release. Independent scoring/custody and external hosted/physical qualification remain outstanding.

## CPU-only autonomy, recovery and endurance continuation

W31/W32: new real MCP subprocess and Native adapter integration through the deterministic qualification gate and an isolated Node HTTP fixture (no actual OpenCode host or router process). Actual resident council executed two synthetic phases in one owned launch; cross-interface receipt-only replay, ID conflict and corrupt terminal refusal did not launch again. Windows and WSL passed. W31 real autonomous model gate remains open.

W34/W36/W38: resident cancellation/close prevents late result acceptance, supervisor verifies exact invocation hashes and correlated job rows. Shared strict JSON validation extended to provider JSON/SSE and Native qualification; oversized/non-200 or legacy-function history rejected. Windows target 48/48; supervisor/integration 6/6 plus one POSIX skip. First WSL run collided with a shared dist rebuild (four import failures), rerun 54/54. No external API or paid inference.

W39: bounded synthetic CPU endurance 32 service generations, 512 attempts, 496 successes and 16 planned clean failures, no unexpected failures, 32/32 wrong-key and duplicate refusals, 32/32 closed listeners, serial peak one, 31.292 seconds. Client p50/p95 134/247 ms. Not an inference or multi-hour soak. Evidence D:/TEMP/consilium-cpu-soak-3tmNn5/result.json, SHA-256 b6ac35a5be930fe11b6ee032fa6ef2c154fad1b50652374d8902183f8e178e94. See [CPU autonomy report](runtime-acceptance-cpu-autonomy.md). No GPU model execution.

Final local gates: 1,077 JS/TS tests, 1,073 passed, four platform skips, zero failures; Python 16/16; WSL targeted rerun 54/54; Node 20 targeted 48/48. CPU endurance result independently reconstructed from its recorded 512 distinct request IDs, fixed fault positions and nearest-rank latencies. Architecture 266 modules, 1140 unique edges, zero cycles or forbidden layer edges. Package verification PASS: 1239 files, all 22 public import subpaths, offline install and reproducible archive SHA-256 d632f7945c69a7c8c0755908e0941440449437ad41cd5b6fe7e9b248175371b2. Version unchanged. No model/GPU execution, external provider calls, push or release. Snyk billing confirmation, hosted CI, independent review/custody and physical qualification remain outstanding.

## CPU-only persisted security and provider fault matrix

W36: strict JSON applied to persisted authority/evidence, bounded accounting reads, exclusive random fsynced atomic temporary files, dangling-link rejection. Accounting write collision and regressive cumulative usage fail closed. No independent audit or malicious-directory rollback guarantee. Initial target 75/75.

W38: 15 adapters x 11 mock scenarios (165 checks), actual loopback timeout/cancel/oversize/invalid UTF-8/invalid media/truncation. HTTP 200 followed by corrupt stream preserves status and blocks budget when usage is unavailable. Expanded target 55/55. No live cloud/provider contract verification.

W39: read-only synthetic-soak verifier and tamper tests, existing 512-cell result recomputed (496 complete, 16 planned failures, p50/p95 134/247 ms, unchanged SHA-256 b6ac35a5be930fe11b6ee032fa6ef2c154fad1b50652374d8902183f8e178e94); both W33 historical evidence sets verified unchanged. Node 20 target 53/53, WSL 94/94. Architecture 266 modules, 1150 edges, zero cycles or forbidden edges. See [CPU security report](runtime-acceptance-cpu-security.md). No GPU execution, paid requests, push or release.

Final local gates: 1,102 JS/TS tests, 1,098 passed, four platform skips, zero failures; Python 16/16; WSL targeted 94/94; Node 20 targeted 53/53. Initial typecheck failed on a temporary-file edit and was corrected before the successful build and tests. First package verification returned an unknown RDC operation outcome; read-only process check found no running verifier, and an isolated repeat completed successfully. Package verification PASS: 1239 files, all 22 public import subpaths, offline installation and reproducible archive SHA-256 c80651ead7bf1dcb73d3c358c5bd0accfc3f4c5714c9db5d21930c983e0a75ed. Version unchanged. No GPU/model runs, external API calls, push or release. No independent audit or hosted CI claim.

## CPU-only MCP saturation, RDC correlation and exact-source readiness

MCP: shared 8 MiB pending serialized-input budget, 4 MiB response cap, 8 MiB buffered-output ceiling, 256-byte ID cap; no asynchronous accumulation for no-reply controls. Stalled-output and aggregate-input tests PASS. RDC: unfiltered contiguous cursor/event coverage, immutable terminal metadata and strict gateway parsing; rejects gaps, duplicate events, resurrected terminal, inconsistent pagination, hidden tool event. Thinking content discarded. Physical gateway unverified. Targeted MCP/RDC/hybrid 72/72 PASS.

W39: real read-only MCP stdio drill completed 1024/1024 requests, four isolated CLI processes with clean exit, 1227 ms total, p50/p95 1/3 ms. Raw result D:/TEMP/consilium-mcp-soak-MLnDS8/result.json, SHA-256 5c1dc96897124ae578ea7f3390e69f1efaf8b08fd1dd95b1ad9759b788150f97. Local protocol performance, not LLM performance.

Added exact-source local readiness command (dry-run default): npm run release:readiness -- --execute. Clean HEAD/tree, build, TAP and Python counters, architecture, offline archive, fresh stdio drill, stage logs and digests, explicit unverified external gates. Report is generated outside repository at the tested SHA; no release authorization inferred. See [CPU release gates](runtime-acceptance-cpu-release-gates.md). No model inference, paid API calls or remote mutation.

## CPU-only evidence reconstruction and offline upgrade

Prior exact-source release report for 71fdf11c127a818d327b38e4716fd42cb34954d7 reconstructed from original stage logs, archive and 1024 MCP records. New read-only verifier requires a caller-pinned head; hash/metric correlation is not attestation. Report SHA-256 680fe7c11cbd295be99e8f2ca2e5625ecf5b8ed9748d7ed65a3bee7a2726779b. Real offline upgrade from retained 1.13.0 archive to verified 71fdf11 1.14.0 package passed, including 22 public imports, worker syntax, CLI version/help and byte-identical sentinel files. Evidence D:/TEMP/consilium-offline-upgrade-sMS0aI/upgrade-evidence.json. This does not certify all persisted-data migrations. Budget stop rechecked after durable checkpoint; deterministic interleaving test passes. Targeted Windows 24/24. See [CPU offline upgrade](runtime-acceptance-offline-upgrade.md). No model inference, push, paid calls or release. Final source-bound report generated separately outside repository.

## CPU-only persisted-data compatibility

W36/W39: reliability own-key semantics and bounded strict snapshot reads, artifact preflight/version/path identity and portable expert filenames. First target run 41/42 (malformed-shape diagnostic precedence), corrected and reran 42/42. Expanded real offline upgrade creates version-1 artifact and reliability state via the retained 1.13.0 writers, reads both after 1.14.0 installation, preserves exact persisted bytes. First extended upgrade to c7a502c passed, D:/TEMP/consilium-offline-upgrade-7UdIiS/upgrade-evidence.json. The test does not certify all historical schemas or concurrent writers. Job online but read-only execution probe SCOPE_DENIED, no policy bypass. No GPU inference, paid calls, push or release.

## W37 CPU-only resource freshness and uncertain receipt continuation

Both Home and Job enumerated online; Job system root visible, previous SCOPE_DENIED execution unchanged (no repeat system command on Job). Inventory rejects stale/future/missing/ambiguous timestamps and conservatively preserves age; dispatch rechecks identity/age. Strict hardware status and CPU parallelism validation; bounded strict history reads. Synthetic integration checks no second start after unconfirmed release on the same device and retains fixture lease. Windows 44/44 after correcting stale assertion (first 43/44). See [cluster freshness](runtime-acceptance-cluster-freshness.md). No physical cluster qualification, GPU inference, paid calls, push or release.

Node 20 exposed repeated EBUSY in the CLI fixture cleanup despite successful RPC assertions. Stdio transport now waits for its own process close, first attempting EOF shutdown on success, then bounded forced termination if needed. Detached Windows taskkill helper uses a stable cwd rather than the disposable workspace. Direct child-exit regression passed; final Node 20 extended target 66/66. This does not attest arbitrary descendant cleanup or remote-agent termination. One intermediate patch attempt failed its exact-match assertion before writing and was corrected.

## Cross-platform exact-source gate and handoff

GitHub remote unchanged at e6809c1; no open PRs, old three-OS run passed, new hosted SHA unverified. Active Snyk push/PR webhook confirmed; no billing authorization. Job read-only execution denied. Initial fresh offline Linux checkout of 7a23967: build PASS, JS/TS 1113 pass/8 platform skips/0 failures; readiness gate correctly retained a blocked report because of its erroneous Windows-only skip ceiling. Fixed to exact per-OS skip identities/reasons (macOS derived from declarations, untested). Seven targeted gate tests and prior Windows evidence verification PASS. Local review bundle actually restored to candidate head/tree with connectivity checked. See [cross-platform handoff](runtime-acceptance-cross-platform.md). No model inference, paid calls, push or release. Final candidate reports generated outside repository.

Second exact-source attempt e537b5f: Windows all six gates PASS (1118 JS/TS pass, four skips, Python 16/16), Linux JS/TS gate PASS (1114 pass, eight skips), then Python summary rejected the legitimate Windows-only shim test skip. Original Linux report retained at D:/TEMP/consilium-review-handoff-4e3abvkp/linux-readiness-final. Python tests actually ran with 15 pass, one platform skip, zero failures. Use verbose unittest output and require every named outcome, unique identities, exact summary arithmetic and only the known Windows-only shim skip/reason on POSIX; Windows requires no skips. Historical compact Windows receipts with matching dots and zero skips remain readable, but new reports use named outcomes. Eight focused gate tests PASS; old exact-source Windows report reverified. MacOS skip policies inferred from test declarations, not tested on physical macOS.

## Portable distribution qualification

a388700 Windows/Linux archives: 1239 matching members; 1134 byte-identical, 53 text CRLF/LF, 52 embedded source-map line ending differences, two known bin mode differences. No remaining normalized content differences. Added pinned, bounded read-only package comparator and three Python tests. Package/upgrade gates exercise installed npm CLI shim. Reciprocal offline upgrade and exact-source local reports retained separately. Cross-platform normalized equivalence is not byte-identical reproducibility or independent attestation. Job offline on latest enumeration. See [cross-platform qualification](runtime-acceptance-cross-platform.md).

## Python distribution and offline delegation

Local static tools: Gitleaks (incremental 16-commit range e6809c1..2c9a431, no findings; sanitized result D:/TEMP/consilium-static-audit-bmzrxtnr/summary.json) and actionlint v1.7.12 (six workflows, no diagnostics, shellcheck/pyflakes disabled). Not an independent audit. Job online but read-only command SCOPE_DENIED; no policy bypass.

Added scripts/verify-python-distribution.py: clean tracked Python snapshot, offline no-isolation sdist/wheel build with locally installed build tools, strict twine metadata check, isolated venv wheel install, pinned npm tarball installation, actual Python console entrypoints via npx, version and two correlated MCP replies. No runtime dependencies, external package download, inference or publication. Initial 70e0848 run passed all eight stages (D:/TEMP/consilium-python-distribution-adg9rflk). Inspection revealed an sdist test imported a repository-only npm comparison script; MANIFEST.in excludes that test from the source archive while preserving it in the full repo suite. Added actual unpacked sdist launcher-test gate. Build tools are local versions, not a hermetic build provenance guarantee. The exact npm bytes are from the prior verified Windows build; only developer qualification tooling and Python packaging metadata changed, not npm runtime code. Latest receipt generated outside repo.

## Hosted CI continuation — 3a7afe6

Operator authorized consolidation and push. All local and remote feature-branch tips were ancestors of master; both primary branches were advanced atomically to 3a7afe645c06aa9e66a591f25ba19798df61fce3 without force. Two older dirty Codex worktrees were inspected and retained; their changes are already integrated/superseded. Hosted runs: runtime-qualification 48600492346 (Linux and Windows passed; macOS failed one budget checkpoint interleaving test), worktree-tests 48600505704 (3/3 passed), python-test 48600516641 (4/5 passed; 3.9 setup failed before executing tests). Overall 9/11 jobs passed. Preserve original failed runs.

macOS fixture compared a raw temp path against the canonical ledger checkpoint destination; /var versus /private/var prevented the injected stop marker from being created. Match realpath before monkeypatching rename; the runtime's existing fail-closed check is unchanged. Windows provider-w10 target 18/18 passed; WSL test with deliberately symlinked TMPDIR passed. Python 3.9 setup failed because ubuntu-latest now resolves to Ubuntu 26.04, without a matching Python build. The official actions/python-versions manifest confirms 3.9.25 for Ubuntu 24.04 x64. Pin the 3.9 job to ubuntu-24.04, retain other versions on ubuntu-latest. Python 3.9 is EOL; this retains legacy compatibility testing rather than recommending it for production. actionlint passed. These changes affect test/CI configuration and documentation, not the npm runtime. Rerun hosted qualification on the new SHA. No publication, GPU inference or live provider trial.

## W33 prospective precommit enforcement

The first hosted rerun of 4d07108 returned 10 successful jobs and one cancelled macOS runtime job with zero executed steps. Only the failed/cancelled job was resubmitted on the same SHA (runtime run 48604907640 attempt 2). Job device remains SCOPE_DENIED for system execution.

Before any independent W33 scoring, strengthen the metadata-only score gate to require schema-2 commitments with both withheld corpus and ordered case-inventory digests in the validation commitment. The CLI supports inventory and precommit inspection and requires the externally recorded validation SHA-256 at scoring. Holdout scores must match the precommitted corpus and inventory as well as the selected configuration; post-hoc coherent substitution against a retained pin fails. Score schema remains 1; thresholds, arm set, frozen protocol and historical development evidence are unchanged. This intentionally rejects old unpinned qualification CLI syntax. No external custodian, timing, hidden corpus or independence is attested. Tests use synthetic metadata only. No GPU, live provider trial or release.

## W31/W34 continuation — frozen diagnostic cases and Darwin listener observation

Hosted 776031a Windows/Linux runtime passed; macOS failed 1/1126 (1117 pass, 8 skips), coordinator death fixture received ECONNRESET while probing the terminating worker tree. Raw failed log retained at D:/TEMP/consilium-ci-48610263789-macos.log. Earlier 4d07108 macOS attempt 2 was cancelled. The fixture now retries bounded inconclusive reset/timeout observations, never treating reset as confirmed closure, preserves lease and port assertions. Target Windows W34 10/10 passed.

Preregistered three additional public W31 diagnostics (record-selection-v1, dependency-order-v1, literal-transform-v1) selectable only with explicit autonomous-execute and --case. Gate binds exact task hash, correlated council receipt and exact new-case final answer; includes suite digest and ID in evidence. Prior arithmetic behavior retained, no GPU authorization or repeat operation. Windows native gate + actual synthetic MCP integration 31/31 passed. See runtime-acceptance-cpu-autonomy.md for later operator commands and limits. No new real inference or independent holdout evidence.

## W36 artifact metadata and gateway framing

On 88c65a2 hosted Runtime Windows/Linux succeeded; macOS still queued when inspected. Annotation previously bypassed artifact version/directory checks and secret redaction. Corrected annotation validation, structured metadata/consensus credential-field redaction after bounded JSON normalization, own-property-safe deep redaction, and portable new artifact IDs. Historical read compatibility retained. Gateway stdio no longer trims BOM or non-JSON whitespace into valid frames, rejects empty method and non-text content. Real CPU subprocess tests cover malformed encoding, duplicate envelope/body keys, CRLF, wrong content type and missing newline. Windows targeted 125/125, architecture 266 modules/1156 edges, no cycles or violations. Independent review, physical gateway execution and comprehensive secret detection remain unverified. No inference, live provider trials or publication.

WSL targeted 125/125 also passed. Full local readiness and offline-upgrade evidence generated against the committed candidate outside the repository.

## W34/W36 hosted success and MCP lifecycle continuation

Hosted Runtime 48620174089 on bb592e2e983b6de2dd232e2b56f0387ab400bf7c completed successfully on Windows, Linux and macOS (3/3). Snapshot D:/TEMP/consilium-hosted-ci-bb592e2-xsa0g3tu/runtime.json SHA-256 261d948906716f4bfaf0e52822effdb3c23b644698cd3f41f0ea05808f7ef83d. Prior 88c65a2 macOS job cancelled, not a pass. Worktree 3/3 and Python 5/5 remain evidence for 4d07108, not subsequent SHAs.

MCP lifecycle correction: observe stdout close/finish/error and preclosed state; stop reading and cancel active work. Both tools and control requests obey the same 32-pending-ID limit (16-tool sublimit remains); collect control promises and await them with the queue on EOF or signal. Exceeding the 15-second shutdown deadline fails rather than silently reporting success. New regressions cover close/finish/preclosed streams, listener restoration, and control-first saturation. Windows and WSL targeted 33/33 each, Windows Node 20 MCP security 19/19. No actual OS-level proof of peer disappearance before stream notification or arbitrary descendant termination. Exact candidate full local readiness evidence retained outside repo; no model inference, live provider trial or publication.

## W36 strict operator and external wire inputs

The preceding candidate 941df918028939283f75b4f7386cb0623c277313 completed all 11 hosted jobs (runtime 48623459617, worktree 48623469905, Python 48623479037). Preserve that exact candidate and its evidence D:/TEMP/consilium-qualified-candidate-941df91-8odwz63d. Subsequent first-party review identified ordinary JSON.parse on authority-sensitive CLI inputs (including allowExport, mutation and inventory settings) and correlated external wire packets/results. Apply shared strict JSON and stable bounded regular-file reads in the relevant commands; reject duplicate decoded keys before dispatch. Negative CLI fixtures confirm no synthetic child launch, no inventory endpoint calls and no mutation. Windows and WSL targeted 70/70 each, architecture 266 modules/1162 edges, no cycles/violations. The new candidate needs its own hosted qualification; this is not an independent audit or a change to the GPU/live-provider authorization. Both devices enumerated online; no repeat Job system probe or policy bypass. No GPU, live API trials or publication.
