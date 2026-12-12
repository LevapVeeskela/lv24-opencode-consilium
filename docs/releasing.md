# Releasing

`lv24-opencode-consilium` is published to npm and PyPI by GitHub Actions using
**Trusted Publishing (OIDC)**. There are no tokens or one-time passwords: npm
and PyPI validate the calling workflow and issue short-lived publish
credentials.

- npm: `.github/workflows/npm-publish.yml`
- PyPI: `.github/workflows/pypi-publish.yml` (thin Python launcher; setup in
  [`docs/pypi.md`](pypi.md))

## One-time setup (per package)

The package owner runs this once, from a terminal, and completes the browser
2FA prompt:

```bash
npm trust github lv24-opencode-consilium \
  --file npm-publish.yml \
  --repo LevapVeeskela/lv24-opencode-consilium \
  --allow-publish -y
```

`npm trust list lv24-opencode-consilium` shows the configured relationship.
After this, only `.github/workflows/npm-publish.yml` on the default branch can
publish, and no OTP is needed.

For PyPI, add a pending trusted publisher once (PyPI account with 2FA, project
`lv24-opencode-consilium`, owner `LevapVeeskela`, repository
`lv24-opencode-consilium`, workflow `pypi-publish.yml`, environment blank). The
first release creates the project. Details: [`docs/pypi.md`](pypi.md).

## Regular release

1. Bump the version without committing a tag:

   ```bash
   npm version X.Y.Z --no-git-tag-version
   ```

2. Update the version literals (the `version` test fails if one is missed):
   `src/domain/defaults.ts`, `src/infrastructure/config/generate.ts`,
   `src/interfaces/mcp/protocol.ts`, `consilium.config.example.json`,
   `llms.txt`, `.github/workflows/container.yml`, `python/pyproject.toml`,
   `python/src/lv24_opencode_consilium/__init__.py`,
   `python/tests/test_cli.py` (expected `__version__`), README/ru/zh (container
   tag, agent card, changelog) and the changelog entry.

3. Commit the candidate and check the exact SHA from a clean checkout.

   ```bash
   git status --short
   git rev-parse HEAD
   npm run release:readiness -- --execute
   node scripts/verify-release-readiness.mjs <absolute-evidence-directory> <candidate-sha>
   ```

   Use separate clean work directories on Windows and WSL. Retain the report,
   log digests, npm tarball and MCP evidence for the same SHA on both hosts.
   Record the native OpenCode smoke, reciprocal offline upgrade, rollback and
   Python distribution results alongside those receipts. The local gate leaves
   hosted, independent, live and release-authorization checks open.

4. Confirm the GitHub Actions and Packages limits block paid overage. Verify
   applicable push integrations, including Snyk, have zero additional cost.
   Inspect the remote `develop` and `master` tips and confirm both can
   fast-forward. Once synchronized to the qualified SHA, run
   `runtime-qualification.yml`, `worktree-tests.yml` and `python-test.yml`.
   Check that each run reports the same candidate SHA and that all required jobs
   passed. Stop if the SHA, permissions, billing settings or workflow results
   differ from the approved release plan.

5. After the owner authorizes publication, tag the qualified SHA and publish
   the GitHub release. Publishing the release triggers
   `.github/workflows/npm-publish.yml` and `.github/workflows/pypi-publish.yml`,
   which build, test and publish the same version with provenance / OIDC.
   Already-published versions are skipped. The PyPI workflow waits (up to 30
   minutes) until npm serves the version and does not publish if it never
   appears, so a failed npm release cannot leave a launcher on PyPI that points
   at a missing npm version. npm may need several minutes to process a publish.

   The release tag must contain both workflows and the qualified source.

6. Manual fallback for an authorized release:

   ```bash
   gh workflow run npm-publish.yml --ref vX.Y.Z -f version=X.Y.Z
   gh workflow run pypi-publish.yml --ref vX.Y.Z -f version=X.Y.Z
   ```

7. Container image (manual, GHCR):

   ```bash
   gh workflow run container.yml --ref vX.Y.Z -f version=X.Y.Z
   ```

   Check that the run SHA matches the qualified candidate. The job verifies
   anonymous image access, the embedded OCI revision and the CLI version.

8. Verify the published versions, then apply the project's approved rollout and
   verify the running version on each applicable installation.

   ```bash
   npm view lv24-opencode-consilium version
   pip index versions lv24-opencode-consilium
   docker run --rm ghcr.io/levapveeskela/lv24-opencode-consilium:X.Y.Z --version
   ```

## Verified npm artifact gate

After building and testing, run `npm run package:verify`. It
creates two archives from the same build with lifecycle scripts
disabled and compares SHA-256. It checks allowed archive paths,
public export and binary targets, then installs one tarball offline
into a new temporary consumer with an isolated npm cache and config.
The consumer imports every public JS export and runs version and
managed CLI dry-run checks. It does not publish or execute models.
Use `npm run package:verify -- <absolute-output-directory>` to
retain the verified archive. The npm publish workflow verifies the
archive hash against the receipt immediately before publishing that
same tarball with lifecycle scripts disabled. The manual-only
runtime-qualification workflow repeats build, tests and packaging
on Windows, Linux and macOS (Node 24); check budget settings before
dispatch. Reproducibility means repeated packing of a single build
on a given host, not byte-identical cross-OS builds.

## Verified Python artifact gate

The PyPI workflow and the local verifier use the same release builder.
It exports the tracked Python tree at `HEAD`, uses the commit time for
wheel timestamps, and writes the sdist with stable tar and gzip metadata.
Retain the reported commit, Python version, build requirements and hashes
when reproducing an artifact.

```bash
python -m pip install -r scripts/python-build-requirements.txt twine
python scripts/build_python_distribution.py python/dist
python scripts/verify-python-distribution.py <absolute-npm-tarball> <sha256>
```

Choose a new output directory for each release build. The offline verifier
compares hashes from two independent source exports before installing the
wheel against the pinned npm archive and checking the launcher and MCP.
