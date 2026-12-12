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

The campaign journal reserves a prepared directory once. Generation logs are
synced as they arrive. A checkpoint appears only after its complete receipt
and durable request records verify against the earlier prefix. The terminal
result is derived from the committed prefix. An unreceipted generation or a
missing terminal result still requires reconciliation. Never reuse the same
campaign directory after the run has started.

The source-controlled runner connects the prepared campaign and journal to the
same one-generation drill. New plans bind the multi-generation runner and
telemetry schema. Historical receipts remain readable without telemetry.

```bash
node scripts/run-w39-endurance.mjs <absolute-campaign-directory> <plan-sha256>
# LIVE ONLY after history reconciliation and explicit resource authorization:
node scripts/run-w39-endurance.mjs <absolute-campaign-directory> <plan-sha256> --execute --history-reconciled --resource-approved
```

Without flags the command verifies inputs without launching a model. The
execution flags are operator attestations, not independent proof of approval
or reconciliation. Use an exclusive maintenance window and the managed
service's normal device admission. The runner currently requires a single
NVIDIA GPU visible to nvidia-smi; missing or ambiguous telemetry stops
admission. It samples host CPU, available RAM, free VRAM, GPU temperature and GPU utilization
before, during and after a generation, records authenticated queue snapshots
between jobs and records job throughput and per-request wall latency (not
token throughput). Generation logs retain the historical format; separate
synced telemetry records are bound to the generation receipt by SHA-256.
A sample, journal or checkpoint failure stops the campaign. Cancellation
requests cleanup and never replays a generation. New plans use telemetry
version 4. GPU utilization is a mandatory observation (0–100%), not an
admission ceiling: full utilization is expected during inference. A missing,
malformed or ambiguous device observation stops the campaign. Version 2
retains its original cadence, RSS and resource verification requirements; version 3 additionally retains its GPU utilization checks. Consecutive host samples within each generation must stay within
the pinned polling interval plus the five-second observation timeout. The
verified samples must span the full drill duration. Every next generation
must begin at or after the previous generation's last sample. The campaign
summary must cover its last recorded terminal sample. The verifier reports the
coordinator's initial, peak and terminal RSS and the corresponding growth
per generation and across the verified prefix. These readings cover the
coordinator process. The report also summarizes initial, minimum and final
free RAM/VRAM, peak and final consumption deltas relative to the initial
sample, peak host CPU utilization and peak GPU temperature, and for v3/v4 peak
GPU utilization, per generation
and across the verified prefix. These are sampled host-wide values, not
continuous maxima or model/worker attribution. Negative final consumption
deltas indicate more free memory than at baseline, not a negative allocation.
Model processes and other host workloads are reflected in the host and GPU
free-memory readings. Legacy plans remain readable with their original
evidence requirements.

The managed launcher also exposes an optional identity for its actual child
process, rather than the Job helper or POSIX watchdog PID. Windows uses the
creation FILETIME of the created process; Linux uses the boot ID and process
start ticks after checking its parent. A read-only RSS observer verifies the
identity around each sample (Windows Working Set, Linux VmRSS). An exited,
inaccessible or mismatched process is never reported as zero RSS. Synthetic
owned-child and stale-identity checks pass on Windows and WSL. Version 4
registers actual model and worker targets through the in-process supervisor
hook and attempts asynchronous RSS observations at a 500 ms interval, up to
600 per target, while its owner is active. It drains outstanding observations
before sealing each generation. Windows measurements use bounded PowerShell
queries and Linux uses procfs. This overhead is not yet qualified on hardware.

The process-memory telemetry envelope contains one model and twelve worker
records, tied to the exact run, wrapper launch, profile or request ID and
actual child identity. The terminal managed-council receipt records those
targets; its exact SHA-256 is bound in the generation receipt. The verifier
correlates the target records with the durable terminal, launch events and
request ledger, rejects identity mismatches and zero RSS, and derives per-role
coverage, sample counts and first/peak/last observed RSS. Unmeasured or very
short-lived targets are explicit; they do not erase otherwise verified jobs
but leave process-memory coverage incomplete. Even complete coverage means
at least one valid observation per target, not continuous monitoring. Peak
trends compare separately launched generations and exclude a role's
incompletely measured generations. The slope and delta are descriptive, not
evidence of a memory leak. Per-process VRAM and real-model sampling accuracy
and overhead remain unqualified. No process identity or RSS observation
grants termination authority.

Reconcile the original W39 interruption and obtain operator authorization
before any live stage. The live runner has not yet been qualified on hardware.

The verifier reports the pinned `stage`, or `null` for plans that predate
stages. `enduranceCompleted` describes completion of that specific campaign.
Endurance acceptance requires the `endurance` stage and the approved load
and duration.
