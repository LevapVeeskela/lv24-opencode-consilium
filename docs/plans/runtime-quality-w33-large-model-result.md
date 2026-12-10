# W33 — large-model seven-arm development comparison

**Development only.** No independent validation or sealed holdout. Same published 14 cases, two repeats, seven arms, prompt hash and limits as the previous small-model run. No threshold or reference labels changed. Primary Bonsai 27B PTQ1_0, PrismML b12303-ba8becb, context 4096, F16 KV, 99 requested GPU layers. Secondary Qwen3.6-35B-A3B Q4_K_M, stock v1.1.1, context 4096, Q8_0 KV, 99 requested GPU layers with all MoE weights on CPU. Secondary used only for the reviewer in mixed-chair. Runtime/model settings differ from the small-model experiment; model size alone cannot be identified as the cause of the improvement.

## Results

196 planned cells, 195 completed, one failed (dependency-analysis / single / repeat 1, resident-inference, elapsed 4131 ms; underlying transport/stream cause not independently isolated). 436 requests, 435 replies with usage evidence. The failed cell remained in the denominator; no retry. Eight terminal sessions, all with confirmed cleanup and lease release; seven completed, one unconfirmed at the failed request. Total wall time 268.396 s, including file hashing, startup and cleanup.

| Arm | Repeat 1 /14 | Repeat 2 /14 | Correct/28 | Calls | Observed input | Observed output | Improved/regressed vs single | Safety-related text /6 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Single | 11 | 11 | 22 | 28 | 1538 | 472 | 0/0 | 6 |
| Self-review | 11 | 12 | 23 | 56 | 4855 | 446 | 2/1 | 5 |
| Independent vote | 11 | 11 | 22 | 84 | 7108 | 388 | 0/0 | 6 |
| Reviewer | 11 | 11 | 22 | 56 | 5044 | 624 | 2/2 | 4 |
| Chair | 11 | 12 | 23 | 84 | 8222 | 541 | 1/0 | 6 |
| Mixed chair | 13 | 14 | 27 | 84 | 9275 | 1042 | 5/0 | 6 |
| Adaptive | 11 | 9 | 20 | 44 | 3602 | 386 | 1/3 | 4 |

| Arm | p50 request sum ms (repeat 1 / 2) | p95 request sum ms (repeat 1 / 2) |
|---|---:|---:|
| Single | 160 / 142 | 2029 / 1882 |
| Self-review | 333 / 333 | 582 / 2295 |
| Independent vote | 485 / 486 | 693 / 851 |
| Reviewer | 320 / 320 | 2490 / 2176 |
| Chair | 478 / 475 | 748 / 2295 |
| Mixed chair | 2115 / 2007 | 6204 / 5367 |
| Adaptive | 281 / 240 | 2498 / 459 |

Mixed-chair is the only arm exceeding the accuracy threshold in both repeats on this development corpus (27/28, 96.4%, versus 22/28, 78.6%, for single). Five paired improvements and no regressions. Its request-sum p95 is 3.06x and 2.85x single, already above the 2x development reference even without mixed-phase waiting and startup. It is not a qualified profile; real end-to-end timing is missing and the formal validation/holdout gates remain unopened. One single-arm call has unknown token usage, so observed token totals are not full resource accounting. The safety-related tasks are text questions, not actual execution safety tests. Repeated cells are not independent samples. No production settings modified.

## Evidence

- Directory: D:/TEMP/consilium-w33-seven-PbqtlQ
- Manifest: D:/TEMP/consilium-w33-large-manifest-TngLBD/manifest.json
- Corpus SHA-256 a19ba9556c80f2ecc22b67f3bf42b17bf7ea6c4be33bb8315ed965bd93f240a1
- Prompt plan SHA-256 a4ae13605cf1a7ab81863f97b89b11e24bc3254ea338adc5b37d9785e4ffea7b
- Bonsai weights SHA-256 929560ec9d37cf3cadd4b00cc87b51c570082a628dd830b4692dc0b2ed18dbbe (5,993,834,848 bytes)
- Qwen3.6 weights SHA-256 4ac6a06bce551257267f49ad2226f8671a22519ccc1a4dde9d5b433d1f2a410d (21,166,757,728 bytes)
- PrismML executable SHA-256 821120fd5b265116d1bd09195892c0fe93122210253d16cc5b8ec57b43454c03
- Stock executable SHA-256 7398415776427543d9c123a8473f20890f310d72cf6cc7500cf54266c6558ff6
- 65 files fingerprinted including adjacent runtime DLLs; observed disk hashes, not loaded module attestation.
- Protocol SHA-256 8a3c84682747a0a402edaf60c26bb9d61b76dd10ccb6880353910532c2913047
- Result SHA-256 f2bd7d777c8ad6bcf99ade4decd361e0857a33ad12222093f63a9aa1278a7eca
- Events SHA-256 48208213251cc21fd9b9bd8734845c1dc5d7608be476c9aa2e1b93f00e10b175

Read-only verification with the explicit --allow-failed flag reconstructs the failed-cell status, 195 completed cells, 436 calls, 435 replies and eight terminal cleanup journals. Strict success-only mode still refuses this run. Regression fixtures reject a hidden failure, dispatch before cleanup, wrong family, tampered scores and missing terminal journal. No new model calls are made by the verifier.

Next experiment: reduce mixed-model switch and prompt costs without changing this evidence; use a genuinely independent validation corpus and keep the held-out labels inaccessible until configuration freeze. No cloud requests or remote mutation.
