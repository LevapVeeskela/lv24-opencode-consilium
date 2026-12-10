# W28: security boundaries and autonomous native routing

Base W27 2f34db0; its three-OS hosted qualification passed. This is a focused engineering audit, not an independent penetration test or a general security certification.

## Findings and remediation

| Boundary | Finding | Change |
|---|---|---|
| Operator manifest | Path/stat and open were separate; no final identity check | Bounded stable regular-file read, strict UTF-8, no-follow/nonblocking on POSIX, descriptor/path identity and size/timestamp checks |
| Device lease | Byte-identical replacement could be mistaken for original owner | Record device/inode at creation; compare identity and content before unlink |
| Launch and council journal | Append could target replaced evidence file; unbounded read race | Exclusive creation, same-file bounded append, bounded strict reads |
| Persistent cloud admission ledger | Existing file open and reservation receipt lacked descriptor/name correlation | Checked open, verify read stability, fsync and correlate named file before accepting reservation |
| Native/MCP managed execution | Concurrent calls could interleave phase leases | Process-local single-flight for explicit execution, no queue or retry; dry-run remains available |

Regression coverage: replacement with identical bytes, symlink rejection, invalid UTF-8, oversized files, changed journals, overlapping native execution, symlink budget ledger. Directory ownership remains an operator prerequisite. This mitigates ordinary substitution and accidental races; it is not an atomic compare-and-unlink primitive or protection against a hostile administrator, hardlink aliases, malicious trusted executable, filesystem rollback or power loss. Budget ledger tests use fake routes and receipts, not live cloud credentials.

## Autonomous router smoke

OpenCode 2.4.5, stock llama-server v1.1.1, Qwen3-1.7B-Q4_K_M on Home. Real model selected and emitted the managed tool call, with structured tool delta and terminal tool_calls finish; OpenCode returned the tool result to the model. Result planned, execution=false. One router launch; port closed and lease released. Final repeat through the reusable harness recorded journal 8703af9c-0b78-4282-8fe6-ae5b0e9532a7. An initial exploratory startup failed (test key-file newline error) and cleaned up before retry.

The harness now supports an explicit router manifest, same device/lease and distinct port, bounded provider calls and response bytes, authenticated loopback proxy, deadline and reserve checks, strict dry-run for managed tool. The router itself is real inference, even in this dry-run mode. Model generation cap is 512 tokens for this fixed tool smoke. No external provider calls or inherited credentials; static provider configuration is not OS egress isolation. This proves one prompted tool-choice task, not broad autonomous routing.

After npm run build, adapt examples/model-management/native-smoke-managed.json and native-smoke-router.json to approved absolute paths and an existing private lease directory:

    node scripts/smoke-native-opencode.mjs <absolute-opencode-executable> <absolute-managed-manifest> --router-manifest <absolute-router-manifest>

The separate --execute mode remains the deterministic host fixture plus actual managed expert/chair inference, as in W27. The flags cannot be combined.

## Additional model-quality evidence

Qwen3.6-35B-A3B Q4_K_M, stock v1.1.1, 99 requested GPU layers with all MoE experts on CPU, context 4096, KV Q8_0. Same W26 six exact-answer cases (case hash 67f116c17a6aade1fcf2f0c95a296db309cdabce3c083582ba9dface2fd8de4c), two completed runs: 6/6 and 5/6 (writing mismatch in second). Host VRAM peak 6533 MiB. Both leases released and evidence recorded; run IDs f251d5db-1359-4ca9-b791-9b8f4e8bbb3c and 2917eb05-18b5-4416-9fa2-6f45d28dd7c1. The 6/6-per-trial gate failed, so held-out cases were not dispatched, no automatic profile recommendation. Background memory differs from W26; not a controlled inter-model resource comparison.

## Acceptance limits

No automatic restart/replay or reclaim after ambiguous failure; physical Job still denied system:exec; no real cloud calls authorized. Full quality qualification and independent security audit remain open. No release or version bump.
