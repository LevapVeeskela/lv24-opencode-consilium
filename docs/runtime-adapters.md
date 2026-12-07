# Runtime adapters and change-set review (W4)

## Runtime contract

OpenCode remains the default. The shared invocation boundary selects a
built-in adapter with preflight and invoke methods and a capability descriptor.
The existing council orchestration, retry/fallback, cancellation/deadline,
admission ledger, hooks and attempt provenance are not duplicated.

| Capability | opencode (default) | ollama-text |
|---|---|---|
| Agent tools / project reads | existing OpenCode permissions | none exposed |
| Worktree isolation / sessions | supported | rejected |
| Explicit model ID | required in localOnly | always required, explicit tag |
| USD usage telemetry | supported when emitted | unavailable |
| Client cancellation and timeout | process controller | bounded loopback HTTP request |

Capabilities describe supported interfaces, not an attestation of security,
provider behavior or physical model locality.

## Direct Ollama text runtime (opt-in)

Use an explicitly trusted configuration file or programmatic Consilium
configuration. Automatic project config cannot select a runtime or port.
Example (replace model IDs with installed local models and explicit tags):

```json
{
  "runtime": "ollama-text",
  "ollamaPort": 11434,
  "localOnly": true,
  "readOnly": true,
  "autoDiscoverAgents": false,
  "experts": [
    {"name": "arch", "model": "ollama/qwen:latest"},
    {"name": "sec", "model": "ollama/qwen:latest"}
  ],
  "chair": {"agent": "general", "model": "ollama/qwen:latest"},
  "findings": true
}
```

```bash
consilium --config ollama-review.json --task-file task.txt --format json
```

The adapter uses the numeric IPv4 loopback endpoint only, with the Ollama
[generate API](https://docs.ollama.com/api/generate), no redirects, shell,
external tools, OpenCode agent discovery or read-only config overlays.
Only the supplied prompt is reviewed. It checks API availability through
/api/version, sends a nonstreaming /api/generate request and checks the
returned model ID, completion and response shape. Request and response
are each bounded to 1 MiB. Client cancellation destroys the HTTP request;
it does not guarantee that the server immediately stops computation.
Token counts are taken from the server. Missing USD telemetry is not
reported as zero spend, and monetary budget policies are rejected.

Requires localOnly and readOnly, autoDiscoverAgents=false, explicit tagged
ollama/model:tag IDs for every configured model, and no cloud-labelled
models or variants. Sessions, isolation, arbitrary OpenCode args, autoApprove
and monetary budgets are rejected. An operator must trust the daemon and
ensure local inference / disable cloud forwarding independently; connecting
to loopback or matching model IDs does not establish OS network isolation
or actual model weights. Existing tool-enabled OpenCode behavior is unchanged.
The legacy reliability store stays OpenCode-only; direct runtime attempts
remain in the result and artifact ledger. Replay checks the recorded runtime
against explicit current configuration and never selects a runtime or port
from an artifact. Legacy artifacts without runtime metadata imply OpenCode.

The current alternative adapter is for API and explicit CLI config. No
automatic runtime switching, arbitrary remote endpoint selection, direct MCP
runtime override, LM Studio adapter or alternate-runtime fixed benchmark
is enabled. Existing eval and benchmark commands require OpenCode.
Use a real daemon smoke test separately; automated tests use a fake loopback
HTTP server, not actual inference.

## Normalized change sets

Local git diff / staged / base and commit-range audit now include
metadata.changeSet with source, scope, hashes of included text, completeness
and file count. Existing local truncation and audit file-list semantics apply.
Git invocations explicitly disable external diff and textconv and reject
option-like refs. No remote repository checkout is performed.

To review an exported GitHub PR or GitLab MR, prepare a unified Git patch
file and a manifest in the same directory (or a contained child directory).
Replace the placeholders with actual lowercase SHA-256 and full commit IDs:

```json
{
  "schemaVersion": 1,
  "source": "gitlab",
  "repository": "group/project",
  "number": 123,
  "baseSha": "<40 or 64 hex commit ID>",
  "headSha": "<40 or 64 hex commit ID>",
  "patchFile": "review.diff",
  "patchSha256": "<64 hex SHA-256 of exact UTF-8 bytes>",
  "complete": true
}
```

```bash
consilium --config ollama-review.json --changeset-file review.json --read-only --findings --fail-on high --format json
```

The importer is offline; it does not fetch PR/MR data, authenticate the
repository or commit IDs, or post comments. It requires a bounded regular
UTF-8 patch file within the manifest directory, validates the exact hash,
and rejects empty/non-Git patches. It checks text hunk lengths; incomplete
exports, binary/rename-only/mode-only sections and clipped or malformed
hunks are marked incomplete, so the existing policy gate cannot silently
pass them (unless the operator explicitly allows partial review).
Completeness declarations and source metadata are operator assertions,
not proof that the supplied export matches remote commits. Patch text
is fenced as untrusted data. Imported review requires read-only and
disallows isolate, raw OpenCode args, autoApprove and automatic project
context. OpenCode still has its ordinary read-only tool access to the
configured local project; choose ollama-text if supplied-text-only
review is required. Imported change sets cannot be replayed via the
generic artifact replay command; re-import the original manifest.

Remaining W4: other runtime adapters (including LM Studio), authenticated
GitHub/GitLab fetch and optional explicit writeback, bounded external
reviewer handoffs with end-to-end provenance, and live integration checks.
