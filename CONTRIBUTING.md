# Contributing

Thanks for helping. Keep the npm package canonical: PyPI ships a thin launcher, and the
container image is built from the same npm package.

## Development

```bash
npm install
npm run build       # tsc
npm test            # build + node:test (664 tests, 2 platform-skipped)
npm run typecheck   # tsc --noEmit
python -m unittest discover -s python/tests   # 16 launcher tests
```

Layout, layer rules, barrels and extension guides (new CLI command / MCP tool / config key):
[docs/architecture-deep-dive.md](docs/architecture-deep-dive.md). Release process (Trusted Publishing, tags, GHCR):
[docs/releasing.md](docs/releasing.md).

## Rules

- Read [AGENTS.md](AGENTS.md) and [docs/architecture-deep-dive.md](docs/architecture-deep-dive.md) before changing
  layers.
- Keep the public export surface backward compatible; additive subpaths only unless a major
  release is planned.
- Project config is untrusted: `opencodePath`, `opencodeArgs`, `autoApprove`, `cwd`,
  `opencodeConfigPath` and string write paths require an explicit `-c`.
- Version is single-sourced in `package.json`, `python/pyproject.toml`, the Python package and
  `test/version-consistency.test.mjs`.
- Do not commit `dist/`, `python/dist/`, `node_modules/` or `.consilium/`.
- Run `npm test` and the Python launcher tests before opening a pull request.
- Do not weaken a security test or a fail-closed gate to make a change pass; fix the behavior.
