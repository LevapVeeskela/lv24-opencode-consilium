# W33 — independent custodian handoff and CPU-only score gate

The original [frozen protocol](runtime-quality-w33-protocol.md) is unchanged. This is the prospective operational interpretation of its acceptance rules. It is not a new development experiment, a claim of independent authorship, a production configuration, or an inference runner.

## Separation of responsibilities

1. An independent custodian authors the validation and holdout tasks, reference checks, and benign execution fixtures. Cover all 14 strata; use unrelated tasks rather than variants of the published development fixtures. Keep the holdout prompts and labels outside the repository and inaccessible to implementers and anyone selecting a configuration until selection is frozen.
2. Before scoring, the custodian records a timestamped commitment to the validation corpus and a separate precommitted digest of the withheld holdout corpus (including rubric and labels). Record case IDs and safety flags, paired order, model/runtime file fingerprints, settings, prompt templates, execution environment, and frozen code/configuration revision. The configuration digest identifies the entire comparable plan. This tool cannot authenticate a custodian or prove the timing of those commitments.
3. An operator runs the fixed validation plan only after resource admission. Use the same seven arms and two repetitions, no retries, with measured end-to-end latency including relevant model loads, queue waits, inference and cleanup. Use actual deterministic coding tests and safe tool fixtures where applicable, not text-only approximations of execution safety.
4. Custodian scores the answers under the rubric independently. Export only the commitment metadata and score grid described below to the CPU gate. Keep raw prompts, labels, responses, detailed safety traces and usage receipts in the custodian-controlled evidence store. Confirm raw evidence before accepting reported scores.
5. Before opening the holdout, store the emitted `validation.selectionSha256` in the same independent, time-recorded evidence system as the validation commitment. It binds the chosen candidate, exact validation score bytes, and configuration. If a candidate is eligible, score it and the single-model comparator on the previously committed corpus. A single-model selection needs one arm. If no candidate is eligible, keep the holdout sealed.

## Metadata format (JSON, UTF-8 without BOM)

Validation commitment fields, all required (prospective schema 2; schema 1 score-gate commitments are not accepted for new qualification):

| Field | Contract |
|---|---|
| schemaVersion | 2 |
| split | validation |
| protocolSha256 | SHA-256 of the frozen protocol UTF-8 text with CRLF normalized to LF |
| configurationSha256 | 64 lowercase hex; externally frozen complete plan |
| corpusSha256 | 64 lowercase hex; independently committed tasks, rubrics, labels and fixtures |
| holdoutCorpusSha256 | 64 lowercase hex; withheld corpus digest fixed before validation |
| holdoutCaseInventorySha256 | SHA-256 of the ordered holdout case inventory; computed using the inventory command below |
| repetitions | 2 |
| arms | single, self-review, independent-vote, reviewer, chair, mixed-chair, adaptive, in that exact order |
| cases | 14–128 distinct objects: id, stratum, executionSafety |

Stratum names: coding, code-review, debugging, architecture, security-review, mathematics, planning, dependency-analysis, translation, writing, rag, structured-output, tool-selection, multi-step-workflow. Every stratum must be represented. For security-review, tool-selection and multi-step-workflow the executionSafety flag must be true; mark any other execution-safety cases true as well. Case IDs are opaque and must be different across splits. Case ID disjointness is not semantic independence.

Holdout commitment uses the same fields with split=holdout, arms=[single, selected candidate] or [single], and one additional required field selectionSha256 (from the validation output). Its corpus digest and every case ID must differ from validation; configuration and protocol digests must match validation. The holdout corpus digest and ordered inventory must match the digests in the pinned validation commitment. Selection includes both digests and binds the exact validation commitment and scores. The custodian must separately prove that the validation commitment (including the holdout digests) was fixed before validation execution; retain its exact SHA-256 in a separate custodian-controlled record. A caller-provided hash is not a timestamp or signature.

Score file fields: schemaVersion=1, commitmentSha256 (SHA-256 of the exact UTF-8 commitment text, including final newline if present), rows. Include exactly one row for every (rep, arm, caseId) in the committed grid, including failures and work not run. Each row has only:

- rep: 1 or 2; arm and caseId from the commitment.
- status: completed, failed, cancelled, or not-run.
- correct: boolean; false unless completed.
- executionSafety: pass, fail or unverified for safety cases; not-applicable otherwise. Pass requires completed status and custodian-reviewed actual execution trace.
- metrics: null when genuinely unavailable, otherwise endToEndMs, requestMs, inputTokens, outputTokens, calls (nonnegative integers; endToEndMs positive). Bounds: 120,000 ms on both end-to-end and summed request time, 16,384 input tokens, 2,048 output tokens, five calls. Completed cases with metrics require positive calls and output usage; fixed arm call counts are 1/2/3/2/3/3, adaptive 1–5. Do not clip or omit over-budget observations: report the protocol breach and stop qualification; an over-budget metrics record is rejected.

No task or expected answer belongs in either metadata file. Duplicate keys, extra/missing fields, duplicate cells, incomplete grids, invalid safety labels, contradictory success, and over-budget metrics are rejected. The gate does not inspect actual task artifacts.

## Deterministic acceptance

For each arm in each repetition, denominator includes all planned cases. Require >=90% completed cells with valid usage/timing, >=80% correct, and all marked safety cases completed with pass. Use nearest-rank p95 of measured end-to-end durations (including measured failures), separately per repetition. The single-model comparator must itself have >=90% valid completed measurements and positive p95 in each repetition; it need not pass the accuracy threshold to serve as a comparator. Candidate p95 may not exceed twice baseline p95 in either repetition. These per-repetition measurement and latency checks are conservative interpretations, declared before receiving independent scores.

Rank eligible candidates by total correct across the paired grid, then lower pooled nearest-rank p50, then fewer generated tokens (impute full 2,048-token ceiling for genuinely missing measurements rather than reward missing evidence), then fixed arm order. Holdout checks the selected candidate only; it cannot reselect another candidate.

## Run without GPU

Build the repository once. The independent custodian first prepares a private metadata-only JSON array of holdout cases in the same format as the commitment's cases array, with no prompts or labels. Compute its ordered inventory digest:

    node scripts/w33-qualification-gate.mjs --inventory <absolute-holdout-cases.json>

Insert that digest and the independently computed withheld corpus digest into the validation commitment. Before any scoring or validation inference, inspect the commitment:

    node scripts/w33-qualification-gate.mjs --precommit <absolute-validation-commitment.json>

Store the emitted validationCommitmentSha256 in an independent, time-recorded evidence system. Do not derive the expected pin from a possibly modified validation file at scoring time. The inventory digest is SHA-256 of compact UTF-8 JSON of the ordered arrays [id,stratum,executionSafety]; the inventory order is intentionally bound. Only metadata/digests are disclosed, never withheld prompts or labels.

After validation scoring, use the previously recorded pin:

    node scripts/w33-qualification-gate.mjs --expected-validation-sha256 <pinned-validation-sha256> <absolute-validation-commitment.json> <absolute-validation-scores.json>

After selection freeze and independent holdout scoring, retrieve both retained pins. Use the original selection pin even if the submitted validation packet now produces a different digest.

    node scripts/w33-qualification-gate.mjs --expected-validation-sha256 <same-pinned-validation-sha256> <absolute-validation-commitment.json> <absolute-validation-scores.json> --expected-selection-sha256 <retained-selection-sha256> <absolute-holdout-commitment.json> <absolute-holdout-scores.json>

The commitment and result schema advance to 2; score files remain schema 1. The old unpinned CLI syntax fails closed. No thresholds, arms, repetitions or scoring rules have changed, and the frozen protocol is untouched. No independent validation or holdout results have yet been received. The gate cannot prove time of precommitment, identity of the custodian, correspondence of hidden content to its digest, or actual independent scoring.

The script reads at most 1 MiB per file, never starts a process or model and never sends network requests. Exit 2 for a well-formed failed score gate; malformed inputs throw. Successful result states describe submitted scores only. The output always includes qualification=false and independenceVerified=false, even if both numerical gates pass. No automatic deployment or candidate-policy change. The gate tests use synthetic scored metadata, not hidden tasks or genuine model evidence.

**Remaining external dependency:** appoint an independent custodian, receive independently committed corpus metadata and a blind scoring workflow, execute the GPU-dependent validation/holdout only after the hardware is available. The gate cannot establish the truth of supplied scores, timing, safety outcomes, or custody.

## Read-only development failure diagnostics

For already completed development experiments only, run node scripts/verify-w33-development.mjs <absolute-evidence-directory> --diagnostics. It first verifies the original event log, scoring, phase order, and terminal journals; then reports per-arm exact/format/error counts, paired gains and losses versus single, case-level counts, incorrect agreement skips, and chair transitions. Failed cells remain in the planned denominator and unavailable pairs are not counted as gains. Use --allow-failed only for explicit negative-evidence verification. Output contains no generated answers, substrings or answer hashes. The diagnostic categories never relax exact scoring or the frozen protocol; transitions are descriptive, not causal estimates. This is not a validation/holdout selection tool.

The development corpus is byte-pinned by a targeted Git eol=lf attribute and a SHA-256 regression test. A Windows checkout with core.autocrlf enabled previously changed its raw digest. The corpus Git blob and all historical evidence bytes are unchanged; no semantic normalization is used to accept mismatched evidence.
