
# Runtime completion backlog after W21

This is a runtime-focused closure plan, not a new feature wishlist.
It supersedes the repeated wave-by-wave runtime backlog in reports;
the original November audit remains a historical document.

## Implemented and locally exercised

- Provider registry, text/stream adapters, cloud consent and budget ledger
  (cloud inference still not qualified on this host).
- Local discovery, placement planning, native lifecycle adapters,
  explicit managed llama-server launches and resource admission.
- Resident multi-model councils, sessions, foreground service, bounded
  queue, task grouping, historical matched selection and workload routing.
- Sequential text-only phase switching, fixed-answer benchmarks,
  read-only recovery diagnosis; 32K profile tested up to 30042 input tokens.

## Required for runtime feature closure

| Priority | Gap | Acceptance gate |
|---|---|---|
| P0 | Phase scheduling in the standard Consilium cycle | Expert, debate, chair, judge/revision use approved placements, one coherent deadline; cancellation and unknown cleanup stop later phases; preserve existing tool/read-only policy. |
| P0 | Ownership/recovery | Durable journal before launch, OS-backed owned-process identity/containment where supported, crash injection and verification; never kill reused/foreign PID or automatically remove an ambiguous lease. |
| P0 | Qualification/placement | Matched repeated workload evidence with held-out cases, actual runtime/weight identity and resource metrics; safe MoE placement candidates (including partial expert placement) and KV/context choices; no unqualified fallback. |
| P0 | Service operations | Explicit supervisor/lifetime, status and graceful stop, bounded queue, restart behavior; no unowned daemon. |
| P1 | Integration contract | Expose qualified routing/managed runtime through documented main CLI, MCP and plugin entrypoints as appropriate; test real clients and schema compatibility. |
| P1 | Broader quality evaluation | Coding, review, reasoning, writing, translation, RAG and long-context representative cases; separate correctness, latency, throughput and resource ceilings. |
| P1 | Physical cluster | Home + Job resource inventory, independent node admission, dispatch/cancellation/cleanup, inter-node evidence; requires Job execution permission. |
| P1 | Cloud validation | Explicit approved credentials, synthetic no-sensitive-data prompts, operator cost ceiling, real provider capability/stream/usage verification; do not treat configured prices as billing guarantee. |
| P1 | Release readiness | Reproducible package, CI on supported OSes, README/usage and schema/example validation, package smoke on clean environment; no publication without explicit request. |

## Deferred research, not a closure requirement

Indefinite background optimization, online training, distributed tensor
parallelism, automatic arbitrary-model downloads, and unlimited cloud
fallback are separate product decisions. Do not silently introduce them.

## W23/W24 progress checkpoint

- Standard deliberation now switches local placements across all role
  types; consecutive same-profile calls can reuse one owned server.
  Live expert/debate/chair validated; reviewer/revision only synthetic.
- Matched placement study with separate held-out gate implemented.
  Full/partial CPU-MoE comparison completed; no recommended profile
  after the faster profile failed the held-out gate. More representative
  workload cases and full binary/library/weight attestation remain open.
- Durable single-server intent/spawn/terminal journal and read-only
  recovery diagnosis implemented; intentional pre-spawn coordinator
  crash preserves matching lease. OS containment and automatic recovery
  after an actual running model crash remain open.
- Authenticated foreground service status/stop and shared operator-gated
  CLI/MCP/plugin entrypoints implemented. Real MCP stdio execution verified; native plugin host execution and
  indefinite supervised restart not qualified.
- Physical Job execution remains denied; cloud credentials and explicit
  paid-call consent still required for real cloud qualification.
- W25 final audit, package smoke, release-readiness, cross-platform CI
  and documentation consolidation remain. No release without request.
