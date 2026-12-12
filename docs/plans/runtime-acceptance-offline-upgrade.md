# CPU-only release evidence reconstruction and offline upgrade

Scope: continue without GPU/model inference, remote device execution, cloud calls, push or release. The evidence verifier is read-only and does not attest execution independently.

## Release evidence verification

Run after building:

    node scripts/verify-release-readiness.mjs <absolute-evidence-dir> <expected-head>

The caller pins the intended HEAD. The verifier accepts a complete local-gate report only, rejects ambiguous JSON, missing/extra stages, unexpected log references, modified logs and archive bytes, mismatched TAP/Python/architecture/package summaries, incorrect MCP method slots and latency quantiles, and any claimed external release authority. It uses bounded stable regular-file reads (16 MiB ceiling for archives/logs, 1 MiB for report/MCP evidence). Trusted directory required; coordinated evidence forgery, build-origin attestation and concurrent hostile directory mutation are not covered. The build success is a recorded exit/receipt, not independently recompiled by the verifier. It never grants release authorization.

The existing 71fdf11c127a818d327b38e4716fd42cb34954d7 report at D:/TEMP/consilium-release-readiness-WEKNC0 was successfully reconstructed from 12 stage log files, the npm archive and 1024 MCP records. Report SHA-256 680fe7c11cbd295be99e8f2ca2e5625ecf5b8ed9748d7ed65a3bee7a2726779b; archive SHA-256 ff57f3071088aaf9db343ef69cc24c583c6b6c15450e1eb5eac8b85c59f69853. All 1109 recorded test cells accounted for (1105 passed, 4 skipped, 0 failures). No claim that the earlier report qualifies a later source revision.

## Offline upgrade and rollback

    npm run package:upgrade -- <old-absolute-tgz> <old-sha256> <new-absolute-tgz> <new-sha256>

Supply two trusted, explicitly pinned archives with stable versions and use the newer one as the candidate. The gate installs into a fresh private consumer with an isolated home, configuration and cache. npm stays offline with lifecycle scripts and audit disabled. The gate checks the new CLI, help, all 22 public imports and private worker syntax, then uninstalls the candidate and checks that every installed CLI shim is gone. It reinstalls the pinned old archive and verifies the CLI and legacy data through the restored package.

The fixture's config, sentinel, artifact and reliability files must remain byte-identical through upgrade, uninstall and rollback. `upgrade-evidence.json` records the installed version pair and rollback result. The scratch consumer, home and cache are removed and the receipt and copied archives are retained. The gate leaves the global npm installation and real workspace untouched. Package code runs with the operator's privileges and compatibility evidence applies to the tested pair.

Prior verified archive 71fdf11 passed the real upgrade. Evidence D:/TEMP/consilium-offline-upgrade-sMS0aI/upgrade-evidence.json, SHA-256 f034a35fab2c892e938038e4e54d94dcb8bada895a93fea977eaa98547097612. Old SHA-256 592ef6c9db939e0a8e6d28b272f0c1257e2cc89575013ef26a78f4b4605add76 (previously retained local 1.13.0 archive, not independently retrieved from npm).

## Budget checkpoint interleaving

A stop marker is checked again after the reservation and checkpoint become durable, before returning admission authority. If a stop appeared during checkpoint publication, retain the reservation and deny dispatch. A deterministic test inserts the marker exactly at checkpoint rename. This narrows the race; a marker arriving after the final check cannot revoke previously admitted operations, and no atomic transaction with a remote API exists. Whole-directory rollback remains outside the trusted-directory design.

Targeted Windows 24/24 PASS. Independent audit, live tests, hosted CI and release authorization remain unverified. The next exact-source report and upgraded package receipt are generated outside the repository to avoid changing the source SHA after qualification.

## Persisted v1 compatibility extension

The upgrade drill now generates an actual artifact and reliability snapshot using the retained 1.13.0 package writers before installing 1.14.0. The new reader must return the same complete version-1 artifact, list its ID, read the expected attempts/success/latency counters, and leave the serialized files byte-identical. This remains a bounded synthetic compatibility fixture, not a claim about every possible historical workspace. First extended upgrade to the c7a502c archive passed; evidence D:/TEMP/consilium-offline-upgrade-7UdIiS/upgrade-evidence.json.

Reliability model identifiers use own properties rather than inherited JavaScript prototype entries. Reads are bounded to 1 MiB and reject ambiguous JSON; corrupt statistics still fall back to empty advisory state, not execution authority. Artifact saves validate shape/version and size before allocating a run directory, cap collision attempts, and make reserved DOS expert filenames portable. Explicit run.json loading validates the directory ID; list reads validate the complete record. The initial targeted suite caught a changed malformed-shape diagnostic; corrected validation order, rerun 42/42 passed. No guarantee against arbitrary concurrent malicious filesystem mutation.

Job was online when queried, but a read-only system command was denied by the device policy (SCOPE_DENIED, full_autonomous required). No attempt to bypass the policy, no physical cluster qualification.
