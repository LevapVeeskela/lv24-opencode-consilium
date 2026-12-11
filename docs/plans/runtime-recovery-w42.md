# W42 recovery guide

Run the diagnostic from a built checkout on an operator-owned copy of the campaign. Keep the externally retained SHA-256 of `plan.json`. The plan pins the manifest and identifies the device. Paths inside historical evidence refer to the original manifest, lease directory and generation receipts. Preserve these references when preparing a read-only copy.

```bash
node scripts/inspect-w39-interruption.mjs <absolute-campaign-directory> <plan-sha256>
```

`--run-id <UUID>` supplies a candidate durable council run when legacy logs cannot identify it. `--observe-local` optionally samples process creation identities before and after the TCP owner query. Use it on the campaign's host only. Windows uses `Get-Process` and `Get-NetTCPConnection`. Linux uses `/proc`, `ps` and `ss` and may hide the owner of another user's socket. A launcher PID can belong to a wrapper around the actual listener. Inspect such ownership with the supported host tools before drawing a conclusion. Offline reports mark live observations unavailable. There is no live observer on macOS.

The JSON report includes the pinned campaign, manifest digest, generation, durable run and lease IDs, case and configuration hashes, classified requests, and observed terminal and cleanup evidence. A valid read-only inspection can report active, partial, unresolved or contradictory execution. Exit code 2 reports a problem opening or validating the campaign itself. Check `recoveryPlan.state` and `recoveryPlan.disposition` on every invocation, including exit code 0.

| State | Evidence |
|---|---|
| `confirmed-completed` | All generation receipts and the campaign summary reconcile under the pinned plan. |
| `confirmed-failed` | The campaign recorded a validated failure and the verified prefix carries forward. |
| `confirmed-interrupted` | A linked run records cancellation and terminal cleanup. The campaign still needs reconciliation. |
| `partial-execution` | Current-generation requests have correlated completion evidence and the campaign still lacks qualification. |
| `active-execution` | A linked generation has a matching retained lease, a stable recorded coordinator creation identity and a confirmed service listener owner. Legacy PID hints can surface possible reuse. |
| `execution-unconfirmed` | Evidence is insufficient to classify execution. Missing PIDs, ports or lease alone leave cleanup unproven. |
| `contradictory-evidence` / `evidence-corrupt` / `evidence-unavailable` | Recover evidence or obtain an approved run-specific operating decision before any state change. |

Managed service requests claim a UUID exclusively within one device and one persistent, operator-private ledger directory. The claim is synced before queuing. Normal completion is recorded before the caller can receive a success response. Restarting a listener with the same ledger preserves its duplicate detection. An incomplete claim blocks another admission with the same ID. Reuse the original request ID when reconciling an uncertain submission. Moving or discarding the ledger, changing the device identity, or submitting under a new ID defeats the identity binding. The guarantee covers cooperating processes and process interruption on the same ledger. Power-loss durability, shared filesystems, exactly-once execution and recovery after ledger loss require separate guarantees.

The inspector only reads evidence and optional host observations. `retryAuthorized` and `leaseReleaseAuthorized` are always `false`. Preserve the source evidence and retained lease. Manual intervention requires verified ownership, independent cleanup evidence and explicit operator approval.
