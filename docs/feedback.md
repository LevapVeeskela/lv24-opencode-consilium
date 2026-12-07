# Feedback and cost calibration (W3.6)

The feedback loop is explicitly operator-controlled. It does not fine-tune models,
silently import history, treat model agreement as truth, or change configuration.

## Build a local manifest

Save a run with findings and artifacts enabled. Inspect its run.json, including
metadata.evidenceGraph.claims and metadata.modelAttempts. Compute the SHA-256
of the exact run.json bytes (PowerShell Get-FileHash -Algorithm SHA256 or
sha256sum). Place the manifest within a directory containing the referenced
artifacts. Paths must stay inside that directory, including resolved symlinks.
Use lowercase hashes. Each artifact must be valid UTF-8 JSON, at most 16 MiB;
the total input limit is 64 MiB, with up to 200 runs.

Example manifest (replace placeholders with actual SHA-256 and claim ID):

```json
{
  "schemaVersion": 1,
  "runs": [
    {
      "artifact": "runs/example/run.json",
      "sha256": "<actual artifact SHA-256>",
      "annotations": [
        {
          "claimId": "<actual evidence graph claim ID>",
          "reviewer": "reviewer-1",
          "origin": "human",
          "verdict": "confirmed"
        }
      ]
    }
  ]
}
```

```bash
consilium feedback --feedback-file feedback.json --json > feedback-report.json
```

Each annotation refers to an existing claim. Duplicate exact runs and annotations
are deduplicated; conflicting versions of the same run ID or contradictory
annotations by the same reviewer fail. Different reviewer verdicts on the same
claim become conflicted, not a majority vote. Unreviewed claims, uncertain
labels, and disagreement remain separate. Only exact requested and observed
model identity is attributed to a reporting role; repeated assertions of one
claim by one model-role pair count once. These are reviewed reported claims,
not recall estimates (missed claims are not represented). Human origin and
reviewer labels are operator declarations, not authenticated identities.
The report omits task text, raw evidence and reviewer IDs; run and model IDs
and aggregate counts remain visible. Hashes bind the supplied content but do
not establish trusted provenance or independent trials.

## Calibrate budget estimates

Add a calibration object to the manifest:

```json
{
  "cohort": "my-review-runtime-v1",
  "limitMicros": 1000000,
  "phaseModels": {
    "expert": ["ollama/model"],
    "chair": ["ollama/model"]
  },
  "protect": ["chair"],
  "minRuns": 5,
  "minAttempts": 5,
  "marginPercent": 25
}
```

The example is illustrative, not measured provider pricing. Use comparable
runs (same task distribution, runtime, versions, context and settings);
the cohort label is operator-declared, not verified by the engine. Each
specified phase/model must have sufficient distinct run IDs and attempt count,
complete nonnegative cost and exact observed identity. Failed attempts with
known cost are included; unavailable identity, missing cost, missing ledgers,
and unattributed attempts may block calibration. Reported maxima are
increased by the explicit margin and rounded upward to micro-USD. The output
calibration.policy is a candidate reservation policy. No policy is returned
if requirements or protected slots cannot be satisfied; exit code 1 indicates
abstention. Actual future spend is not guaranteed by historical maxima.

The generated policy includes phaseModels (exact model IDs per phase).
Pass calibration.policy explicitly via --budget-policy JSON, trusted config
budgetPolicy or MCP budget_policy. Admission rejects missing or uncalibrated
model IDs before dispatch, including fallback and retry. A policy without
phaseModels retains the prior manual phase-only behavior. Configure all
phases and models that may execute. Model binding is requested-ID binding,
not proof of actual model weights or provider-side spending.

## Human-reviewed routing guard

Optional manifest routingReview example:

```json
{
  "corpusHash": "<actual benchmark corpus SHA-256>",
  "arm": "single-agent",
  "role": "expert",
  "agent": "build",
  "minReviewedRuns": 5,
  "minReviewedClaims": 10,
  "minRejectedRuns": 3,
  "maxRejectedFraction": 0.3
}
```

```bash
consilium models --intelligence benchmark-a.json --intelligence benchmark-b.json --route-policy routing-policy.json --feedback-file feedback.json --json
```

The explicit scope must match the routing policy corpus and arm. The operator
declares that these human-reviewed artifacts are relevant to that scope;
the artifact format cannot verify equivalence to a benchmark corpus.
Only confirmed and rejected claims count in the denominator, and only exact
model-role attribution is used. A candidate is excluded when both review
minimums are met, rejection occurs in at least the specified distinct runs,
and its rejected fraction exceeds the threshold. Conflicted and uncertain
labels do not count as decisive. Sparse feedback cannot promote a model or
override benchmark eligibility, identity or local-only constraints.
The router records the feedback hash and exclusion reason separately, without
altering benchmark scores. No fallback is inferred; no eligible candidate
means abstention. This guard is explicit in the advisory model router, not
automatic expert-roster mutation or online model training.

## Remaining research and operational work

Validate on real model outputs with independent annotation and held-out
datasets. Feedback artifacts can be forged or selectively sampled; hashes
alone are not authentication. Cost estimates do not account for future
provider changes or hidden tool calls. Keep human decisions, benchmark
ground truth, operational reliability and provider telemetry separate.
