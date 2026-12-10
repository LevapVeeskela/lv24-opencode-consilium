# W27 consolidated acceptance: atomic ownership and native host

Base W26 3e55cf4. W26 CI 48429001538: Linux and macOS passed, Windows had three Job launcher failures. W27 uses an atomic Windows job-list process-creation attribute (Windows 10+), fixed OS PowerShell, UTF-8 request encoding, canonical TEMP/TMP and a numeric compilation-failure stage. It never falls back to launching an uncontained model. The exact cause of the hosted Windows failure was not independently isolated; verify the new CI.

## Ownership and failure evidence

- Windows: create suspended with PROC_THREAD_ATTRIBUTE_JOB_LIST, then resume; no separate AssignProcessToJobObject gap. KILL_ON_JOB_CLOSE remains in effect. The wrapper confirms zero active processes on normal cleanup. Abrupt wrapper death killed a listening owned child, but missing terminal receipt was correctly NOT treated as confirmed cleanup. Coordinator death killed a listening grandchild.
- POSIX: private detached watchdog process group, checks its own PGID through fixed /bin/ps before starting. EOF / owned child exit terminates its own group (never a saved PID). Graceful group TERM is followed by bounded group KILL. Parent makes a bounded read-only group-disappearance observation before lease release. A direct invocation in a shared caller group refuses execution. No guarantee for descendants escaping the group, or simultaneous watchdog death; retain ambiguous leases. Linux WSL tests passed including coordinator death and listener closure; macOS requires CI. The separately launched managed council worker is not covered by the server ownership group.
- Native host failure summaries expose only bounded phase counts and known failure stages, not task/answer, paths, or arbitrary errors.

## Native OpenCode V2.4.5 acceptance

Authenticated private loopback server reported local consilium plugin active (server=true). Registration polling is required because a one-shot standalone API request can return before plugin setup finishes. HTTP Basic uses username opencode and a freshly generated temporary password (not saved in evidence).

Real host tool dispatch was driven by a deterministic loopback OpenAI-compatible provider (no cloud inference, no provider credentials). The first 128-token attempt returned a partial deliberation; its lease was released. The repeated attempt with 512 tokens, 60s per-phase deadline and 40s request timeout completed through the real native managed tool: Expert 63 input / 65 output tokens, Chair 196 input / 316 output; same resident session, one Ternary-Bonsai-2.5-27B PrismML CUDA launch. Both receipts completed, owned process exited, lease released, evidence recorded. Journal 4820a312-f484-45c2-81d5-d97702c6c870. OpenCode and fixture also stopped. This is native tool dispatch with actual managed local inference, NOT evidence of a real model autonomously deciding to call the tool.

Reproduce from repository after npm run build:

    node scripts/smoke-native-opencode.mjs <absolute-opencode-executable> <absolute-managed-manifest>

Dry-run is default. Add --execute for real local inference on the operator-approved one-profile, one-expert-and-chair resident manifest. The fixture restricts provider use to its loopback endpoint and does not inherit credentials or global config. This is not OS-enforced egress isolation. The new reusable harness dry-run passed in the installed OpenCode host. Use a sufficiently large output limit and a private, approved device lease; do not lower admission reserves to force a run.

## Remaining

Physical Job still lacks system:exec authorization; no cloud credentials or paid calls authorized. Automatic service restart is not claimed (no silent replay or reclaim after uncertain failure). Full model quality qualification, native autonomous routing, POSIX escaped-descendant containment and final hosted CI remain separate gates. Version stays 1.14.0; no publish or release.
