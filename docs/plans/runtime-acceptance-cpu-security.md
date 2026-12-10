# CPU-only security, provider fault matrix and evidence verification

Scope: continue local work without GPU inference, physical cluster operations, external provider calls, push or release. This is a first-party implementation review and regression package, not an independent security audit or live cloud compatibility qualification.

## W36 persisted authority and filesystem boundaries

- Use strict duplicate-key and nesting validation in managed manifests, lease snapshots, launch/council recovery journals, operation intents/bindings/terminals, artifact readers, API reservation ledger and accounting receipts. Existing bounded regular-file checks still apply; accounting receipts now use the same stable read rather than a separate stat/read pair.
- Reject ambiguous receipts even when the last value would otherwise turn a partial result into a successful replay.
- Atomic writes use exclusive random sibling temporary files, restrictive POSIX creation mode, fsync before rename, and cleanup only after successfully creating the temporary file. The previous predictable name is no longer opened or removed. No directory fsync power-loss or arbitrary same-user filesystem-race guarantee.
- Canonical path resolution rejects dangling existing links and ENOTDIR instead of treating them as a future directory.
- Provider accounting collisions fail closed: when correlated usage cannot be recorded, block the budget and suppress the answer. Reject invalid or regressive known cumulative SSE usage counters; accept usage-only chunks but not extra choice/candidate events after finish.

## W38 offline provider matrix

15 configured adapters (11 cloud, 4 loopback), 11 scenarios per adapter: valid text response, wrong identity, malformed HTTP success, 401, 403, 429 with retry metadata, 503, 302, pre-cancellation, late cancellation, timeout. 165 scenario checks passed, using injected transport only; no provider credentials or real cloud requests. A separate actual loopback test exercises timeout, in-flight cancellation, wrong stream media type, invalid UTF-8, oversized response and truncated HTTP body. Three protocol families covered: chat/OpenAI-shaped, Anthropic, Gemini. These are tests of the repository's declared contracts, not validation of the current third-party API contracts.

Transport errors after receipt of HTTP 200 retain the observed status as bounded metadata even when the body cannot be decoded. A budgeted request with HTTP success and unavailable correlated accounting blocks subsequent admission rather than silently treating that usage as known. Prior reservations remain charged. Already-admitted requests cannot be retroactively revoked by a stop marker. If persistent storage itself cannot record the marker, an operator must investigate before further admissions; local accounting cannot enforce actual provider billing or cover whole-directory rollback.

Targeted Windows suites: initial artifact/ledger/provider/boundary 75/75, expanded fault matrix/budget/boundary 55/55. Node 20 targeted 53/53; WSL targeted 94/94. Architecture audit: 266 modules, 1150 edges, zero runtime or type-only cycles, forbidden edges, unresolved or computed imports.

## W39 read-only operational evidence

New script: node scripts/verify-synthetic-soak.mjs <absolute-result.json>. It checks the fixed 32-generation / 512-cell plan, unique UUIDs, expected fault positions, serial execution, rejection/cleanup flags, complete rows and recomputed nearest-rank p50/p95. It rejects incomplete or ambiguous evidence, duplicate identities, hidden failures, wrong summary, changed scope and missing cleanup. Two synthetic regression tests pass. No process starts or writes in the verifier.

Existing evidence D:/TEMP/consilium-cpu-soak-3tmNn5/result.json reverified: 512 attempts, 496 successes, 16 expected failures, p50 134 ms, p95 247 ms. SHA-256 b6ac35a5be930fe11b6ee032fa6ef2c154fad1b50652374d8902183f8e178e94. Both historical live W33 development sets reverified unchanged. These checks reconstruct recorded data; they do not prove actual OS observations independently or replace a real inference soak.

Remaining: independent audit, independently controlled validation/holdout, real GPU optimization and autonomous inference, physical cluster, authorized cloud trials, hosted final-SHA CI and release qualification.
