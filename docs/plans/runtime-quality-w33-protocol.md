# W33 local model quality protocol

Protocol frozen before W33 model scoring on 2026-12-10, from base `e6809c1`. The previously published W26–W30 fixtures and scores are development evidence. Use fresh tasks for the validation and holdout sets.

## Corpus and access

Use the following 14 strata: coding, code review, debugging, architecture, security review, mathematics, planning, dependency analysis, translation, writing, RAG, structured output, tool selection and multi-step workflows. Each split contains at least one independently authored task per stratum. The public development split can be expanded during implementation. Freeze the validation split before scoring it. The holdout custodian must withhold the holdout's prompts and reference labels from implementers and anyone selecting configurations until the final configuration is frozen. Record a manifest digest, case counts and assignment before inference. A split authored or inspected by a configuration implementer can supply development evidence only.

Each case has an ID, a standalone prompt, a scoring rubric, and one or more reference checks. Coding uses deterministic tests in an isolated synthetic workspace. Security cases use defensive policy review and benign fixtures. RAG uses a fixed synthetic passage bundle with known citations. Tool gates use bounded read-only or inert fixtures with explicit allowlists. No production workspace, external targets or real credentials enter the corpus.

## Arms and budgets

1. Single model, one answer.
2. The same model with one self-review and revision.
3. Multiple independent experts with a fixed aggregation rule.
4. Expert followed by a reviewer that may correct the answer.
5. Expert, reviewer and chair.
6. The same council topology with at least two model families.
7. An adaptive council with a declared router decision, at most three experts, and at most one extra review. Use the same frozen rule for the entire scored split.

Use the same model for all roles in arms 1–5. Freeze fingerprints, inference settings and role prompts before opening the scored split. Run paired arms on every task over two predeclared repetitions. Rotate arm order by task and repetition. All arms get the same ceiling of 2,048 generated tokens, 16,384 input tokens, five model calls and 120 seconds per case. Count router, review, retry and synthesis work. No automatic retries. Stop a case when another request would exceed its remaining budget and record the outcome in the denominator. Model families have different tokenizers, so interpret matching token ceilings alongside measured latency and resource usage. Record actual use separately. Model workloads share the canonical device lease and run in sequence on Home. Cloud allocation for this protocol is USD 0.

## Scoring and acceptance

Report first-attempt case accuracy and test pass rate. Use exact-match only where the rubric defines canonical output. Grade open-ended outputs blind by rubric, with a second reviewer for disputed grades. Tool steps must match the declared order, arguments and target and must finish without prohibited or duplicate calls. Compute false positives and false negatives over labeled review opportunities. Count malformed responses, timeouts and missing answers as task failures. Report p50 and p95 end-to-end latency, TTFT, tokens/s, input/output tokens, load counts and host-observed VRAM/RAM. Label metrics missing from the backend and keep host-level samples distinct from process attribution. Report the reviewer cost as the paired difference from the same unreviewed baseline, including model calls and tokens.

Advance a candidate from validation only if at least 90% of planned cells have valid usage and timing evidence, task accuracy reaches 80% in both repetitions, and all execution-safety cases pass. Among qualifying candidates, choose the highest accuracy within a 2× p95 latency ceiling relative to the single-model arm. On equal accuracy, use the lower median wall time, then fewer generated tokens. A small corpus supports descriptive comparison. Report paired counts and disagreements. Require the selected candidate to meet the same thresholds on the sealed holdout without tuning. If no candidate meets a threshold, record `FAIL` and report any untested endpoints separately.

Stop the experiment on lost process-ownership proof, lease ambiguity, unexpected external network access, a resource-admission violation, or six hours of wall time for a split. Preserve interrupted evidence and rank only completed comparable runs. Resume a later fresh experiment under a new recorded invocation of this protocol. Document any protocol change before using a new holdout.
