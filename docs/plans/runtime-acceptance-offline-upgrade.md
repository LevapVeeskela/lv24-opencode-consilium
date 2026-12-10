# CPU-only release evidence reconstruction and offline upgrade

Scope: continue without GPU/model inference, remote device execution, cloud calls, push or release. The evidence verifier is read-only and does not attest execution independently.

## Release evidence verification

Run after building:

    node scripts/verify-release-readiness.mjs <absolute-evidence-dir> <expected-head>

The caller pins the intended HEAD. The verifier accepts a complete local-gate report only, rejects ambiguous JSON, missing/extra stages, unexpected log references, modified logs and archive bytes, mismatched TAP/Python/architecture/package summaries, incorrect MCP method slots and latency quantiles, and any claimed external release authority. It uses bounded stable regular-file reads (16 MiB ceiling for archives/logs, 1 MiB for report/MCP evidence). Trusted directory required; coordinated evidence forgery, build-origin attestation and concurrent hostile directory mutation are not covered. The build success is a recorded exit/receipt, not independently recompiled by the verifier. It never grants release authorization.

The existing 71fdf11c127a818d327b38e4716fd42cb34954d7 report at D:/TEMP/consilium-release-readiness-WEKNC0 was successfully reconstructed from 12 stage log files, the npm archive and 1024 MCP records. Report SHA-256 680fe7c11cbd295be99e8f2ca2e5625ecf5b8ed9748d7ed65a3bee7a2726779b; archive SHA-256 ff57f3071088aaf9db343ef69cc24c583c6b6c15450e1eb5eac8b85c59f69853. All 1109 recorded test cells accounted for (1105 passed, 4 skipped, 0 failures). No claim that the earlier report qualifies a later source revision.

## Offline upgrade

    npm run package:upgrade -- <old-absolute-tgz> <old-sha256> <new-absolute-tgz> <new-sha256>

This gate is scoped to 1.13.0 -> 1.14.0. Requires explicitly selected trusted archives and matching hashes. It copies bounded archive bytes to a fresh private consumer, installs with npm offline/ignore-scripts/audit-off and isolated home, configuration and cache, verifies old CLI version, upgrades, checks new version/help and all 22 public imports plus private worker syntax. Sentinel config and artifact files must remain byte-identical. Does not touch global npm installation or real workspace, and does not establish semantic migration or compatibility of all persisted user data. Package code is trusted, not sandboxed. Receipt and pinned copied archives retained; consumer/home/cache removed.

Prior verified archive 71fdf11 passed the real upgrade. Evidence D:/TEMP/consilium-offline-upgrade-sMS0aI/upgrade-evidence.json, SHA-256 f034a35fab2c892e938038e4e54d94dcb8bada895a93fea977eaa98547097612. Old SHA-256 592ef6c9db939e0a8e6d28b272f0c1257e2cc89575013ef26a78f4b4605add76 (previously retained local 1.13.0 archive, not independently retrieved from npm).

## Budget checkpoint interleaving

A stop marker is checked again after the reservation and checkpoint become durable, before returning admission authority. If a stop appeared during checkpoint publication, retain the reservation and deny dispatch. A deterministic test inserts the marker exactly at checkpoint rename. This narrows the race; a marker arriving after the final check cannot revoke previously admitted operations, and no atomic transaction with a remote API exists. Whole-directory rollback remains outside the trusted-directory design.

Targeted Windows 24/24 PASS. Independent audit, live tests, hosted CI and release authorization remain unverified. The next exact-source report and upgraded package receipt are generated outside the repository to avoid changing the source SHA after qualification.
