# W42 recovery guide

Run the diagnostic from a built checkout. Keep the externally retained SHA-256 of `plan.json`. The plan pins the manifest and identifies the device.

```bash
node scripts/inspect-w39-interruption.mjs <absolute-campaign-directory> <plan-sha256>
```

`--run-id <UUID>` supplies a candidate durable council run when legacy logs cannot identify it. `--observe-local` optionally samples process creation identities before and after the TCP owner query. Use it on the campaign's host only. Windows uses `Get-Process` and `Get-NetTCPConnection`. Linux uses `/proc`, `ps` and `ss` and may hide the owner of another user's socket. A launcher PID can belong to a wrapper around the actual listener. Inspect such ownership with the supported host tools before drawing a conclusion. Offline reports mark live observations unavailable. There is no live observer on macOS.

For a verified copy on a different path, preserve the original bytes of the campaign, its manifest, lease directory, journals, request ledger, and each referenced service receipt. Keep the original absolute paths in every record. Stage the dependencies under the copied campaign directory as follows.

| Copy location | Original evidence |
|---|---|
| `historical-evidence/manifest.json` | Manifest at the path recorded in `plan.json` |
| `historical-evidence/leases/` | Contents of the lease directory recorded in `plan.json`, including any retained lease |
| `historical-evidence/soaks/<relative-path>/result.json` | Each referenced service receipt at its original path relative to the original campaign's parent directory |

```bash
node scripts/inspect-w39-interruption.mjs <absolute-copy-directory> <plan-sha256> --historical-copy-of <absolute-original-campaign-directory>
```

Use the original path syntax of the host platform. Keep the copy in an operator-owned directory and use real directories for the staged subfolders. In this mode the inspector reads the staged files, validates the original path correlations, and refuses `--observe-local`. Copied lease and journal data describe the archived snapshot. The standalone verifier also accepts `--historical-copy-of`.

For a legacy archive without a durable request ledger, provide `--run-id <UUID>` once the archived candidate journal has been identified. The inspector binds an unreceipted generation to that candidate only when the complete ordered client request IDs and statuses agree with the terminal receipt and the journal and lease checks yield no contradiction. Requests marked `recorded-legacy-terminal-completed` have matching archived client and terminal records. They remain outside the qualified prefix. If the receipt is incomplete, the order differs, or the copied lease contradicts the cleanup claim, leave the generation open for reconciliation.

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
