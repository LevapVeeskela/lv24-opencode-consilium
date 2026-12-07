# W3 integration checkpoint

This checkpoint covers functional infrastructure, not experimental validation.
The existing fixed topology and trusted configuration remain the default.

| Component | Available interface | Execution status |
|---|---|---|
| Model Intelligence Registry | models --intelligence | Offline benchmark import; separate studies |
| Adaptive Router | models --route-policy | Advisory, evidence-constrained; optional human veto |
| Expert Selection | models --expert-policy --task-file | Advisory, joint role assignment |
| Adaptive Deliberation | --adaptive-deliberation / API / MCP | Opt-in runtime, two-round limit |
| Budget Optimizer | --budget-policy / API / MCP | Opt-in runtime admission and settlement; optional model allowlists |
| Feedback | feedback --feedback-file | Offline artifact-bound annotations, budget calibration and scoped routing exclusions |

## Safe workflow

1. Run comparable fixed-model benchmarks and retain complete JSON reports.
2. Select a corpus, topology and explicit allowlist in a routing policy.
3. Review the recommended model or roster; apply configuration manually.
4. Save run artifacts with structured findings and attempt provenance.
5. Label claims using an explicit feedback manifest; review attribution and missing telemetry.
6. Generate a model-bound budget policy on representative runs, review the
   estimates and phase/model mappings, then explicitly enable it.
7. Optionally supply the reviewed feedback manifest to advisory routing. It
   can exclude but cannot promote candidates or override local-only policy.

Never treat a model's review or agreement as independent ground truth.
A corpus hash or artifact hash proves correspondence to supplied content,
not authenticity. Do not mix quality scores, operational reliability and
human labels into a single unvalidated score.

## Remaining acceptance work

- Live provider identity and price telemetry smoke tests; local-only is not
  OS-level network isolation.
- Representative, independently annotated held-out corpus, negative controls,
  compute-matched and adaptive topology experiments, paired uncertainty bounds.
- Model/role-specific quality and cost measurements, not merely single-agent
  proxies. Evaluate whether early stopping loses important findings.
- Explicit approved plan application with configuration and model provenance;
  current roster/router recommendations do not mutate a run automatically.
- Production feedback authentication, independent reviewers, dataset versioning
  and opt-in learning. Current feedback is descriptive and threshold-based,
  not weight updates, online training or a verified causal estimator.
- Provider-side hard spend enforcement, if supported. In-flight requests may
  overrun estimated reserves; requested-model allowlists do not prove weights.

## W4 implementation order

1. Extract a runtime adapter boundary around the existing OpenCode invocation,
   retaining cancellation, admission, attempt ledger, trust policy and result
   semantics as shared invariants. Test OpenCode parity before adding another
   execution backend.
2. Add explicit capability declarations and fail-closed routing for unsupported
   read-only, session, model identity, isolation, cost and cancellation controls.
3. Add a second adapter behind opt-in settings, with fake-process and real
   smoke tests separated. Never silently replace a configured runtime.
4. Normalize VCS change-set inputs and review outputs (local Git first,
   GitHub/GitLab integrations with explicit credentials/permissions later).
   Remote PR/MR comments are untrusted data; no auto-post or merge by default.
5. Add bounded external reviewer handoffs and provenance, reuse the existing
   Agent Bus rather than introducing a second message relay.
6. Add adapter contract tests, regression suite, documentation and rollback
   guidance. Do not publish a release as part of this migration.
