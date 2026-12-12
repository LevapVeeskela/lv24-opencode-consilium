# Consilium qualification backlog

This backlog tracks the next candidate from `develop`. The historical [qualification report](final-qualification-report.md) remains the reference for evidence from earlier revisions.

| Gate | Status | Acceptance evidence or remaining work |
|---|---|---|
| W42 recovery | DONE | Request ledger, state machine and [read-only recovery guide](runtime-recovery-w42.md) qualified on Windows and WSL at `4cf7654`. Historical correlation still requires access to the W39 evidence. |
| W31 native | BLOCKED | Original 2/3 outcome preserved. Three new cases have fixed criteria and synthetic coverage. Run the prospective suite with authorized device access and resource admission. |
| W33 quality | BLOCKED | Development comparison verified across five arms and 140 cells. Independently held corpus and precommitted configuration required. [Custodian handoff](runtime-quality-w33-custodian-handoff.md) |
| W39 endurance | BLOCKED | Historical plan `32fecaa635cff8cd96cb104799eaf87af98f01516c1fae5d6ce3974fb67aaa6c` is inaccessible under the current Windows identity. The last recorded prefix is 67 generations and 804 qualified tasks. Obtain a verified read-only copy and reconcile generation 68 using the [archive inspection procedure](runtime-recovery-w42.md) before authorizing a new campaign. The [runner](runtime-w39-campaign-precommit.md) checks host sample cadence and coverage and reports coordinator RSS growth. Hardware smoke, load and endurance remain open. |
| CPU and platform | IN PROGRESS | At `5946a8c`, Windows passed 1,179 JS and 23 Python tests. WSL passed 1,175 JS and 22 Python tests. Both passed OpenCode 2.5.1 native smoke against a local test provider. Live platform checks remain subject to the gates above. Physical macOS still requires a host. |
| Hosted CI and Git | BLOCKED | Both remote branches are at `8651ec5a2096cfa341b6e1cc64c008cd19f47d3f`. Qualification workflows are manual. Verify zero spend for the Snyk push webhook, submit the qualified SHA atomically, then run the runtime, worktree and Python workflows for that SHA. |
| Security and architecture | IN PROGRESS | Local Gitleaks, npm audit and actionlint passed. The architecture graph has 268 modules, 1,168 edges and zero cycles or boundary violations at `4cf7654`. Independent review remains open. |
| Packaging and documentation | IN PROGRESS | At `5946a8c`, Windows and WSL passed npm archive equivalence, strict Python packaging, reciprocal offline upgrade and npm rollback. Repeat checks against the candidate selected for release. |
| Release | BLOCKED | Confirm platform, independent, live, and hosted gates. Publishing requires a separate owner decision. |
