# W33 — mixed-council optimization study

**Status: one complete live development comparison and one preserved admission denial.** The five-arm study uses the public corpus, while the independent holdout remains pending.

## Fixed design

The same public 14-case corpus, two repetitions, case-sensitive trimmed exact scoring and model settings from the large-model comparison are retained. The primary is Bonsai 27B PTQ1_0 (PrismML, GPU, F16 KV); the secondary is Qwen3.6-35B-A3B Q4_K_M (stock runtime, GPU with CPU MoE, Q8_0 KV).

Five paired arms:

- Single: primary solve only.
- Secondary single: secondary solve only, with the original task prompt. This controls for the possibility that Qwen alone explains the mixed result.
- Mixed review: primary solve, secondary independent review/correction, return the reviewer answer.
- Mixed chair: primary solve, secondary review, primary chair; same prompts as the previous mixed arm.
- Mixed agreement: same three-phase plan; bypass chair only when the two nonempty trimmed answers are exactly equal. Otherwise perform chair. Agreement is not proof of correctness.

The plan has 140 cells, 28 per arm. Arm order rotates by case and repetition. No reference labels enter prompts or routing. The existing per-case limits remain 2,048 generated tokens, 16,384 input tokens, five calls, 120 s summed request time; per-call output limit 384. No retries. Actual GPU sessions share the original cooperating device lease. A partial failure remains in the denominator; later unrelated cells may proceed only after confirmed cleanup. Unexpected session results, missing stages or incomplete schedules interrupt the study instead of reporting success.

Batched stages preserve the original measurement limitation: request-sum latency is not end-to-end single-task latency. A skipped chair saves a request, but this experiment does not establish a saved physical model launch for a standalone task. End-to-end timing and sealed independent validation remain separate prerequisites.

## Invocation and interrupted evidence

Run from the built repository:
- Dry-run: node scripts/w33-development.mjs <absolute-manifest> --optimization
- Live: same command plus --execute (requires operator-approved local placement and admission).
- Verification: node scripts/verify-w33-development.mjs <absolute-evidence-dir> (add --allow-failed only for complete studies containing explicitly recorded failed requests).

The dry-run plan was recorded before attempting live inference. Prompt plan SHA-256 a8e8666bd45ed9f14053bf90dd98e0b9c1adbb33f019630915b8dd47f728a7ff.
Manifest D:/TEMP/consilium-w33-opt-manifest-1pQwdP/manifest.json.
Interrupted evidence D:/TEMP/consilium-w33-opt-Krj9C3/{protocol.json,result.json,events.jsonl}.

First primary admission: resource-denied; observed GPU free 1,238 MiB against 12,200 MiB required by the existing need + reserve envelope. RAM free 42,966,433,792 bytes. No launch journal or inference call, lease released; all 140 cells pending, result interrupted, exit 1. A separately running llama-server was observed subsequently and was not stopped, queried or modified. No reserve relaxation, retry, or model substitution in this attempt.

Tests exercise the plan, secondary-only path, exact agreement and disagreement, preserved denominator, failed evidence, session-family correlation, extra chair refusal and backward verification of the historical large-model run. Synthetic fixture scores are not real model results.

## Verified completed comparison

Read-only verification on 2026-12-11 recomputed 140/140 completed cells, 261/261 valid replies and six closed model sessions. Evidence is `D:/TEMP/consilium-w33-opt-JxnX9H`, with result SHA-256 `dc68630b67bf0d2c848c3dfbca21c614aaca050583ed6aa9641f653b655ab6e8`. The corpus SHA-256 remains `a19ba9556c80f2ecc22b67f3bf42b17bf7ea6c4be33bb8315ed965bd93f240a1`.

| Arm | Exact / 28 | Calls | Request-sum p50 / p95 / p99 (ms) | Input / output tokens |
|---|---:|---:|---:|---:|
| Single | 18 | 28 | 163 / 1776 / 3149 | 1604 / 720 |
| Secondary single | 20 | 28 | 1199 / 5871 / 6047 | 1604 / 411 |
| Mixed review | 21 | 56 | 1598 / 2445 / 3005 | 4655 / 257 |
| Mixed chair | 21 | 84 | 779 / 2298 / 2430 | 7869 / 371 |
| Mixed agreement | 23 | 65 | 674 / 2088 / 4260 | 6119 / 490 |

Mixed agreement skipped 19 chair requests and recorded six improvements and one regression paired against Single. The same 14 cases occur in both repetitions. The exploratory case-blocked two-sided sign-flip comparison against Single gives `p = 0.1875`, so the data leave comparative superiority unresolved. The independent [custodian handoff](runtime-quality-w33-custodian-handoff.md) defines the next gate.
