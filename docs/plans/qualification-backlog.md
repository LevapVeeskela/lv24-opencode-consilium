# Consilium qualification backlog

This backlog tracks the next candidate from `develop`. The historical [qualification report](final-qualification-report.md) remains the reference for evidence from earlier revisions.

| Gate | Status | Acceptance evidence or remaining work |
|---|---|---|
| W42 recovery | IN PROGRESS | Run full Windows and WSL CPU verification of the request ledger, state machine and [read-only recovery guide](runtime-recovery-w42.md). |
| W31 native | BLOCKED | Original 2/3 outcome preserved. Three new cases have fixed criteria and synthetic coverage. Run the prospective suite with authorized device access and resource admission. |
| W33 quality | BLOCKED | Development comparison verified across five arms and 140 cells. Independently held corpus and precommitted configuration required. [Custodian handoff](runtime-quality-w33-custodian-handoff.md) |
| W39 endurance | BLOCKED | Historical plan `32fecaa635cff8cd96cb104799eaf87af98f01516c1fae5d6ce3974fb67aaa6c` is inaccessible under the current Windows identity. The last recorded prefix is 67 generations and 804 qualified tasks. Obtain a verified read-only copy and reconcile generation 68 before authorizing a new campaign. |
| CPU and platform | IN PROGRESS | Execute Windows and WSL clean-source checks on one SHA. Native and endurance tests involving local models have their own acceptance gates above. Physical macOS still requires a host. |
| Hosted CI and Git | BLOCKED | Both remote branches are at `8651ec5a2096cfa341b6e1cc64c008cd19f47d3f`. Qualification workflows are manual. Verify zero spend for the Snyk push webhook, submit the qualified SHA atomically, then run the runtime, worktree and Python workflows for that SHA. |
| Security and architecture | IN PROGRESS | Run local security and architecture checks and review lifecycle changes. Independent review remains a separate release gate. |
| Packaging and documentation | IN PROGRESS | Verify npm archive reproducibility, offline install and upgrade, Python wheel/sdist, CLI/MCP entry points and release documentation. |
| Release | BLOCKED | Confirm platform, independent, live, and hosted gates. Publishing requires a separate owner decision. |
