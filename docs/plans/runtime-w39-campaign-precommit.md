# W39 campaign precommit

The original campaign used an external multi-generation runner. A new stage
starts from a clean, built source checkout and an operator-reviewed request.
Choose a fresh evidence directory. Keep the printed plan digest separately.

```bash
node scripts/prepare-w39-endurance.mjs <absolute-request.json> <absolute-new-campaign-directory>
node scripts/prepare-w39-endurance.mjs --verify <absolute-campaign-directory> <plan-sha256>
node scripts/verify-w39-endurance.mjs <absolute-campaign-directory> <plan-sha256> --allow-incomplete
```

The request contains `schemaVersion: 1`, `stage` (`smoke`, `load` or
`endurance`), an absolute `manifest` path, `targetSeconds`,
`maxGenerations`, and `limits`. The limits specify `pollIntervalMs`,
`minRamFreeMiB`, `minVramFreeMiB`, `maxGpuTempC` and `maxHostCpuPercent`.
Choose the limits for the actual host, profile and approved maintenance window.
Smoke is one generation. Each generation uses the existing 12-task local
service drill with one service start.

Preparation saves the exact request and manifest. The plan binds their
SHA-256 digests, the source commit, compiled inventory, service drill, model
and binary. It also records the case and configuration hashes used by W42.
The first verification checks the pinned inputs against the local checkout
and compiled output. The endurance verifier reports a zero-generation prefix for a newly prepared
directory. A prepared plan grants no execution authority.

The execution harness still needs to enforce this plan, record live
telemetry and publish durable generation checkpoints. Reconcile the original
W39 interruption and obtain operator authorization before any live stage.
