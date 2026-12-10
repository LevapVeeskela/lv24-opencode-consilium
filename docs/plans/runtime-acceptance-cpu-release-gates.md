# CPU-only MCP saturation, RDC receipt correlation and release gates

Scope: no model inference, physical remote execution, paid API calls, push, publish or release. Local mock and real subprocess protocol tests only.

## MCP admission and output limits

The existing 16 pending tool-call limit remains. A shared 8 MiB serialized-input budget now covers queued/active tool and control requests. Control requests have a 32 total pending-ID limit. Request IDs are bounded to 256 UTF-8 bytes; valid no-reply notifications do not accumulate asynchronous handlers. Individual input frames remain bounded to 4 MiB. Individual output frames are capped at 4 MiB; oversized responses become explicit errors, oversized notifications are discarded. If the writable output buffer would exceed 8 MiB or is broken, the server stops admission, cancels active work and closes the output stream instead of accumulating further writes. These limits bound serialized input/output, not the total process heap, parsed object expansion, or memory used by individual tool implementations.

Regression tests include a third 3 MiB queued call refused below the count cap, Unicode ID boundaries, and a deliberately stalled Writable. The stalled client is disconnected before crossing the output byte ceiling. MCP/RDC/hybrid target: 72/72 PASS.

## RDC event correlation

Require unfiltered event pages (includeThinking=true) and contiguous sequence/cursor coverage. Thinking events are discarded, not forwarded, logged or stored by the adapter. A gap cannot silently conceal a tool event. Terminal status, exit code and total-event count cannot change across terminal pages. Invalid pagination, a contradictory continuation or an ambiguous stop response suppresses the answer; attempt a stop only for the already-correlated run ID. The gateway rejects ambiguous JSON, invalid UTF-8 and malformed RPC notifications. This deliberately fails closed if a gateway uses filtered/non-contiguous cursors; only the declared RDC contract and synthetic contiguous fixtures have been tested. Physical gateway interoperability and actual remote read-only enforcement remain unverified.

## Real MCP stdio endurance

Run node scripts/soak-mcp-stdio.mjs --execute. Dry-run is default. Four fresh isolated CLI processes, 16 waves of 16 requests each; per wave eight ping, four tools/list and four consilium_list_agents. All read-only local requests, no execution tools. Every response is correlated by request ID and checked before proceeding. Require a zero exit and no pending request per process. Original Windows drill: 1024/1024, 4/4 process exits, elapsed 1227 ms, p50/p95 1/3 ms. Source D:/TEMP/consilium-mcp-soak-MLnDS8/result.json; SHA-256 5c1dc96897124ae578ea7f3390e69f1efaf8b08fd1dd95b1ad9759b788150f97. Local protocol latency only, not inference throughput or a heap leak guarantee.

## Exact-source local release readiness

Run from a clean checkout: npm run release:readiness -- --execute (without --execute, print plan only). Requires local Node/npm, TypeScript build dependencies, Git and Python. It records HEAD and tree before the build and verifies that the checkout stays clean with the same HEAD/tree afterward. Runs build, full JS/TS suite with TAP counters (prior 1102-test floor, exact platform-specific skip identities and reasons), Python tests, strict architecture gate, reproducible offline npm archive with all public imports, and fresh MCP stdio drill. Retains local stage logs and SHA-256 digests, the exact npm tarball, MCP evidence and report.json in a unique temporary directory. No npm publish or remote Git actions. Bounded subprocess timeouts, fail closed on missing stage results, no automatic retry. A timeout is not proof of entire descendant cleanup.

The summary always sets releaseReady=false and releaseAuthorized=false. External checks are explicitly unverified: hosted final-SHA CI, independent security/architecture review, independently controlled validation and sealed holdout, real model autonomy/optimization, physical cluster, authorized live provider trials, long-duration inference soak and operator release authorization. Local success does not certify external checks. Clean source snapshots and hashes are not cryptographic attestation of the execution environment or concurrent filesystem integrity.
