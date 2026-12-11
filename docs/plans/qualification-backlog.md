# Consilium qualification backlog

This backlog tracks the next candidate from `develop`. The historical [qualification report](final-qualification-report.md) remains the reference for evidence from earlier revisions.

| Gate | Status | Acceptance evidence or remaining work |
|---|---|---|
| W42 recovery | DONE | Request ledger, state machine and [read-only recovery guide](runtime-recovery-w42.md) qualified on Windows and WSL at `4cf7654`. Historical correlation still requires access to the W39 evidence. |
| W31 native | BLOCKED | Original 2/3 outcome preserved. Three new cases have fixed criteria and synthetic coverage. Run the prospective suite with authorized device access and resource admission. |
| W33 quality | BLOCKED | Development comparison verified across five arms and 140 cells. Independently held corpus and precommitted configuration required. [Custodian handoff](runtime-quality-w33-custodian-handoff.md) |
| W39 endurance | BLOCKED | Historical plan `32fecaa635cff8cd96cb104799eaf87af98f01516c1fae5d6ce3974fb67aaa6c` is inaccessible under the current Windows identity. The last recorded prefix is 67 generations and 804 qualified tasks. The [precommit tool](runtime-w39-campaign-precommit.md) pins a new stage. Obtain a verified read-only copy and reconcile generation 68 before authorizing a new campaign. Source-controlled runner and telemetry-bound checkpoints implemented; synthetic qualification required before any authorized live stage. |
| CPU and platform | IN PROGRESS | At `4cf7654`, Windows passed 1,166 JS and 21 Python tests. WSL passed 1,162 JS and 20 Python tests. Repeat exact-SHA checks after the packaging line-ending fix. Live platform checks remain subject to the gates above. Physical macOS still requires a host. |
| Hosted CI and Git | BLOCKED | Both remote branches are at `8651ec5a2096cfa341b6e1cc64c008cd19f47d3f`. Qualification workflows are manual. Verify zero spend for the Snyk push webhook, submit the qualified SHA atomically, then run the runtime, worktree and Python workflows for that SHA. |
| Security and architecture | IN PROGRESS | Local Gitleaks, npm audit and actionlint passed. The architecture graph has 268 modules, 1,168 edges and zero cycles or boundary violations at `4cf7654`. Independent review remains open. |
| Packaging and documentation | IN PROGRESS | npm reproducibility and offline installation passed per platform at `4cf7654`. Windows and WSL archive comparison found nine CRLF-only differences outside the allowlist. Pin these files to LF and repeat the comparison on the next SHA. |
| Release | BLOCKED | Confirm platform, independent, live, and hosted gates. Publishing requires a separate owner decision. |
