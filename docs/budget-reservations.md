# Budget reservation ledger (W3.5)

The legacy CostTracker accounts for reported usage after model calls finish.
It cannot reserve pending calls or protect a later phase from parallel workers.

The internal `createBudgetReservations` module provides synchronous,
run-scoped admissions and exactly-once settlement. It is opt-in in Consilium execution via budgetPolicy (config/API), --budget-policy <JSON> (CLI), or budget_policy (MCP consilium_run). The ledger is exported for library use.

Example policy (micro-US dollars, 1 USD = 1,000,000 units):

```json
{
  "limitMicros": 1000000,
  "estimates": {
    "expert": 300000,
    "debate": 200000,
    "chair": 250000,
    "judge": 150000
  },
  "protect": ["chair", "judge"]
}
```

All policy costs must be explicit, finite, nonnegative integers. Missing
phase estimates deny admission. One initial call of each protected phase
has a dedicated reserve. Admission converts that reserve to pending cost
without double-counting it. Other calls cannot consume protected or pending
capacity. A caller may explicitly release an unused protected slot only after
deciding that its phase will not execute.

Settlement removes the pending estimate and records actual reported USD,
rounded upward to micro-dollars. Unknown or invalid reported usage freezes
further admissions, including protected phases. Estimate overruns are recorded;
the ledger cannot prevent an already-dispatched provider call from exceeding
its estimate. Zero estimates are explicit and a 1000-admission cap bounds the
ledger even if costs are zero. The ledger is synchronous within one JS runtime;
it does not synchronize independent processes or impose provider-side caps.

Execution integration:

- The effective micro-dollar limit is the smaller of the policy limit and the existing run maxCost (rounded down to micro-dollars). Invalid protection under that limit fails before model dispatch.
- One shared ledger is used by primary, fallback, retry, debate, skeptic, chair, judge and revision attempts through the common invocation path.
- Each admitted call settles in finally, including thrown errors. Unknown cost blocks further admissions. CostTracker still accounts reported usage separately; reservations do not double-charge.
- Chair and initial judge reserves are released after their phase or when constructing final metadata. Protecting a judge requires a configured judge model.
- Final metadata.budgetReservations reports admissions, denials, known spend, pending and unknown estimates, overruns and remaining capacity. Existing operational success and policy gates are unchanged.
- Untrusted project configuration cannot opt in automatically. Raw OpenCode arguments are disallowed in reservation mode. Fixed-topology benchmarks disable the policy.

`COST_LIMIT` indicates a blocked model invocation, not a provider failure. A reservation denial is not recorded as a model attempt and does not penalize operational reliability. Pending estimates are not actual spend. The initial reserve protects one call only, not retries or a revision. The base phase order and concurrency limits remain unchanged; a denied worker is not automatically queued for readmission.

Example CLI (shell quoting may vary):

```bash
consilium run --budget-policy '{"limitMicros":1000000,"estimates":{"expert":300000,"chair":250000},"protect":["chair"]}' "Review this code"
```

The optional phaseModels field binds estimates to explicit requested model IDs per phase; every estimated phase must be covered. Unlisted or missing requested IDs deny admission before dispatch. See [feedback and calibration](feedback.md) for generating a model-bound policy from reviewed run history.

This implementation uses caller-provided or explicitly calibrated estimates, not learned model price
forecasts, and offers no hard spend guarantee. Real model benchmarking and
provider price validation remain necessary.
