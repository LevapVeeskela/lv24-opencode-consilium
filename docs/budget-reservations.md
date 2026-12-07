# Budget reservation ledger (W3.5 foundation)

The legacy CostTracker accounts for reported usage after model calls finish.
It cannot reserve pending calls or protect a later phase from parallel workers.

The internal `createBudgetReservations` module provides synchronous,
run-scoped admissions and exactly-once settlement. It does not yet participate
in Consilium execution, CLI, MCP, or the public package entry point.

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

Integration requirements before enabling this in a run:

- Obtain explicit trusted policy and validate it against the existing run limit.
- Share one ledger across primary, fallback, retry, debate, skeptic, chair,
  judge and revision attempts; reserve immediately before dispatch.
- Settle each admitted attempt in all return/throw/cancellation paths,
  never assume a failed call was free.
- Preserve the existing CostTracker accounting and expose reservations and
  denied admissions separately in metadata; do not double-charge usage.
- Release protected slots only when their initial phase is known to be skipped.
- Disable the feature in fixed-topology benchmarks unless explicitly studying it.
- Add fake-run integration tests and run the entire regression suite.

This foundation uses caller-provided estimates, not learned model price
forecasts, and offers no hard spend guarantee. Real model benchmarking and
provider price validation remain necessary.
