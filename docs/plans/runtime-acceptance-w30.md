# W30: correlated multi-tool routing and exploratory verification

Base W29 3142db4; all three hosted OS jobs passed (48497581287).

## Native/MCP status

Added managed_status (Native OpenCode) and consilium_managed_status (MCP). No caller-controlled paths, IDs, ports or task content. Read only the operator-approved managed manifest and lease snapshot. Returns advisory state, configuration/profile counts and process-local execution state. Missing lease does not prove device idleness, available capacity or permission to launch. Execution still requires explicit operator enablement and existing managed admission.

The native smoke harness supports --router-manifest <absolute-router-manifest> --multi-tool, strictly dry-run for the managed deliberation. Requires exactly one managed_status result followed by exactly one managed plan, matching emitted tool-call IDs, explicit execute=false, terminal tool_calls and final stop, natural host exit, confirmed owned-router cleanup and journal. Does not fabricate or force a tool call. The actual routing model holds the shared lease; the status observation must reflect present.

Home / OpenCode 2.4.5 / stock llama-server:
- Gemma 4 E2B Q4_K_M: first successful correlated status -> plan, journal ed566c40-a316-43d1-9a4e-760f373588f1. Final strict variant repeated successfully, natural host exit and terminal stop confirmed, journal 3349c781-edfb-46a3-bcb2-30d99344596b.
- Qwen3-1.7B Q4_K_M: emitted status followed by TWO managed tool calls; strict qualification failed. Both plans were dry-run; cleanup confirmed, journal 2ab7455d-ba33-4219-bf8b-5e18a9173fe1. Do not select as qualified multi-tool router on this evidence. This was the initial correlation harness, not a run of the final natural-exit gate.

## Exploratory quality experiment

Four previously failed W29 cases, original expected answers unchanged. Each profile was loaded once; direct response, independent derivation, review of derivation and final exact-format response (12 bounded requests, max 512 tokens each). Expected answers were not supplied to the model. This changes inference protocol and token cap, not the W29 gate. Fixed order, selected known failures, no blind evaluation or statistical superiority claim.

| Profile | Direct | Reviewed | Remaining error |
|---|---:|---:|---|
| Ternary-Bonsai-2.5-27B PTQ1_0 F16 | 1/4 | 3/4 | JS expression: 30 instead of 50 |
| Qwen3.6-35B-A3B Q4_K_M CPU-MoE Q8_0 | 0/4 | 3/4 | dependency schedule: 7 instead of 9 |

Both runs completed and released the lease with recorded evidence: b77b8fd0-e8db-4186-a83f-d873f86ff110 and e8863e0d-1450-4040-980e-fefc40c5f544. Direct answers included format failures as well as wrong values. This is diagnostic evidence, not a model recommendation. A later preregistered study needs a fresh blinded corpus, matched budgets, repeated trials and holdout. The repository script scripts/diagnose-managed-quality.mjs defaults to a no-execution preview; --execute runs the fixed four synthetic cases with an explicit approved absolute benchmark manifest. The experiment ran with equivalent inline harness; script preview was separately verified. No task/code execution and no external provider calls.

## Security hardening

MCP stdio serializes calls. Duplicate pending request IDs previously could inherit cancellation state. Reject duplicate in-flight IDs before dispatch (null error ID to avoid confusing original response), distinguish number and string IDs, reject null/compound/unsafe numeric IDs and ignore cancellation notifications without a matching valid ID. Transport shutdown still cancels active work. Regression tests cover identity collision, queued cancellation and invalid ID handling; existing replay/cancellation and tool schemas remain covered. This is focused engineering review, not independent penetration testing.

## Remaining

Physical Job system:exec authorization and real cloud authorization remain external gates. Full model quality qualification, real multi-model autonomous execution, independent audit and worker descendant containment remain open. No release/version bump.
