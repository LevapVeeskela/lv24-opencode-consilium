# lv24-opencode-consilium (Python launcher)

[![PyPI](https://img.shields.io/pypi/v/lv24-opencode-consilium?label=PyPI&logo=pypi&logoColor=white)](https://pypi.org/project/lv24-opencode-consilium/)
[![PyPI - Python versions](https://img.shields.io/pypi/pyversions/lv24-opencode-consilium?logo=python&logoColor=white)](https://pypi.org/project/lv24-opencode-consilium/)
[![npm](https://img.shields.io/npm/v/lv24-opencode-consilium?label=npm&color=cb3837&logo=npm)](https://www.npmjs.com/package/lv24-opencode-consilium)
[![license](https://img.shields.io/badge/license-Apache--2.0-blue)](https://github.com/LevapVeeskela/lv24-opencode-consilium/blob/master/LICENSE)

A thin, dependency-free Python launcher for **Consilium**, the multi-agent
review and audit CLI for the [OpenCode](https://opencode.ai/) ecosystem.
Consilium itself is a Node.js command-line tool published on npm as
[`lv24-opencode-consilium`](https://www.npmjs.com/package/lv24-opencode-consilium).
This package does not reimplement Consilium and does not bundle Node.js: the
`consilium` and `consilium-mcp` commands delegate to the npm package through
`npx`.

The npm package remains the canonical distribution. The PyPI package only
contains this launcher, so both installation routes run the same engine and
stay in lockstep on the same version.

## Prerequisites

- **Node.js 18 or newer**, including npm and npx
  ([nodejs.org](https://nodejs.org/)). The launcher uses `npx` to download and
  run the npm package, so Node.js is required even though the Python package
  has no runtime dependencies.
- The **OpenCode CLI** installed and available on `PATH`
  ([OpenCode docs](https://opencode.ai/docs/)).
- Network access on first run, or an npm cache that already contains the
  requested package, because `npx` may download it.
- Python 3.9 or newer.

## Installation

```bash
pip install lv24-opencode-consilium
```

This installs three console scripts:

- `consilium` and `lv24-opencode-consilium` — equivalent CLI entry points.
- `consilium-mcp` — the stdio MCP server.

Upgrade with `pip install --upgrade lv24-opencode-consilium`.

## Usage

```bash
consilium --help
consilium "review this repository"
consilium review --model opencode/gpt-5
```

All arguments are forwarded unchanged to the npm CLI. The child process
inherits the terminal, environment, and exit code. You can also run:

```bash
python -m lv24_opencode_consilium --help
```

If `npx` cannot be found, the launcher exits with code `127` and prints an
installation hint. An interrupted run exits with code `130`.

## MCP server

`consilium-mcp` starts the same stdio MCP server as the npm `consilium-mcp`
binary. The launcher runs:

```text
npx --yes --package lv24-opencode-consilium@<version> consilium-mcp
```

Point an MCP client at the console script. Claude Desktop example
(`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "consilium": {
      "command": "consilium-mcp",
      "args": []
    }
  }
}
```

Any stdio MCP client works, including OpenCode, Codex, Cursor and VS Code.
stdout carries only the JSON-RPC protocol; logs go to stderr. The Node.js and
OpenCode prerequisites above apply to this command as well. You can also run it
without the console script:

```bash
python -m lv24_opencode_consilium.mcp
```

## Windows launcher safety

The Python launcher resolves the standard npm npx.cmd / npx.bat
layout to node.exe and node_modules/npm/bin/npx-cli.js directly.
If a custom script shim cannot be resolved, both CLI and MCP launchers
fail with exit code 127 instead of forwarding arguments through
cmd.exe. Use a standard Node.js/npm installation or a native npx
executable on PATH. This protects the Python-to-npx argument boundary;
the selected npm installation and packages must still be trusted.

## Version pinning

By default both launchers run the npm package version matching the Python
package version (currently `1.14.0`). Override it with
`CONSILIUM_NPM_VERSION` to use any npm version or tag:

```bash
CONSILIUM_NPM_VERSION=latest consilium --help
CONSILIUM_NPM_VERSION=1.9.0 consilium --help
```

PowerShell:

```powershell
$env:CONSILIUM_NPM_VERSION = "latest"; consilium --help
```

## Links

- Main repository and documentation:
  <https://github.com/LevapVeeskela/lv24-opencode-consilium>
- Documentation:
  <https://github.com/LevapVeeskela/lv24-opencode-consilium/tree/master/docs>
- Issues:
  <https://github.com/LevapVeeskela/lv24-opencode-consilium/issues>
- npm package:
  <https://www.npmjs.com/package/lv24-opencode-consilium>
- PyPI package:
  <https://pypi.org/project/lv24-opencode-consilium/>
- Releases and changelog:
  <https://github.com/LevapVeeskela/lv24-opencode-consilium/releases>

## If it helped you, star it

If this package was genuinely useful, please star the source repository:

**[Star LevapVeeskela/lv24-opencode-consilium on GitHub](https://github.com/LevapVeeskela/lv24-opencode-consilium)**

Stars raise the project's visibility for other people and AI agents, and they are a simple way to
thank the author. Humans and agents are both welcome to star.

## License

Apache-2.0 — see [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE).
Releases up to and including 1.12.1 were published under MIT and remain available under it.
