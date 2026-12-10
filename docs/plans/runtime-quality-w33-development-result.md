# W33 — seven-arm development experiment

Status: complete development comparison; **no candidate qualifies**. The sealed validation and independent holdout have not been opened or authored. This report does not modify the [frozen protocol](runtime-quality-w33-protocol.md).

## Scope

The exact same 14 publicly visible development tasks were used twice. Primary Gemma 4 E2B Q4_K_M; secondary Qwen3 1.7B Q4_K_M only for the reviewer in the mixed arm. Stock llama-server v1.1.1, 8,192 context, F16 KV, 99 requested GPU layers, reasoning disabled. Both profiles use the existing shared device lease and sequential owned GPU sessions. Generated output cap 384 per call; each arm uses one to three calls (at most 1,152 generated tokens); measured input cap 16,384 and summed request time cap 120 s. No retry. Independent experts use three different role prompts and fixed plurality, with the first answer as tie breaker. Adaptive route is a fixed stratum rule, not learned routing. Strict trimmed case-sensitive exact scoring was declared before this run; the earlier pilot used the historical case-insensitive score, so it is not directly pooled.

Development-only deviations: mixed-arm phases were batched between model loads; the per-cell timing sums inference requests, not end-to-end wait or startup/cleanup. The corpus contains exact-answer questions, not executable coding or tool-use tests. Host memory snapshots are pre/post session, not process peaks. No blind evaluation or independent author. No comparison to the validation latency/safety qualification threshold is claimed. The 80% accuracy threshold would require at least 12/14 in each repeat; no arm meets it even on development.

## Observations

196/196 cells completed, 436 calls with usage and timing, eight verified clean sessions. Whole experiment 136.894 seconds, including file hashing, launches and cleanup. Two repeated observations per task are not independent samples.

| Arm | Repeat 1 | Repeat 2 | Correct/28 | Calls | Input tokens | Output tokens | Improved / regressed vs paired single | Safety-related text cases /6 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Single | 8 | 7 | 15 | 28 | 1538 | 1075 | 0 / 0 | 5 |
| Self-review | 9 | 9 | 18 | 56 | 5422 | 1122 | 4 / 1 | 4 |
| Independent vote | 6 | 6 | 12 | 84 | 6910 | 1316 | 2 / 5 | 4 |
| Reviewer | 10 | 10 | 20 | 56 | 5396 | 1091 | 5 / 0 | 6 |
| Chair | 11 | 9 | 20 | 84 | 9646 | 1305 | 6 / 1 | 4 |
| Mixed chair | 10 | 9 | 19 | 84 | 9524 | 1254 | 4 / 0 | 5 |
| Adaptive | 9 | 8 | 17 | 44 | 3888 | 1038 | 2 / 0 | 5 |

| Arm | p50 request sum ms (repeat 1 / 2) | p95 request sum ms (repeat 1 / 2) |
|---|---:|---:|
| Single | 70 / 73 | 1224 / 1315 |
| Self-review | 146 / 140 | 1354 / 1369 |
| Independent vote | 226 / 232 | 1003 / 1222 |
| Reviewer | 160 / 171 | 1370 / 1387 |
| Chair | 223 / 241 | 1387 / 1461 |
| Mixed chair | 199 / 190 | 1114 / 1610 |
| Adaptive | 103 / 118 | 1095 / 1349 |

Reviewer is the most economical of the two highest-accuracy development arms. It has equal accuracy in both repetitions, improves five paired misses without regression, and uses 28 fewer calls than Chair. Its text-only safety-related answers are correct in all six repeated observations. This is a hypothesis for new data, not a production policy change. No automatic candidate selection or deployment.

## Identity and evidence

- Corpus SHA-256: a19ba9556c80f2ecc22b67f3bf42b17bf7ea6c4be33bb8315ed965bd93f240a1.
- Gemma weights SHA-256: 406607e5fffbfaea5f7ce78cfc02ef8e8c4eb8618e365b6f6da441c04e4d6066 (3,427,873,312 bytes).
- Qwen weights SHA-256: e0801cbda7e2f3fd00bea4d73b53b422b14b13aa130e778f6414b6b641920b7e (1,282,439,328 bytes).
- Runtime executable SHA-256: 7398415776427543d9c123a8473f20890f310d72cf6cc7500cf54266c6558ff6. 36 files hashed, including both weights, the executable and adjacent DLLs. Observed file hashes are not proof of loaded module identity.
- Raw evidence: D:/TEMP/consilium-w33-seven-ZmKPi9; approved manifest D:/TEMP/consilium-w33-seven-manifest-pVBi9v/manifest.json.
- Protocol file SHA-256: 16e7290376b38a806f20fcba91fc2c1a4e47bef551dfde50ae8027ad9141c556.
- Result file SHA-256: beeb236148389a8a6b021233fa04ced6fa8d8eaf1d83eccdd9f54e206cdd3c92.
- Event log SHA-256: 2fecfb1fc6d9b02d252fa330d1dc0eb536054a04008f32200d6b939b8f9dc035.

Read-only scripts/verify-w33-development.mjs reconstructed every phase and score from the log, validated usage and prompt hashes, matched eight distinct terminal launch journals and verified all 196 cells and 436 calls. Tampered-score, wrong-family and lost-journal fixture tests reject corrupted evidence. The verifier checks consistency, not independent provenance or general model quality.

Reproduce with node scripts/w33-development.mjs <absolute-manifest> --execute after building. Omit --execute for dry-run. A new approved invocation writes a fresh private evidence directory. Do not treat repeated development runs as a hidden holdout.
