
# W25 runtime acceptance audit

Scope: local managed runtime, launch cleanup, placement qualification,
CLI/MCP/plugin interfaces and distribution. This checkpoint does not
claim an unrestricted production-ready multi-host/cloud deployment.

| Gate | Disposition |
|---|---|
| Standard deliberation with local phase switching | Implemented; live expert/debate/chair; judge/skeptic/revision synthetic only. |
| Consecutive phase residency | Implemented; live mixed council and MCP stdio evidence. |
| Resource admission and cleanup | Implemented for cooperating device leases; direct-child exit and bounded loopback closure observation; foreign listener remains untouched. |
| Crash recovery | Partial: fsynced intent/event journals, read-only diagnosis, simulated pre-spawn coordinator crash. No automatic reclamation or OS-backed process-tree containment. |
| Placement optimization | Implemented bounded matched studies, held-out gate, explicit resource ceilings. Real MoE and KV/context studies; recommendation advisory only. |
| General model quality and identity | Partial: small exact-answer/retrieval sets; no full corpus or full weights/libraries attestation. |
| Foreground service | Authenticated bounded queue, status and graceful stop. No indefinite supervisor or automatic restart. |
| Interfaces | CLI and real MCP stdio; native plugin API registration tested, actual OpenCode host execution not qualified. |
| Physical cluster | Blocked by Job system:exec authorization; Home-only execution. |
| Cloud qualification | Not run: credentials and explicit paid-call consent required. |
| Distribution | Same-build reproducible archive, offline clean install and exports/CLI smoke on Home; manual cross-OS workflow prepared, not run; no publish. |

Remaining work is bounded by the unresolved acceptance gates above.
Do not count unavailable multi-host/provider tests as passed. Do not
silently add indefinite daemons, arbitrary downloads, destructive
lease recovery, or paid inference. The current version stays 1.14.0.
