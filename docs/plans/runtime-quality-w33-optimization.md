# W33 — mixed-council optimization study

**Status: implemented and fixture-tested; live comparison interrupted at resource admission.** This is an exploratory development extension, not a change to the frozen seven-arm validation/holdout protocol. Keep both previous development runs intact.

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

First primary admission: resource-denied; observed GPU free 1,238 MiB against 12,200 MiB required by the existing need + reserve envelope. RAM free 42,966,433,792 bytes. No launch journal or inference call, lease released; all 140 cells pending, result interrupted, exit 1. A separately running llama-server was observed subsequently and was not stopped, queried or modified. No reserve relaxation, retry, or model substitution. There are no new quality observations to rank.

Tests exercise the plan, secondary-only path, exact agreement and disagreement, preserved denominator, failed evidence, session-family correlation, extra chair refusal and backward verification of the historical large-model run. Synthetic fixture scores are not real model results.

When the device again admits both fixed profiles, run a fresh evidence directory. Keep this interruption as negative operational evidence; no production policy changes until the independent validation gates are met.
