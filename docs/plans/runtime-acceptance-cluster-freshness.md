# W37 CPU-only cluster freshness and uncertain receipt qualification

Scope: no physical model execution, remote task dispatch, paid API call, push or release. Real gateway device and root enumeration only. Home and Job were online and Job advertised a system root. This does not establish execution authority: the previous Job system probe returned SCOPE_DENIED (full_autonomous required). No repeat command on Job and no policy bypass.

Local inventory timestamps the beginning of sampling rather than the end of provider probes. The coordinator requires a valid remote sampledAt and strict JSON. The sample must not be earlier than five seconds before the coordinator request or later than five seconds after receipt; request duration must not exceed 30 seconds. Store the earlier of the remote sample time and local request start rather than renewing age at receipt. Dispatch checks device identity and the 30-second freshness limit again. Reject coerced GPU statuses and impossible CPU parallelism. Excessive clock skew may deny otherwise valid nodes. This is not authenticated telemetry, clock synchronization or an atomic memory reservation.

External role history reads use strict JSON and stable bounded regular-file snapshots (4 KiB). Ambiguous duplicate status fields are ignored as malformed. History is advisory.

The synthetic RDC integration includes stale telemetry refusal, low memory, success, replaced lease, lost start, and two queued tasks on the same execution group after unconfirmed lease release. Exactly one remote start occurs; the second task is refused without launching and the fixture lease remains. Only fixture leases are removed between test cases. No production retained lease is modified.

Windows targeted 44/44 passed after correcting the stale-scenario assertion (first 43/44). Exact-source final report generated outside the repository. Independent review, physical Job qualification, GPU experiments, cloud trials and hosted CI remain open.

Node 20 exposed repeated EBUSY in the CLI fixture cleanup despite successful RPC assertions. Stdio transport now waits for its own process close, first attempting EOF shutdown on success, then bounded forced termination if needed. Detached Windows taskkill helper uses a stable cwd rather than the disposable workspace. Direct child-exit regression passed; final Node 20 extended target 66/66. This does not attest arbitrary descendant cleanup or remote-agent termination. One intermediate patch attempt failed its exact-match assertion before writing and was corrected.
