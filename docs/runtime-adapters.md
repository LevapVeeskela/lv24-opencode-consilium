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
runtime override or alternate-runtime fixed benchmark is enabled. Explicit
mixed-text routing is described below. Existing eval and benchmark commands require OpenCode.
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

The manifest importer is offline; it does not itself fetch PR/MR data, authenticate the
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


## LM Studio / local OpenAI-compatible runtime

Use the same explicit trusted configuration as above, with runtime set to
`lmstudio-text`, `lmstudioPort` (default 1234), and model IDs of the form
`lmstudio/<exact server model ID>`. Obtain the identifier from the local
/v1/models endpoint; do not assume the filename or display name is the ID.

```json
{
  "runtime": "lmstudio-text",
  "lmstudioPort": 1234,
  "localOnly": true,
  "readOnly": true,
  "autoDiscoverAgents": false,
  "experts": [{"name": "arch", "model": "lmstudio/publisher/model"}],
  "chair": {"agent": "general", "model": "lmstudio/publisher/model"}
}
```

This adapter implements nonstreaming /v1/chat/completions, exactly one
completed text choice and matching reported model ID. Tool calls, incomplete
generation and model mismatch fail closed. Usage contains server-reported
token counts only. The same text-only restrictions, bounded requests and
cancellation caveats apply as for Ollama. Optionally set
CONSILIUM_LMSTUDIO_TOKEN in the process environment if the local service
requires bearer authentication; no token field is accepted in configuration.
Only trust the intended service at the configured loopback port. A local
OpenAI-compatible proxy could still forward requests elsewhere. No cloud API
or remote host can be selected by this adapter.

## Explicit remote change download

Download a PR/MR to a portable bundle first, then import that bundle using
the existing offline change-set review path:

```bash
consilium fetch-change --remote-change 'github:owner/repo#123' > review.json
consilium --config lmstudio-review.json --changeset-file review.json --read-only --findings --fail-on high --format json
```

For GitLab use gitlab:group/project#123 (nested groups supported).
Only api.github.com and gitlab.com are supported over HTTPS. Public requests
may work anonymously; private requests require explicit least-privilege
read credentials in CONSILIUM_GITHUB_TOKEN or CONSILIUM_GITLAB_TOKEN.
Credentials are sent only to the selected API origin, not recorded in the
bundle or output diagnostics. Unset the download token before invoking
unrelated processes. No token discovery, remote writeback, checkout or
automatic model execution is performed. The fetch command refuses localOnly;
use a separate non-localOnly download configuration, then review the saved
bundle in a localOnly runtime. Dry-run validates the reference without making
network calls.

Metadata is fetched before and after the raw diff. A changed base/head/count
or changed line totals cause an error rather than accepting an inconsistent
review input. GitHub base SHA denotes the reported target branch commit, not
necessarily the merge base. GitHub changed-files and additions/deletions
counts must be present and match the patch headers and text hunk totals;
GitLab raw diffs are conservatively marked incomplete because API limits
cannot be ruled out. Even a matching count and well-formed hunks do not prove
that all hunks are present or rule out an intervening change that was reverted.
The offline import still verifies the bundle patch SHA-256 and applies its
normal context cap and incompleteness gates. Use UTF-8 output redirection
(PowerShell 7 or a UTF-8-aware shell). The bundle contains repository code;
store it privately. No direct server-side comment or merge operations are
implemented.

## External claim-review handoff

The Agent Bus can export a bounded selection of claims, not the entire
artifact. Explicitly choose 1..10 evidence graph claim IDs and a trusted
relay helper and reviewer label:

```bash
consilium relay-review --relay-command /absolute/path/to/relay-helper --relay-reviewer local:reviewer --relay-artifact run.json --relay-claim c_<64-hex-digest> --dry-run
```

Review the preview locally; omit dry-run only when the exact data export is
authorized. The packet includes selected claims, bounded evidence and linked
objections, omitted counts, graph completeness, artifact SHA-256 and a packet
ID. Task text, unrelated claims and raw full artifact are not included.
Redaction is best effort, not a guarantee of confidentiality. Claim text,
paths and snippets may still contain private information. The packet describes
the required response envelope; replies must contain one advisory verdict
per selected claim and match the packet ID and relay correlation. Invalid
or ambiguous replies fail; cleanup status is retained. The result is not
automatically merged into findings, routing feedback, or human labels.
localOnly forbids network export. Reviewer labels are not authenticated
individual identities, and the receiving agent must be separately dispatched.

## Validation scope

Local protocol tests use synthetic HTTP endpoints and relay responses.
Live server availability, actual model inference, real remote API credential
behavior and autonomous external reviewer collaboration are separate
acceptance tasks. No release is published by this implementation.

### Manual live acceptance (2026-12-07)

The following unauthenticated public API checks were executed through the
actual CLI on Windows/Node 24 (no credentials or private repository code):

- `consilium fetch-change --remote-change 'github:octokit/rest.js#659'`:
  exit 0, bundle complete=true (747 patch characters).
- `consilium fetch-change --remote-change 'gitlab:gitlab-org/gitlab-runner#8115'`:
  exit 0, bundle complete=false (1012 patch characters), as designed.

The actual LV24 Agent Bus gateway also passed a synthetic create/post/reply/
read/close round trip with correlated request and reply sequences. This
exercises the gateway contract, not the Consilium relay helper process or an
independent model reviewer. No project artifact or secret was exported.

For real local inference, start an operator-trusted local daemon, choose an
already installed model and use the explicit text runtime config above.
Run a harmless synthetic task with `--format json` and verify successful
expert/chair attempts, matching requested and observed model IDs, correct
runtime provenance and no invented USD cost. No model downloads or daemon
configuration changes are required by the smoke procedure. If the daemon
is unavailable, record the check as blocked, not passed. On the above test
machine both standard loopback ports were unavailable; real inference and
authenticated private API access are still unverified.

## W5: explicit mixed-text council

The optional `mixed-text` run mode routes each explicitly named model to the
matching direct text backend: `ollama/<name>:<tag>` or `lmstudio/<exact ID>`.
The expert, debate, chair, skeptic, judge and revision call paths share this
router. OpenCode remains the default single runtime and is not a target of
mixed-text; tool-enabled and cloud calls are never implicit fallback targets.

Example (replace the IDs with installed local models):

```json
{
  "runtime": "mixed-text",
  "localOnly": true,
  "readOnly": true,
  "autoDiscoverAgents": false,
  "ollamaPort": 11434,
  "lmstudioPort": 1234,
  "experts": [
    {"name": "arch", "model": "ollama/qwen:latest"},
    {"name": "sec", "model": "lmstudio/publisher/model"}
  ],
  "chair": {"agent": "general", "model": "lmstudio/publisher/model"},
  "fallbackModels": ["ollama/qwen:latest"],
  "findings": true
}
```

All configured model IDs, including fallbacks and effective skeptic/judge
models, must be valid before inference. Every referenced backend is probed
once at run preflight; by default, a missing or invalid service prevents the
run from starting. A backend can be used without the other when no model
refers to it. During a run, the existing explicit fallback chain can switch
backend on MODEL_UNAVAILABLE, RATE_LIMITED or EMPTY_RESPONSE. Skeptic and
judge calls retain their existing no-fallback policy.

### Local service failover and shared inference queue

Set the following in an explicit trusted configuration (both are optional):

```json
{
  "runtime": "mixed-text",
  "localRuntimeFailover": true,
  "localInferenceConcurrency": 1
}
```

- `localRuntimeFailover` defaults to false and can only be enabled in
  mixed-text. A verified loopback ECONNREFUSED is eligible for the existing
  configured fallback chain. At least one referenced backend must pass
  preflight; any invalid protocol, authentication error, or ambiguous probe
  failure blocks startup. A backend that refused its preflight connection is
  skipped for the rest of that run. An actual connection refusal during
  inference also returns RUNTIME_UNAVAILABLE. Only explicit fallback models
  are eligible. No automatic discovery, cloud escalation, or service restart
  occurs; a role without a reachable fallback may fail.
- `localInferenceConcurrency` is an integer 1..8 for text runtimes; when
  omitted, existing concurrency behavior is preserved. All local inference
  calls sharing the run controller use one FIFO slot pool across both
  backends. Waiting consumes the per-attempt timeout; cancellation or queue
  timeout skips inference and removes the ticket. Slots are released even
  on failure. ModelAttempt records queueMs (included in durationMs) and
  dispatchSkipped where no inference request was sent.

For a shared GPU, starting with concurrency 1 can reduce simultaneous client
requests. This is not a VRAM allocator: it cannot enforce model residency,
GPU memory budgets, server-side cancellation or limits across separate runs
or processes. After cancellation the server may still be generating. Neither
setting changes the read-only, localOnly, identity or monetary-budget guards.
Malformed generation, authentication failures, and timeouts do not become
eligible for service failover.

The run metadata records `runtime: "mixed-text"`; each individual dispatched
attempt records the actual backend, requested and observed model IDs, and
server-reported tokens when available. Monetary telemetry remains missing,
not zero. Replay requires the same explicit run mode, exact configured role model IDs,
chair agent and fallback order; it cannot select a backend or endpoint from
an artifact. If a prior fallback changed the final model, explicitly configure
that model for the replayed role first. Alternate-runtime fixed-topology eval
is still disabled. Mixed-text retains all text-only restrictions: localOnly,
readOnly, no discovery, tools, sessions, worktree isolation, autoApprove,
raw OpenCode flags, variants or monetary budgets. The local daemon remains
a trusted boundary and may not be an OS-level network sandbox.

Validation uses separate synthetic loopback servers for both protocols,
including CLI dispatch, debate, cross-backend model fallback, connection
refusal before and after preflight, queue cancellation, and fail-closed
authentication checks. Real inference requires reachable configured services
and installed models; no automatic downloads or server startup are performed.

## W5: offline hardware and local model inventory

```bash
consilium inventory --json
consilium inventory -c ./trusted-config.json --json
```

The command always returns a versioned JSON snapshot. It does not call a
model, fetch cloud catalogs, discover agents or start inference services.
Without explicit `-c`, it uses the standard numeric IPv4 loopback ports,
even if the current repository contains a configuration. With explicit
operator-selected config it uses `ollamaPort` and `lmstudioPort` only.

The MCP tool `consilium_inventory` takes no arguments and probes standard
ports only; it cannot select a URL, executable, path or credentials. The
library API is `inspectLocalInventory({ollamaPort, lmstudioPort})` (optional
trusted numeric ports). Only LM Studio requests receive the configured
`CONSILIUM_LMSTUDIO_TOKEN`. Responses omit credentials and raw error bodies.
Every endpoint uses bounded GET, a two-second timeout, one MiB response cap
and no redirect following.

Snapshot fields:

- `hardware.host`: platform, architecture, logical CPUs, available
  parallelism, total/free host RAM bytes from Node's OS API.
- `hardware.nvidia`: GPU index, name, total/free/used MiB and utilization
  percent from fixed system nvidia-smi on Windows, Linux or WSL. Missing
  executable is not-detected; failed/invalid telemetry is unavailable.
  GPU utilization may be null. Used plus free can differ from total due to
  driver-reserved memory. Apple and AMD GPU telemetry is not implemented.
- `providers.ollama.installed`: /api/tags, model IDs and server-reported
  disk size bytes when valid.
- `providers.ollama.loaded`: /api/ps, server-reported loaded size and VRAM
  bytes when valid. This is not a KV-cache estimate or an allocation.
- `providers.lmstudio.advertised`: /v1/models, exact model IDs. The endpoint
  does not establish residency, quantization or actual model executability.

Invalid/unsupported model IDs (including Ollama cloud variants) and duplicate
IDs are counted as rejected. The output caps each endpoint at 200 distinct
valid IDs and signals truncation. An empty successful catalog has count 0;
unavailable or invalid catalogs have count null. Probe states distinguish
ok, unavailable (connection refused), timeout, invalid, unauthorized when
HTTP JSON status is 401/403, and cancelled. A failed endpoint is not a
command failure; inspect the per-endpoint status.

No memory reservation or placement is performed. Host RAM free is OS-reported
and may differ from reclaimable/available memory. Disk model size is not
required VRAM. GPU free memory can change between sampling and inference.
OpenCode provider/catalog discovery remains in the existing models/doctor
commands, not in this offline inventory. Those catalogs do not prove local
model residency. Real model inference and hardware-aware admission control
remain separate acceptance steps.

## W5: explicit local resource admission

Set `localResourcePolicy` in an explicit trusted configuration (or in the
operator's library config). It is optional and applies only to direct
text runtimes, not OpenCode. Example below uses **illustrative, not measured**
memory envelopes; replace IDs and estimates with your actual models,
context configuration and worst-case measured placement:

```json
{
  "runtime": "mixed-text",
  "localOnly": true,
  "readOnly": true,
  "autoDiscoverAgents": false,
  "localInferenceConcurrency": 2,
  "experts": [{"name": "arch", "model": "ollama/model-a:latest"}],
  "chair": {"agent": "general", "model": "lmstudio/model-b"},
  "fallbackModels": ["lmstudio/model-b"],
  "localResourcePolicy": {
    "gpuIndex": 0,
    "budget": {"vramMiB": 12000, "ramMiB": 20000},
    "reserve": {"vramMiB": 1024, "ramMiB": 4096},
    "models": [
      {"model": "ollama/model-a:latest", "vramMiB": 9000, "ramMiB": 6000},
      {"model": "lmstudio/model-b", "vramMiB": 5000, "ramMiB": 4000}
    ]
  }
}
```

All configured role and fallback models must have exact profiles before
network access. Each profile is a conservative full per-dispatch memory
envelope, including model weights, KV/cache, working memory and server
overhead for the operator's configured context and placement. Values are
integer MiB, RAM must be positive, and each profile must fit the static
budget. The budget limits aggregate active reservations. Resource policy
defaults to one inference slot if no explicit concurrency is supplied.
It cannot be changed or removed within the same run controller.

The FIFO scheduler waits for both a slot and sufficient static budget.
At the head of the queue, before dispatch, it takes a fresh RAM sample
and, when VRAM budget/reserve is nonzero, a fresh sample of the selected
NVIDIA GPU. Effective availability for each dimension is the smaller of
the configured budget and free memory minus the configured reserve
(clamped to zero). The new profile plus all active reservations must fit.
Unavailable required GPU telemetry denies dispatch. A VRAM budget and
reserve of zero permit RAM-only checks; this does not force the daemon
to run on CPU. GPU index is never inferred and VRAM is not summed across
devices.

Reservations release on completion/failure. To avoid assuming server-side
cancellation, an ambiguous failed dispatched request blocks further
inference for that run controller, including after expert phase reset.
An explicit already-refused connection or ordinary recognized model
unavailability/rate limit/empty completion does not poison the gate.
Only a skipped RESOURCE_LIMIT with insufficient-live-memory can try an
existing configured fallback, which is independently checked. Unknown
telemetry and uncertain previous dispatch never authorize fallback.
RESOURCE_LIMIT is not retried. Queue waiting and sampling consume the
attempt timeout; bounded hardware sampling can finish after a deadline,
but inference is then skipped. No inferred model, cloud escalation, or
server reconfiguration is introduced.

Each attempt records resourceAdmission.requested, active, available (when
known) and decision, alongside queueMs, dispatchSkipped and backend identity.
The guard assumes trusted, accurate profile estimates and server placement.
It deliberately does not discount weights using /api/ps: a daemon may
unload/reload a model between observation and dispatch. A live free-memory
snapshot may already reflect some active reservations; adding all of them
again is conservative and may deny an otherwise feasible request. Loaded
models can therefore require explicit unloading outside Consilium. There
is no actual device reservation, context-length enforcement, server-side
cancellation guarantee, cross-process coordination, or guaranteed OOM
prevention.

### Advisory memory estimation (library API)

`estimateQuantizedWeightMiB(totalResidentParameters, effectiveBitsPerWeight,
extraMiB)` estimates weight storage from total resident parameters, including
effective quantization block metadata in the bit rate. Do not substitute
active MoE parameters for total resident parameters. For dense transformers
with known GQA/MHA dimensions, `estimateTransformerMemory(input)` computes
KV bytes = 2 * layers * KV heads * head dimension * context tokens *
parallel sequences * KV bits / 8, rounds up to MiB and adds resident
weights, workspace and explicit percentage overhead. Quantization block
padding, nonstandard attention, MLA, recurrent/hybrid architectures,
offload, alignment, allocator overhead and fragmentation need separate
measurements. These estimates are advisory; the operator must explicitly
enter validated RAM/VRAM profiles. No automatic placement or loading is
performed.

## W5: explicit Hybrid Council

The opt-in `hybrid` runtime runs OpenCode and direct local text agents in
one council, including debate, chair, skeptic, judge and bounded revision.
Use an explicitly trusted CLI config (or trusted library configuration).
The example below contains illustrative model IDs; substitute models that
are actually configured on your machine.

```json
{
  "runtime": "hybrid",
  "readOnly": true,
  "localOnly": false,
  "hybridAllowCloud": true,
  "standalone": true,
  "autoDiscoverAgents": false,
  "hybridRoutes": [
    {"model":"ollama/model-a:latest","runtime":"ollama-text"},
    {"model":"lmstudio/publisher/model-b","runtime":"lmstudio-text"},
    {"model":"provider/reviewer","runtime":"opencode"}
  ],
  "experts": [
    {"name":"build","model":"ollama/model-a:latest"},
    {"name":"plan","model":"lmstudio/publisher/model-b"}
  ],
  "chair":{"agent":"general","model":"provider/reviewer"},
  "fallbackModels":["lmstudio/publisher/model-b"],
  "localInferenceConcurrency":1
}
```

```bash
consilium -c ./trusted-hybrid.json --format json "Review the supplied change"
```

Each exact model ID has one explicit physical route (2..200 entries).
The route table must contain OpenCode and at least one direct text backend.
Every configured primary, fallback and effective skeptic/judge model must
have a route before preflight. There is no prefix-based implicit OpenCode
route. Use localOnly true and omit hybridAllowCloud (or set false) for a
local-only council. The existing OpenCode local endpoint guard applies
to each local OpenCode call, including when a different OpenCode route
has cloud permission. Ollama cloud variants are excluded from local routes.

**Data boundary:** hybridAllowCloud true explicitly allows configured cloud
OpenCode agents to receive the task and council material, including local
expert results during debate/synthesis. Do not enable it for confidential
inputs that must never leave the machine. Provider classification and
OpenCode's read-only policy are not an OS-level network/filesystem sandbox;
local daemon and OpenCode configuration remain trusted boundaries.

Hybrid always requires readOnly, standalone OpenCode and disabled agent
discovery. Sessions, variants, worktree isolation, autoApprove, raw CLI
arguments, implicit chair overrides and monetary budgets are rejected.
OpenCode uses the existing read-only overlay, including deny-by-default
V2 permissions and V1 compatibility rules. Its route policy and overlay
hash are checked at dispatch; the overlay is restored in finally.
Hybrid OpenCode requires an explicit configured agent; it never retries
with an implicit default agent after AGENT_NOT_FOUND. A reported different
OpenCode model is rejected; absent identity telemetry remains unverified.

Preflight checks the required OpenCode executable and referenced direct
backends. Local service failover is opt-in and limited to verified
connection refusal. At least one referenced direct backend must remain
available; invalid API/authentication blocks startup. The explicit fallback
chain is filtered by the primary model's trust class: direct-local to
direct-local, local OpenCode to local OpenCode, cloud OpenCode to cloud
OpenCode. It cannot cross these boundaries, even with cloud permission.
Configured cloud roles are still permitted to consume shared council data.

The shared inference queue and localResourcePolicy apply only to direct
text calls. A hybrid resource policy is rejected if the route table includes
local OpenCode inference, because its GPU usage cannot be accounted for
by direct runtime reservations. It does not reserve memory for arbitrary
OpenCode processes. A complete monetary budget cannot be enforced while
direct text usage has unknown costs; maxCost and budgetPolicy are rejected.
Per-attempt reported usage is preserved, but aggregate usage.cost and
metadata.cost are omitted in hybrid. metadata.reportedCostSubtotal is the
known reported subtotal, or null if none, not a full cost estimate.
metadata.costTelemetry is missing (complete cost unavailable).

Artifacts record metadata.runtime = hybrid, hybridRouting (the explicit
route table, cloud permission, fallback boundary), and the actual physical
runtime on every model attempt, including OpenCode. At W5, hybrid replay and
fixed-topology eval remain disabled pending dedicated replay policy and
multi-runtime benchmark support. Auto-discovered hybrid project config is
blocked rather than silently downgraded to OpenCode. Existing MCP run
does not accept trusted hybrid routing/consent parameters. Use the
explicit CLI config or trusted library API for this first version.

Validation uses synthetic OpenCode subprocesses and loopback HTTP servers,
not live cloud inference or actual local model generation.

## W6: external agent dispatcher (first package)

The opt-in standalone `agent-dispatch` command delegates an explicitly
selected text review to an operator-owned external agent registry. It is
not an automatic council phase and is not a native adapter for every CLI
named in the registry. The registry describes a trusted bridge that must
implement the packet contract below, or an explicitly configured Agent Bus
MCP gateway. It is never discovered from a project or a run artifact.

```bash
consilium agent-dispatch --external-registry ./trusted-agents.json
consilium agent-dispatch --external-registry ./trusted-agents.json --external-agent reviewer --task-file ./review.txt --dry-run
consilium agent-dispatch --external-registry ./trusted-agents.json --external-agent reviewer --task-file ./review.txt --run-deadline 120000
```

The first command lists declared capabilities and checks executable presence
without starting an agent. The second prints a redacted packet without
executing or exporting it. The third explicitly exports the selected file,
not a repository, working tree or full council history. Exit 0 requires a
completed correlated response and confirmed local process exit or relay
thread closure. Declines, invalid replies, timeouts, cancellation and
unconfirmed cleanup return nonzero. Existing localOnly restrictions and
monetary-budget rejection apply to dispatch. The library functions are
`parseExternalRegistry`, `listExternalAgents`, `prepareExternalDispatch`
and `dispatchExternalAgent`; the latter accepts an AbortSignal.

Registry example (illustrative absolute paths, no automatic installation):

```json
{
  "schemaVersion": 1,
  "allowExport": true,
  "agents": [
    {
      "id": "reviewer",
      "kind": "codex",
      "transport": "stdio",
      "executable": "/absolute/path/to/node",
      "args": ["/absolute/path/to/trusted-review-bridge.mjs"]
    },
    {
      "id": "remote-reviewer",
      "kind": "agent-bus",
      "transport": "relay",
      "executable": "/absolute/path/to/relay-mcp",
      "args": [],
      "reviewer": "local:reviewer"
    }
  ]
}
```

See [external registry schema](../schema/external-agents.schema.json).
Allowed kind labels: codex, opencode, claude-code, gemini, lv24-rdc,
agent-bus and custom. These labels describe operator intent, not verified
agent identities or native CLI integration. A registry is limited to 32
unique IDs and bounded absolute executable paths/arguments. Listing reports
health as unverified, even when the executable exists. No readiness,
authentication, availability of a model, tool privileges or price is inferred.

### Wire contract and lifecycle

A stdio bridge reads a single newline-terminated JSON packet on stdin and
returns exactly one JSON object on stdout, then exits successfully. No
log lines, streaming fragments, or shell parsing are supported. The input
packet has schemaVersion 1, kind consilium.external-review, requestId (a
fresh UUID), packetId (SHA-256 of the JSON payload before adding packetId),
agentId, timeoutMs, task and contract. The response has exactly these fields:

```json
{
  "schemaVersion": 1,
  "kind": "consilium.external-result",
  "requestId": "<copy requestId>",
  "packetId": "<copy packetId>",
  "agentId": "<copy agentId>",
  "status": "completed",
  "text": "Advisory review of supplied data"
}
```

Use status declined if the reviewer cannot complete the task. IDs must
match the dispatched packet; invalid/mismatched/oversized replies never
supply an accepted review. Known secret patterns and control sequences
are removed; redaction is not a substitute for selecting nonconfidential
input. Task and packet are bounded to 32768 UTF-8 bytes, response to
32768 bytes and text to 16000 characters. Deadlines are 1000..600000 ms.
Correlation is not authentication; an echoed hash does not verify who
generated the answer or whether its claims are correct. Results remain
advisory and cannot execute commands or schedule follow-up requests.

Stdio bridges use an empty temporary working directory and a reduced
environment (no inherited provider tokens). Absolute native executables
are required; .cmd, .bat and .ps1 shims are rejected. An operator-owned
bridge may still access files, credentials or network through its own
OS privileges; this is NOT a sandbox. Timeout or cancellation requests
process-tree termination; it does not attest that all descendants stopped.

Relay dispatch uses the existing create/post/read/close protocol and
requires both message correlation and the external packet envelope.
The explicitly configured relay gateway uses its existing authentication
and process environment. Cancellation and deadlines bound client waiting,
even when a transport ignores its AbortSignal. Known threads are closed
with a separate bounded cleanup attempt (up to five additional seconds);
unknown/unconfirmed closure is reported, and TTL is the fallback.
When known, receipts preserve sanitized relay thread, request and reply IDs.
Thread closure is not remote process cancellation. A lost create/post
response may leave uncertain remote execution until TTL. No automatic
retry, fallback or second dispatch is performed.

Native Codex/OpenCode/Claude Code/Gemini CLI adapters, direct LV24-RDC
execution, automatic hybrid expert delegation, authenticated agent
identity and verified remote cancellation remain separate acceptance
steps. Tests use actual synthetic subprocesses and a synthetic stdio
MCP gateway, not live inference or remote agent execution.

## W6: native CLI, RDC executor, one-shot relay worker and parallel batch

The registry additionally supports `transport: "native"` for Codex,
OpenCode, Claude Code and Gemini, and `transport: "rdc"` for explicitly
configured LV24-RDC gateways. The first-package stdio and relay contracts
are preserved.

### Native CLI routes

Example, with illustrative executable paths and model ID:

```json
{"id":"codex-review","kind":"codex","transport":"native",
 "executable":"/absolute/path/to/codex","args":[],
 "model":"your-explicit-model","authEnv":["OPENAI_API_KEY"]}
```

On Windows use the actual executable, or an absolute Node executable
plus one absolute .js/.mjs/.cjs entrypoint in args. Shell shims and
arbitrary additional native flags are rejected. Select credentials
explicitly via the per-provider authEnv allowlist; values are read only
from the caller's environment and never included in receipts. A missing
declared variable blocks launch. Default homes are fresh temporary
directories, so existing login sessions and user configuration are not
automatically inherited. Native OpenCode requires provider/model.

Fixed contracts, checked against installed CLI help on Windows:
- Codex 0.172.0: exec JSONL, read-only sandbox, approval never,
  ignore-user-config, ignore-rules, ephemeral and explicit model; stdin.
- OpenCode 2.4.5: standalone archived run, JSON events, general agent,
  read-only overlay, explicit model and bounded task attachment.
- Claude Code 2.1.331: print JSON, bare/restricted mode, plan permission,
  empty tools, strict empty MCP config and no session persistence; stdin.
- Gemini 0.72.0: JSON headless plan mode, explicit model, stdin and fixed
  review instruction.

Final responses are parsed from the provider's own output format, with
bounded capture and nonzero exit rejection. Reported command/tool activity
in Codex/OpenCode/RDC events and Gemini tool statistics is rejected.
This is advisory and not an OS sandbox or proof that no tool ran: CLI
policies, system/managed settings, provider behavior and OS permissions
remain trust boundaries. Model identity is not authenticated. No
automatic escalation to workspace-write, YOLO or bypass flags exists.

```bash
consilium agent-dispatch --external-registry ./trusted-agents.json --external-probe
```

The explicit probe invokes native CLI --version in the reduced environment
with no configured authentication variables. Other transports remain
unverified. A version-reported result does not prove credentials,
provider connectivity, actual inference or model availability. The
ordinary registry listing remains non-executing.

### LV24-RDC route

```json
{"id":"remote-codex","kind":"lv24-rdc","transport":"rdc",
 "executable":"/absolute/path/to/trusted-rdc-mcp-stdio","args":[],
 "deviceId":"operator-selected-device","remoteAgent":"codex",
 "remoteCwd":"/explicit/isolated/review-directory","model":"your-model"}
```

The operator supplies an authenticated MCP stdio gateway and explicitly
selects a remote directory; this dispatcher does not create remote
workspaces or obtain credentials. Remote directory contents and
permissions remain the operator's responsibility. The supported tools
are start_agent_run, read_agent_stream and stop_agent_run, with
permissionMode read_only, no arbitrary environment or extra arguments,
and minimum deadline 5000 ms. No direct file or command operations are
requested. The normalized event stream is checked for matching agent/run
identity, monotonic sequence/cursor, bounded event counts and text.
Thinking is not requested; known tool activity, diffs and error events
deny acceptance. Only a terminal completed run with exitCode 0 and
nonempty text is accepted. Receipt records the remote run ID and
remote-terminal, remote-stop-confirmed, or unconfirmed cleanup. A lost
start response leaves uncertain execution; no duplicate dispatch is
attempted. Stop confirmation is a gateway assertion, not OS attestation.

### Bounded parallel delegation

Repeat --external-agent to send one explicit review task independently
to up to eight distinct registry routes. --external-concurrency sets
1..4 simultaneous dispatches (default 2).

```bash
consilium agent-dispatch --external-registry ./trusted-agents.json --external-agent codex-review --external-agent remote-codex --external-concurrency 2 --task-file ./review.txt --run-deadline 120000
```

All routes and consent are checked before dispatch. The shared deadline
includes queue waiting and aborts active requests; bounded cleanup can
extend wall time beyond the deadline. Results preserve input order,
individual receipts, skipped/failed slots and successful count; no
automatic retries, majority verdict, independent-truth claim or merging
of advisory answers. --dry-run produces individual packets without
launching. The library API is dispatchExternalBatch.

### Explicit Agent Bus worker

```bash
consilium agent-dispatch --external-registry ./trusted-agents.json --external-agent codex-review --external-relay-agent remote-reviewer --external-worker-thread THREAD_ID --external-packet PACKET_SHA256
```

Select a specific relay route and a non-relay executor in the trusted
registry, thread ID and packet hash. The one-shot worker reads the bounded
history of an open two-participant thread, requires exactly one original
review from local:consilium to the configured reviewer label, verifies
the canonical packet hash and exact target route, and refuses preexisting
correlated replies (including invalid or declined ones). It dispatches only
the selected task and rereads the thread before posting an exact correlated
response. It does not recursively delegate, scan threads, run as a daemon,
or close the originator's thread. No atomic server-side claim is available:
the operator must ensure one worker per request; concurrent workers or
lost post acknowledgements can cause uncertainty. No automatic retry.
The library API is runExternalRelayWorker.

### Acceptance boundary

Real native CLI version checks passed on Home; native inference contracts
were validated with synthetic subprocesses, RDC start/read/stop with
synthetic transports and stdio MCP gateway, and worker/batch with bounded
synthetic requests. No real provider model inference, remote RDC model
run, or live worker against the authenticated gateway was performed in
this package. Automatic integration of external agents into Hybrid
Council, independent adjudication, live authentication/health checks and
external-agent MCP API remain separate tasks.

## W6: external claim review in OpenCode and Hybrid Council

An explicit trusted `externalReviewPolicy` adds a post-chair advisory
phase after internal judge/revision. This is intentionally not an
external replacement for expert, skeptic, judge or chair roles.
It exports only selected claims and bounded evidence/objections using
the existing claim-review handoff contract, not the original task,
repository, full conversation or chair answer.

Example trusted configuration fragment (illustrative route):

```json
{
  "readOnly": true,
  "findings": true,
  "localOnly": false,
  "externalReviewPolicy": {
    "registry": {
      "schemaVersion": 1,
      "allowExport": true,
      "agents": [
        {
          "id": "reviewer",
          "kind": "custom",
          "transport": "stdio",
          "executable": "/absolute/path/to/node",
          "args": ["/absolute/path/to/trusted-bridge.mjs"]
        }
      ]
    },
    "agentIds": ["reviewer"],
    "maxClaims": 3,
    "timeoutMs": 60000,
    "concurrency": 2
  }
}
```

Specify the config explicitly with `-c` or via a trusted library config.
Untrusted auto-discovered project configs cannot enable this policy.
The registry must explicitly permit export; every selected ID must
exist. Duplicate conservative alias classes (e.g. same native kind/model
or same relay reviewer) are rejected. This does not establish genuine
model independence. External review requires findings and read-only,
forbids localOnly, isolation, sessions, autoApprove, arbitrary OpenCode
args and monetary budgets. Hybrid cloud permissions still apply.
The policy is evaluated on each run of an explicitly trusted config,
including repeated invocations; no background watcher is created here.

Contested claims rank first, then maximum reported assertion severity
and stable claim ID. Up to five claims are selected; oversized packets
reduce the selected prefix, never silently clip the packet hash.
Selected evidence and objections are bounded by the existing handoff
format, which records omissions and graph incompleteness. The content is
redacted, but selecting nonconfidential inputs remains the operator's
responsibility; claim/evidence strings may contain sensitive text.
External reviewers must return the strict claim-verdict JSON inside
their ordinary result text, with the supplied claim packet ID and one
verdict per selected claim. A real model may fail to follow this format;
invalid, missing or unconfirmed replies cannot count as assessments.
The phase is bounded by the smaller of policy timeout and remaining
run deadline; cancellation reaches the active batch. Cleanup can extend
wall time. It is skipped when the chair fails, claims are absent or time
is insufficient. A failed advisory review alone does not rewrite a
successful chair response; a global deadline/cancel still applies.

### External adjudication and execution reliability

`metadata.externalReview` records selected claim IDs, omitted claims,
graph incompleteness, status, per-route observations and dispatch
receipts. Counts describe supported, unsupported or uncertain
assessments. Contradictions are explicit; agreement is not truth.
The original graph, finding severities, policy gate, internal judge,
revision selection and chair answer are not changed. The HTML evidence
report presents this advisory section using escaped, bounded text.
Overall cost is unknown for any run configured with external review:
known internal subtotal is separate, never a complete monetary budget.
Replay and fixed-topology evaluation cannot auto-export a configured
external review or restore external review authority from an artifact.

`summarizeExternalReviewHistory(registry, reports)` is an offline,
non-executing recommendation API. It accepts up to 100 caller-supplied
reports, matches full configured route fingerprints, deduplicates
request IDs and discards conflicting duplicate receipts. It reports
valid/invalid/unavailable attempts, skipped entries, median duration,
valid correlated assessment rate and a 95% Wilson lower bound.
A minimum of five samples is required for ranking, with median duration
and ID as tie-breakers. Conservative alias duplicates are omitted from
recommendations. These are execution-format reliability statistics,
not calibrated accuracy, independence or measured task quality.
History is unverified caller data; no automatic routing, persistence,
provider authentication or silent dispatch is performed.

### Operator-owned External Agent MCP API

Set `CONSILIUM_EXTERNAL_REGISTRY` on the MCP server to the absolute path
of a trusted registry file (bounded to 128 KiB). The caller cannot supply
a registry path, executable, credentials, command arguments or new route.
The server exposes:
- consilium_external_agents: non-executing registry listing.
- consilium_external_history: non-executing history summary; input reports
  are explicitly supplied and unverified.
- consilium_external_dispatch: explicit batch export, disabled by default.
  Requires server environment `CONSILIUM_EXTERNAL_MCP_EXPORT=1`,
  registry allowExport true and caller export_consent true. Selected
  agent IDs, task text, timeout and concurrency are the only dispatch
  inputs. Project localOnly and monetary-budget restrictions deny export.

Example dispatch arguments (only after operator enablement):

```json
{"agent_ids":["reviewer"],"task":"Review this nonconfidential example.",
 "export_consent":true,"timeout_ms":60000,"concurrency":1}
```

MCP request cancellation is connected to the active external batch.
Local process tree termination and remote stop remain best-effort;
server termination or lost remote responses can leave cleanup uncertain.
No automatic activation of external review in consilium_run from
untrusted config. The new phase and MCP API were verified using
synthetic subprocesses and loopback backends; real model/remote
inference remains unverified. Full external role substitution and
quality-calibrated autonomous routing are future work.

## W6: explicit external role routing and distributed slots

The hybrid runtime now accepts the physical route `external-agent` with
an exact model alias `external/<agent-id>`. This does not enable a standalone
runtime named external-agent. The trusted configuration must explicitly
map every model, retain an OpenCode route, and include an external role
policy. The external route can coexist with OpenCode, Ollama and LM Studio.

**Export boundary:** Unlike externalReviewPolicy, the new externalRolePolicy
sends the entire generated role prompt, potentially including the original
task, expert/debate outputs, evidence and revision material. It requires
hybridAllowCloud true, readOnly true, localOnly false, registry allowExport
true and allowFullPrompt true. It cannot coexist with externalReviewPolicy
in this version. All hybrid restrictions still apply. Use only inputs
permitted for export; secret-pattern redaction is not a confidentiality
guarantee. External CLI and remote directories are not OS sandboxes.

Example trusted configuration (illustrative paths and model IDs):

```json
{
  "runtime": "hybrid",
  "readOnly": true,
  "localOnly": false,
  "hybridAllowCloud": true,
  "standalone": true,
  "autoDiscoverAgents": false,
  "hybridRoutes": [
    {"model":"provider/reviewer","runtime":"opencode"},
    {"model":"external/remote","runtime":"external-agent"}
  ],
  "experts": [{"name":"build","model":"provider/reviewer"}],
  "chair": {"agent":"general","model":"external/remote"},
  "externalRolePolicy": {
    "registry": {
      "schemaVersion":1,"allowExport":true,"agents":[
        {"id":"remote","kind":"lv24-rdc","transport":"rdc",
         "executable":"/absolute/path/to/trusted-rdc-gateway","args":[],
         "deviceId":"operator-selected-device","remoteAgent":"codex",
         "remoteCwd":"/explicit/isolated/review-directory","model":"your-model"}
      ]
    },
    "allowFullPrompt":true,
    "roles":[{"agentId":"remote","phases":["chair","revision"]}],
    "concurrency":2,"perDeviceConcurrency":1
  }
}
```

All six phases are supported: expert, debate, skeptic, chair, judge and
revision. Every referenced external alias must be authorized for the
actual phase. Debate/revision permissions are checked up front when
enabled. No cross-trust fallback, no external fallback entries, no
automatic retry of external failures. Untrusted project configuration
cannot enable external roles or downgrade hybrid to OpenCode. The
read-only overlay and immutable route policy are checked before dispatch.
External aliases are reserved for explicitly mapped hybrid routes.

External requests retain the existing advisory packet size limit and
transport contracts, including 5000 ms minimum for RDC. Oversized role
prompts fail rather than being silently truncated. Role outputs enter
the normal council pipeline and its existing structured findings/judge
validators; the transport does not establish truth or model identity.
Run metadata includes selected routes and per-attempt externalReceipt
(agent ID, phase, route fingerprint, request/packet ID, remote run ID,
duration, status and cleanup). Total cost remains unknown. External-role
hybrid replay and fixed-topology hybrid evaluation remain disabled.

### Distributed slot admission

External role calls share a run-scoped FIFO with 1..4 global slots
and 1..4 slots per execution group (perDeviceConcurrency <= concurrency).
Native and stdio share a local group; all relays share an unknown group;
RDC routes group by explicit deviceId. Queue waiting counts toward each
attempt's timeout. Uncertain cleanup blocks further calls for that
group in the same run, including after an expert deadline reset. Slots
can be used concurrently by different device groups, but strict FIFO
can cause head-of-line blocking. No cross-process or cross-run locking,
remote RAM/VRAM admission, auto-discovery, quota or GPU telemetry is
implied. localResourcePolicy is rejected with external roles because
external resource consumption cannot be accounted for. The existing
direct-local queue is separate.

### Persistent role history and adaptive selection

Optional historyDir is an existing operator-owned absolute directory.
Each completed or failed dispatched role receipt is stored separately
with exclusive create; no prompt, answer, executable path, credentials
or provider key is persisted. Rows include requestId, phase, route hash,
status, duration and timestamp. Explicitly cancelled/not-started calls
are not recorded. Write failures are visible in historyRecorded false;
they do not invalidate a successful answer. Manage retention and access
permissions yourself. No files are automatically deleted.

readExternalRoleHistory reads at most 2000 directory entries, and at most
the latest 800 valid rows for a phase. Stale route fingerprints are
excluded from metrics. The data are local, operator-owned but unverified.
The score is successful correlated role response rate (transport and
nonempty output), not claim validity, coding accuracy or independent
proof. A successful response may still fail the council's later
structured content validator.

Optional `adaptiveRoutes` groups explicitly allowed replacements, e.g.:

```json
{"historyDir":"/absolute/operator-owned/history",
 "adaptiveRoutes":[{"primary":"remote","candidates":["remote-backup"]}]}
```

Every candidate must already be in the trusted registry and hybrid route
table and have all primary phase permissions. Before inference, rank
only this group using phase-specific samples, minimum five observations
and Wilson 95% lower bound strictly greater than 0.5. Higher lower bound
wins; ties prefer primary, then median duration and ID. Missing, malformed
or truncated history and insufficient evidence retain the configured
primary. The chosen alias remains fixed for the run (expert/debate and
chair/revision share their initial selection). There is no adaptive
expansion of authority, hidden retry, task-quality classification or
automatic exploration. Metadata records requested/selected aliases and
reason; the original config is unchanged.

### External benchmark harness

The explicit CLI benchmark runs at most 32 sequential attempts over
one to eight approved agents and one to sixteen bounded cases. Use a
manifest with fixed task/expected text and caseTimeoutMs, and set a total
run deadline (up to 600000 ms). The bundled synthetic example is
examples/external-benchmark.json. Preview without execution:

```bash
consilium agent-dispatch --external-registry ./trusted-agents.json --external-agent reviewer --external-benchmark ./examples/external-benchmark.json --run-deadline 60000 --dry-run
```

Removing --dry-run explicitly exports the tasks, but not expected
answers. The registry must permit export, localOnly and monetary
budgets remain forbidden, and the complete matrix is validated before
dispatch. A manifest hash identifies the exact cases and expected
answers. Results include per-case receipts, exact-match score (failures
and skipped cases count as incorrect), median completed latency and
unknown cost. The result excludes prompt, expected text and raw answer.
Exit 0 means every requested attempt completed with a confirmed receipt,
not that every answer was correct. No generated code is executed,
no retries, no ranking by unobserved cost, and no broad quality claims
from a small exact-match suite. Uncertain cleanup blocks later cases in
the affected execution group. Cancellation and deadlines stop new
dispatches; bounded cleanup can extend wall time.

Acceptance: six-phase council, adaptive history, two synthetic RDC
devices and the benchmark CLI were verified using real synthetic
subprocesses/loopback gateways. Native provider inference, authenticated
multi-host execution, GPU memory distribution and representative
quality/cost benchmarks still require explicit live validation.

## W7: cluster inventory, device leases and resource-aware planning

### Explicit distributed hardware discovery

The inventory command still performs local loopback discovery by default.
An explicitly selected JSON file may instead contain clusterInventory
(see examples/cluster-inventory.json and schema/cluster-inventory.schema.json):

```bash
consilium inventory -c ./trusted-cluster.json --json
```

The operator supplies the absolute trusted RDC MCP stdio gateway executable
and arguments, and up to 16 exact device IDs with absolute paths to Node
and the already installed Consilium CLI entrypoint on each target.
The gateway list_devices response determines whether each configured
device is online, offline or not listed. Only configured online targets
receive a fixed execute_command: node <cliPath> inventory --json,
shell false. There is no remote install, arbitrary prompt-supplied command,
service start or model generation. The discovery deadline is bounded;
invalid, truncated, timed out and unavailable responses are not capacity.

The validated projection retains CPU, RAM, NVIDIA GPU and exact Ollama
installed/loaded model IDs, along with LM Studio advertised IDs.
Unknown catalogs are distinct from known empty catalogs. LM Studio
advertisement does not demonstrate residency. Snapshot receipt time is
local coordinator time; this is trusted gateway/device telemetry, not
cryptographic attestation or a guarantee of inference readiness. NVIDIA
only; AMD/Apple GPU allocation is not inferred.

### Conservative cross-process device resource admission

Optional externalRolePolicy.clusterResources is a trusted nested policy.
See schema/cluster-resources.schema.json. It requires perDeviceConcurrency
1, matching RDC gateway and device descriptors for every authorized
external role, and explicit per-agent worst-case RAM/VRAM profiles. It
rejects relay/native/stdio routes within that policy rather than guessing
their execution resources. For each device provide gpuIndex, budget and
reserve in MiB; positive RAM budget and RAM profile are required.
A RAM-only policy uses zero VRAM budget/profile/reserve; it does not
enforce CPU placement.

The coordinator acquires an exclusive device lease in an existing
operator-owned absolute leaseDir before contacting the target. Then it
samples hardware and admits only if the entire profile fits both the
static budget and fresh free memory minus the reserve. Missing required
GPU telemetry and insufficient memory deny dispatch with RESOURCE_LIMIT.
Queue and lease waiting and sampling consume the attempt timeout.
Different devices may execute concurrently; each leased device is
serialized across cooperating processes sharing the same directory and
device ID namespace. No weights or KV cache discount for reported
residency. Local direct inference and uncoordinated workloads are outside
the lease protocol; this is not physical memory reservation.

The file is created exclusively and ownership checked on release.
Confirmed terminal completion/stop or known not-started releases it.
After ambiguous dispatch/cleanup or a crashed coordinator, the lease
has no automatic expiry: verify actual remote inactivity before manually
removing a stale .lease file. Do not remove live leases. Use a private
directory with reliable exclusive-create semantics and identical trusted
gateway/device namespace across coordinators; no distributed consensus
or cross-filesystem guarantees are provided. Receipt leaseStatus reports
released, retained or release-unconfirmed for dispatched calls.

### Task-aware, non-executing recommendation

An explicit inventory JSON file can alternatively contain clusterPlanning,
with resources, registry, workload, complexity (1..3) and candidates.
Each candidate declares agentId, workloads and maxComplexity. Seven workload
labels are supported: coding, review, reasoning, writing, translation,
rag and agent. These are operator declarations, not inferred capability.
The same route/device/profile validation applies, even when registry
allowExport is false (planning sends no task to a model).

The planner filters unsuitable and memory-ineligible routes; observations
older than 30 seconds or missing are not eligible. It uses exact reported
Ollama residency as a tie-break only for matching remote OpenCode models,
never subtracting resident memory from the profile. Otherwise compare
memory headroom and deterministic ID. LM Studio residency remains unknown.

Optional quality contains manifestHash and the prior external benchmark
report. Matching manifest and route fingerprints, unique case IDs,
at least five observations for each eligible route and identical case
sets are required for quality comparison. Compare 95% Wilson lower bounds
of exact-match outcomes, including failed/skipped cases, before residency
and headroom. This is a narrow operator-supplied, unverified benchmark
signal, not general intelligence, quality calibration or independence.
Incomparable evidence does not affect ranking. Recommendations do not
acquire leases, rewrite role routes, load/evict models or export prompts.
inspectAndPlanCluster and recommendClusterRoutes are library entrypoints.

### Restricted hybrid replay

New successful fixed-topology, local-only hybrid runs can record
metadata.hybridReplay with a SHA-256 comparison fingerprint. Replay
requires the currently supplied trusted configuration to match, including
exact routes and roles, cwd, OpenCode paths, loopback ports, memory policy,
rounds, prompt settings and timeouts. Every expected phase must have one
successful first attempt with matching requested and reported model IDs.
The artifact must also match configured expert/chair identities.
No route, endpoint, credential, executable, session or export permission
is restored from the artifact. The current local-only execution checks
still apply. The fingerprint is not a signature, proof of unchanged model
weights, provider binaries, repository contents or system configuration.

Only the fixed local topology is supported: no fallback, smart experts,
adaptive deliberation, plugins, custom function prompts, skeptic/judge,
revision, external routes or external review. Imported changeset replay
and explicit expert subselection are blocked in this restricted mode.
Older artifacts without the new matching receipt are refused. Cloud
hybrid replay and fixed-topology hybrid eval remain disabled.

### Acceptance boundary

Real Home inventory was checked with the existing local CLI. Cluster
gateway protocol, leases (including independent coordinator subprocesses),
resource denial and uncertain-start retention, workload recommendation
and saved-artifact local hybrid replay are covered by synthetic tests.
No real multi-host model inference, residency control, GPU reservation
or provider-cost benchmark is claimed.

## W8: explicit model management

`consilium model-manage -c <manifest.json> [--dry-run]` accepts exactly one
of operation, deployment, memory, council or discovery. It never uses
auto-discovered project config or silently executes an inference plan.
See examples/model-management/ for separate example manifests and schema/model-management.schema.json. Example paths and models are placeholders; use --dry-run before adopting them.

### Lifecycle and remote deployment

An operation explicitly selects one tagged local Ollama registry model,
numeric loopback port, target device ID, existing absolute private lease
directory, timeoutMs (1000..120000), GPU index, memory need/reserve (MiB)
and allowMutation true. Supported actions:
- pull: allowDownload true and keepAliveSeconds 0; installs a missing
  model via the configured Ollama daemon. Bytes and disk requirement are
  unknown; the deadline is not a byte quota. No automatic download.
- load: installed model only, nonzero bounded keepAliveSeconds (1..600).
  Existing residency returns already-loaded without changing its lifetime.
- unload: installed/resident model only, keepAliveSeconds 0. No delete.
- benchmark: installed model only, bounded 16-token/512-context synthetic
  arithmetic prompt, nonzero keepalive.

Load and benchmark require an explicit positive RAM envelope and fresh
host/GPU free-memory admission. Full requested memory is charged even if
the model is already loaded. All four operations use an exclusive device
lease and check installed/resident catalogs before and after the operation.
Confirmed terminal responses release the lease; ambiguous mutations retain
it, without automatic retries. Operator must verify remote inactivity before
removing a retained lease. Uncoordinated workloads are not controlled.
An Ollama daemon must be trusted and configured to execute locally;
the loopback endpoint alone does not guarantee its internal network policy.
No automatic eviction of unrelated models, daemon startup or global changes.

A deployment manifest wraps operation, inventory (the W7 explicit RDC
gateway/target list) and coordinatorLeaseDir. It uses a device-wide
coordinator lease and invokes the exact remote Node/Consilium CLI with
one validated JSON argument, no shell. Remote operation uses its own
target-side leaseDir; the coordinator directory must not alias it.
Only a configured online device may receive the command. The target must
already have the compatible CLI and an Ollama daemon. Timeout is at most
100000 ms; RPC cleanup and confirmation have a separate margin. Large
downloads can exceed that budget. Unconfirmed remote outcomes retain the
coordinator lease. This is explicit single-device deployment, not automatic
replication or verified remote filesystem/model installation. The transport
does not authenticate actual weights or guarantee remote cancellation.
A dry-run performs no lease acquisition, network calls or mutation.

### Memory and council planning

A memory manifest supplies model, total parameter count, effective bits
per weight (including quantization overhead), additional weight MiB,
dense/GQA KV dimensions, context, sequences, KV precision, workspace,
overhead percent, GPU weight/KV fractions, free and reserve envelopes.
The planner estimates VRAM and conservatively charges all weights, KV
and workspace in RAM, then computes the largest fitting context up to
the requested context. This is not a MoE/MLA, Apple unified-memory or
actual runtime tensor placement estimator.

A council manifest supplies explicit local text model candidates,
declared role skills, rank (0..100), resident flag and memory profiles,
a single-device budget, requested expert roles and count. Bounded
dynamic programming assigns distinct models to chair and experts,
maximizing summed declared rank then reported residency. It returns an
explicit localOnly/readOnly mixed-text config with serialized inference
and conservative localResourcePolicy. Missing candidates return an
insufficient plan rather than adding unknown routes. Scores are not
measured intelligence. The config must be explicitly adopted; no run
or changes to the current config occur. Memory admission is repeated
at inference. Actual model weights/compatibility remain unverified.

### Public Hub discovery and inference measurements

Discovery uses fixed HTTPS huggingface.co metadata endpoints with bounded
responses/timeouts, no credentials or redirects. The caller supplies
an explicit public search string (or exact repository for file sizes),
limit and maximum file bytes. Returned GGUF names, recognized filename
quantization, known file sizes and revision are metadata only. Gated,
private, split GGUF and mmproj entries are excluded. Unknown sizes
remain unknown. File fit is not VRAM fit. License, architecture,
quantization compatibility and model quality must be verified separately.

The benchmark streams NDJSON, checks exact reported model identity and
terminal receipt, reports time to first nonempty response chunk (not
necessarily first internal thinking token), daemon eval tokens/sec,
input/output token counts, load duration, wall time, single-case exact
match and sampled free RAM/VRAM before/after. Peak consumption remains
unknown; memory deltas are whole-host snapshots, not per-model attribution.
No raw prompt/response is persisted. This is a small smoke measurement,
not a representative quality benchmark. API contracts:
https://docs.ollama.com/api/generate, https://docs.ollama.com/api/pull,
https://huggingface.co/docs/hub/api.

## W9: Universal Provider Manager and direct API roles

### Provider registry and catalog

The new API transport is integrated into the existing external dispatcher,
post-chair claim review, full-prompt external roles, adaptive history and
external benchmark. It also works without OpenCode: hybrid may contain
only explicitly authorized external routes, or external plus local routes.
The read-only overlay and existing explicit external export checks still
apply. No implicit provider fallback or CLI startup is performed.

`consilium model-manage -c examples/model-management/providers.json`
lists compiled capability descriptors, not live availability.
A `provider` manifest requests a single catalog and checks an exact model ID.
Use --dry-run to validate without network or credentials. Cloud keys are
read from fixed environment variables, never from the manifest or CLI
argument; local server tokens are optional, provider-specific variables.

| Provider | API family | Credential variable |
|---|---|---|
| OpenAI | Chat Completions | OPENAI_API_KEY |
| Anthropic | Messages | ANTHROPIC_API_KEY |
| Gemini | GenerateContent | GEMINI_API_KEY |
| OpenRouter | Chat Completions | OPENROUTER_API_KEY |
| Groq | Chat Completions | GROQ_API_KEY |
| Cerebras | Chat Completions | CEREBRAS_API_KEY |
| Mistral | Chat Completions | MISTRAL_API_KEY |
| DeepSeek | Chat Completions | DEEPSEEK_API_KEY |
| NVIDIA NIM hosted | Chat Completions | NVIDIA_API_KEY |
| Hugging Face Inference Providers | Chat Completions | HF_TOKEN |
| OpenCode Zen | Chat-compatible subset | OPENCODE_API_KEY |
| LM Studio | Loopback compatibility | CONSILIUM_LMSTUDIO_TOKEN |
| llama.cpp | Loopback compatibility | CONSILIUM_LLAMACPP_TOKEN |
| vLLM | Loopback compatibility | CONSILIUM_VLLM_TOKEN |
| Custom local compatible | Loopback compatibility | CONSILIUM_LOCAL_API_TOKEN |

The Zen endpoint does not imply every Zen model supports Chat Completions;
use its existing OpenCode route for models requiring Responses or another
protocol. Ollama native remains supported separately.
Cloud origins are hardcoded HTTPS; local origins are numeric 127.0.0.1
with explicit port. Redirects are rejected. Catalog success does not prove
inference permission, remaining quota, billing eligibility or live model
identity. Pagination is reported as incomplete, and unknown rates/quotas
remain null. Direct text only, no tools, images, embeddings or file upload.
Only complete text responses with matching reported model IDs are accepted.

### Explicit direct inference and council routes

See examples/model-management/api-registry.json. Set the relevant environment
key outside the manifest. Example IDs are illustrative, not promises of
availability. An API registry entry uses:

```json
{"id":"cloud-reviewer","kind":"custom","transport":"api",
 "api":{"provider":"openai","model":"your-explicit-model-id","maxOutputTokens":2048}}
```

A provider returning a known version instead of the request alias can use
expectedReportedModel. Unexpected versions fail closed.
Use existing agent-dispatch --external-registry, --external-agent,
--task-file and --dry-run. Set allowExport true explicitly only for approved export; the example registry defaults to false.
For a council, map external/cloud-reviewer to external-agent in hybridRoutes
and authorize each phase in externalRolePolicy with allowFullPrompt true,
hybridAllowCloud true and localOnly false. Direct API roles work for all
six phases without subprocesses. Existing --external-benchmark supports
API routes; token counts and reported model appear in per-attempt receipts
when supplied. Latency is measured at the coordinator, not decoder throughput.
No automatic retries or hidden fallback. Unconfirmed cleanup blocks
subsequent queued batch calls; already in-flight calls cannot be retroactively
stopped. Requests may still execute or incur charges after local cancellation.
Cost remains unknown for unmetered routes; legacy monetary budget config is rejected. W10 adds a separate explicit API reservation ledger.

Pricing manifests calculate costs from operator-supplied dated integer
micro-USD per million input/output tokens. The result is rounded to
micro-USD, not an invoice or hard spend limit. Cache, reasoning, tier,
routing and tax adjustments are not inferred.

### Additional native lifecycle

Existing operation/deployment manifests accept a provider field for
local API operations. LM Studio REST v1 supports load, unload of an
explicit instance (required if multiple instances are loaded), and catalog
download with allowDownload true. Download jobs are polled until a terminal
status; an ambiguous or unfinished job retains its lease. llama.cpp router
mode supports load/unload with verified catalog transitions. vLLM and local
OpenAI-compatible endpoints support only a bounded benchmark, not generic
process or weight mutation. Local native management uses the same explicit
RAM/VRAM admission and device lease protocol as W8; remote deployment sends
the validated manifest to the configured target CLI. No automatic daemon
startup, multi-host replication, model eviction, arbitrary URL download,
LoRA loading or destructive removal. Benchmarks report end-to-end tokens
per second and sampled memory; TTFT/decoder throughput/peak memory are unknown
for non-streaming API calls (W10 adds opt-in SSE TTFT). The Ollama streaming smoke remains separate.
Local-compatible API routes in an external council use the existing external
consent and per-run slots; they do not have a physical memory reservation.

Reference contracts: https://lmstudio.ai/docs/developer/rest,
https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md,
https://platform.claude.com/docs/en/api/messages/create,
https://ai.google.dev/api/generate-content,
https://platform.openai.com/docs/api-reference/chat,
https://opencode.ai/docs/zen.

## W10: persistent API admission, streaming and mixed council planning

### Cumulative API reservation and accounting

Optional registry.apiBudget applies to an API-only registry, including
standalone external dispatch, benchmarks, claim review and full-prompt
roles. It requires a price card for every configured provider/model.
Budgeted full-role councils cannot include an unmetered OpenCode route.
Direct local Ollama/LM Studio routes may coexist with cloud API routes
and their separate memory admission. Native CLIs/other registries are not
covered by this budget. Do not treat this as an account-wide limit.

See schema/api-budget.schema.json and the budget example. Set an existing
private absolute ledgerDir, stable budgetId, maxMicrousd (one USD =
1000000 micro-USD), maxRequests, maxReservedTokens, optional providerRequests,
and explicit dated per-model price cards. Each card supplies an operator
inputTokenCeiling and micro-USD per million input/output tokens. The
request must fit the conservative UTF-8 prompt bytes plus framing margin;
this is not a provider tokenizer or a mathematical token-count guarantee.
Charge the entire declared input ceiling and configured max output tokens.
Rates are operator-provided; cache/hidden reasoning, routing, tool fees,
taxes and price changes may exceed estimates. Use provider-side billing
limits for actual spend guarantees.

Before any API dispatch, an exclusive file lease serializes admission
across cooperating processes sharing the same directory and budget ID.
Append a unique reservation and fsync it before network dispatch.
Policy hash, strict bounded ledger validation, immutable IDs and
integer micro-USD arithmetic prevent accidental reuse or oversubscription
of that declared envelope. No automatic refunds, including failed,
cancelled, missing-credential or ambiguous calls. No auto-reset or
retention deletion. Changing the budget requires a deliberate new budget
ID and review of prior usage; deleting the files invalidates protection.
A busy/corrupt ledger denies admission. Operators must verify a crashed
coordinator is inactive before touching stale leases. Keep the directory
private; this is not a tamper-proof ledger or distributed consensus.

Receipts retain token usage, TTFT and wall time where available. OpenRouter
usage.cost is stored separately as reportedProviderUsd (not an inferred
charge for other providers). Exclusive accounting records contain only
request ID, counts and reported provider charge; missing receipts remain
unknown. `model-manage -c ...` with an apiBudget manifest reads the
reservation and partial accounting totals. --dry-run does not touch files.
If reported input/output counts are missing or exceed the envelope, or
reported OpenRouter charge exceeds its reservation, block future
admission with a persistent stop marker. In-flight requests may finish;
this cannot retroactively enforce provider bills. Review before resetting.

### Quota and streaming telemetry

Explicit providerQuota {"provider":"openrouter"} invokes the current-key
read-only endpoint, returns numeric usage, limit and remaining credit
fields and reset scope, without exposing key labels or raw responses.
No management key or key mutation. Other providers may expose numeric
request/token remaining and limit headers, plus Retry-After; capture
those in receipts and catalog responses. Header limits are observations,
not verified free-tier quotas. Absent fields are null/unknown. No
automatic rate-limit retry. Cumulative local limits do not model vendor
RPM/TPM windows or quotas shared with other applications.

Set stream true on an API route to request SSE. Chat Completions,
Anthropic Messages and Gemini GenerateContent streaming use distinct
bounded accumulators, validate reported model identity, reject tool
events, incomplete/error responses and oversized frames, and require
the protocol-specific terminal state. Measured TTFT is time to first
nonempty visible text delta, not hidden reasoning. Only a complete
response is returned to the council. Local benchmark operations may
also opt into stream true. Some provider/model versions do not support
the selected protocol or usage reporting: fail closed rather than
silently retrying non-streaming or switching models. End-to-end token
rates are not decoder throughput. Peak memory remains unknown.

External benchmark reports now include TTFT median/sample count, partial
token subtotals and partial provider-reported USD subtotal/sample count.
The bundled examples/external-benchmark-workloads.json contains eight
small fixed-answer cases spanning programming, reasoning, review,
translation and retrieval. These are smoke/regression cases, not a
representative quality benchmark. Up to four agents fit the existing
32-attempt envelope with this manifest. No generated code is executed.

### Mixed council and model replication

universalCouncil manifests require explicit allowCloud, API-only cloud
registry with apiBudget, localResourcePolicy profiles, approved candidates,
role skills, rank, expertCount, minLocal and minCloud. Bounded assignment
selects distinct candidates, maximizing summed declared rank subject to
mix and role constraints. It emits a single-round hybrid config, explicit
export phases, serialized local inference and cloud API reservation.
The config is not adopted automatically. No model selection beyond the
approved set, no unmetered cloud fallback, no prediction of task quality.

replication manifests accept up to eight distinct explicitly configured
RDC destinations with same provider/model/action (pull or load), desired
replica count and bounded overall deadline. Dry-run validates all
destinations without network. On execution, sequentially invoke the
existing device lifecycle admission, count verified completion or
idempotent already-installed/loaded results, and stop after desired count
or uncertain cleanup. Unconfirmed coordinator leases remain retained.
No rollback, destructive eviction, transfer of credentials, automatic
model installation on unknown devices or weight-digest attestation;
load residency may expire. Results are point-in-time confirmations.

Acceptance boundary: synthetic HTTP/SSE, cross-process budget contention,
accounting, mixed configuration and explicit RDC replication tests.
Actual cloud usage/credits require configured API credentials and live
provider validation. Physical multi-host replication and live local
model performance require accessible runtimes on the relevant devices.

API references:
https://developers.openai.com/api/reference/resources/chat/subresources/completions/streaming-events
https://platform.claude.com/docs/en/build-with-claude/streaming
https://ai.google.dev/api/generate-content
https://openrouter.ai/docs/api/api-reference/api-keys/get-current-key

## W11: operational readiness and benchmark evidence

Use `consilium model-manage -c examples/model-management/readiness.json`
to inspect host RAM/VRAM, local Ollama/LM Studio catalogs and the
presence/format of supported provider credential environment variables.
Values are never printed. Explicit route checks accept up to 32 routes.
Local route checks use fixed loopback endpoints; cloud catalog GET is
skipped unless allowCatalogNetwork is true and the relevant credential
is configured. A shared bounded deadline applies to route checks; the
local inventory has its own existing bounded probes. --dry-run does
not probe any endpoints. Readiness status describes the diagnostic,
not inference readiness. No model loading, paid generation, automatic
service launch or download. Actual live inference must be deliberately
qualified with the existing budgeted external benchmark or explicit
local benchmark operation.

Optional sampleIntervalMs (100..5000) on either Ollama or compatible
local benchmark operations enables a serial whole-host sampler during
the request. Report sample count, failed samples, GPU sample count,
first observed RAM/VRAM use, observed maxima and differences from the
first observation. Missing GPU values remain null. Sample spacing is
the interval plus actual probe time. The first observation may occur
after dispatch; an observed maximum is not a continuous peak, and
host-wide measurements cannot attribute memory to one model. Sampling
can add measurement overhead and bounded final probe latency.
An uncertain request retains its lease and partial observation.

benchmarkComparison manifests accept an explicit registry, canonical
benchmark manifest, two to eight distinct agent IDs and one to sixteen
previous external benchmark reports. Every report must contain the same
complete bounded agent/case matrix and match the manifest hash and exact
route fingerprints. Completed rows require a unique correlated request ID
and confirmed cleanup; failed/skipped cells count as incorrect. Reject
duplicate report or request IDs, missing cells, mismatched routes and
invalid correctness labels. Reports are operator-owned, not signed.
Output per-case accuracy over repeated trials, matched-trial wins/losses
and per-case wins/losses/ties. Repeating the same tasks does not create
independent cases; no significance, general-quality claim or automated
route change is made. No network or execution occurs during comparison.

The standard npm test command uses bounded concurrency=2 to reduce
timing contention. The npm package now includes model-management,
cluster inventory and external benchmark examples referenced in docs.

## W12: live local qualification and accounting on rejected answers

Local Ollama and compatible-provider benchmark operations accept an
optional benchmarkCase object with task and expected text. Both are
canonical, bounded UTF-8 strings (4096/512 bytes respectively).
Only explicit benchmark actions accept this field. The existing fixed
arithmetic prompt is the default. Responses are scored without returning
raw task/answer text; exactMatch retains historical case-insensitive,
trimmed comparison. formatTolerantMatch additionally ignores terminal
period/question/exclamation marks and repeated whitespace. This is a
separate formatting metric, not semantic correctness or a replacement
for strict scoring. No generated code is executed. Local benchmark
execution uses the same admission, deadline and memory sampling rules.

Budgeted API dispatch now preserves model-correlated accounting from
parsed HTTP responses even if text completion is invalid, truncated by
a finish reason, or cancelled after receipt. Missing correlated accounting
on a parsed HTTP 200 response blocks future admission, as do missing
counts or reported overrun. A network interruption or parser failure
before a response can be returned still consumes the full reservation,
without inventing usage. Costs are compared in USD to the reserved
micro-USD amount converted to USD. No actual provider invoice guarantee.

Live qualification on Home, 2026-12-08: existing Qwen3-1.7B-Q4_K_M
GGUF (1,282,439,328 bytes), temporary llama.cpp HTTP server on loopback,
1024 context, one slot, zero GPU layers, reasoning off. No weight
download. The catalog advertised the explicit model alias. Three SSE
benchmarks returned confirmed complete replies, with exact-match scores
0/1/1 and TTFT 1804/886/750 ms. All three leases released and the owned
server process exited. These are short CPU-mode smoke measurements;
not representative throughput, GPU qualification, or general quality.
Cloud credentials and a second physical node were unavailable.

## W13: CUDA qualification and local profile ranking

`model-manage` accepts ggufScan manifests with an explicit absolute root,
bounded depth (0..8), entry count (up to 20000), model count (up to 256),
file-size threshold and optional exact excluded directory names. The scan
does not follow directory or file links, read tensor data, start a server
or download weights. It validates the 24-byte little-endian GGUF v2/v3
header, reports file bytes and header counts, and flags filename-based
quantization hints, split files and possible auxiliary models. A header
does not validate the model or establish text capability, integrity,
runtime compatibility or VRAM requirements. Depth limits/exclusions and
truncated scans are explicitly reported. Use only an operator-controlled
tree; concurrent filesystem changes are not fully protected against.
On Home, D:/LLMs with ten explicitly excluded runtime/cache directories
and depth 4 yielded 58 header-valid files, of which 17 were within a
12 GiB file-size threshold and not flagged split/auxiliary. Six directories
were depth-limited. This is a scoped inventory, not a count of models.

The localProfileRanking manifest is a read-only offline selector.
Supply 3..16 canonical fixed-answer cases, 1..16 explicit model/runtime
profiles, and a complete profile/case matrix. SHA-256 of the canonical
case list and each profile descriptor must match. Missing cells,
duplicate cells, wrong hashes, invalid metrics and contradictory
completion/correctness are rejected. Each eligible profile must complete
every case, meet minimum correctness, and have known sampled whole-host
RAM/VRAM maxima within the declared limits. Rank by exact-match count,
median wall latency, sampled VRAM maximum and stable ID. Missing TTFT
remains unknown. The output recommends a profile but never modifies
routing, starts a server or runs inference automatically. These are
operator-supplied observations, not independently authenticated
benchmarks; profile hashes bind the declared descriptor, not actual
weights, hardware, binary or runtime behavior.

### Live qualification 2026-12-08

Home RTX 5080, stock existing llama.cpp b9297 CUDA 13.1, one server slot,
reasoning off, flash attention on, explicit ctx/K/V cache settings,
loopback endpoints, existing GGUF files. No download. Three fixed
tasks (arithmetic, JavaScript, copying 20 words); four profiles, 12/12
completed and exact matches. First request included warm-up effects.
For the 21-output-token copying task:

| Profile | Context | KV | TTFT ms | Wall ms | End-to-end tok/s | Server decode tok/s |
|---|---:|---|---:|---:|---:|---:|
| Qwen3-1.7B CPU | 1024 | f16 | 384 | 1451 | 14.5 | 19.68 |
| Qwen3-1.7B CUDA (99 requested layers) | 1024 | f16 | 27 | 87 | 241.4 | 342.65 |
| Qwen3-1.7B CUDA (99 requested layers) | 4096 | q8_0 | 27 | 94 | 223.4 | 310.98 |
| Gemma-4-E2B CUDA (99 requested layers) | 1024 | f16 | 52 | 144 | 145.8 | 226.44 |

The checked-in local-profile-ranking.json contains the twelve observed
measurements. GPU 1K is recommended for this small matched workload,
not for general coding quality. Context and KV changed together; no
isolated causal KV-cache benefit or long-context performance is proven.
Server decode rates are taken from llama.cpp logs, not the client's
end-to-end timing. GPU layer flags and CUDA device are explicit, but
actual tensor placement is not independently attested. Host memory
samples include other workloads and are not per-model consumption.
Two CUDA servers with 4096 context then ran a real one-round hybrid
council (Qwen expert, Gemma expert, Qwen chair), 3/3 confirmed responses.
All owned temporary processes exited and their ports were no longer
listening. The legacy external-role consent flag was set explicitly
for those loopback-only routes; no cloud API was contacted. The two
servers shared one physical GPU, not a multi-host cluster.

## W14: repeated qualification and resident profile planning

Three explicit model-manage actions extend W13.

- `benchmarkSeries`: an existing Ollama or compatible local benchmark
  operation without an embedded case; 3..16 distinct fixed-answer cases,
  optional separate warm-up, 1..8 repetitions (at most 64 scored
  requests), shared deadline (1..600 s). Dry-run validates without
  contacting a server. Each request uses the existing lease, admission,
  timeout, and optional memory sampler; the series does not hold an
  exclusive lease between requests. On a noncompleted or unconfirmed
  receipt it stops dispatching and reports every remaining case as
  skipped. It never starts, downloads, unloads or evicts a model.
- `repeatedProfileRanking`: 2..8 complete matched profile/case matrices
  (at most 512 cells), distinct trial IDs, case and profile hashes.
  Every trial must individually meet the declared quality and sampled
  host-memory limits; the profile must satisfy minContextTokens.
  Rank eligible profiles by total exact matches, median completed
  wall latency, peak sampled VRAM and stable ID. Repeated cases are
  not independent examples. This is descriptive operator-supplied
  evidence, not a confidence interval, hardware attestation, or
  general quality claim.
- `residentProfilePlan`: select one qualified profile per approved role
  (up to eight), with distinct declared models and per-role minimum
  context. Sum operator-provided incremental RAM/VRAM envelopes and
  enforce the smaller of budget and available memory after reserves.
  Search is bounded to 100000 states; exhausted search fails closed.
  Optimize correctness, summed median latency and VRAM use. The
  returned assignments are a plan only; no process start, route
  adoption, automatic eviction or physical allocation. Snapshot
  values and profile descriptors need fresh admission/verification
  before actual deployment. Whole-host sampled peaks must not be
  added as incremental model allocations.

Examples:
`examples/model-management/benchmark-series.json` (dry-run template);
`repeated-profile-ranking.json` (live observations from W14);
`resident-profile-plan.json` (illustrative incremental estimates, not
measured concurrent allocation, intentionally insufficient to demonstrate
safe refusal).

### Live measurements 2026-12-08

Home RTX 5080, existing GGUF files, loopback-only servers, context 4096,
one slot, flash attention enabled, reasoning off, prompt-cache RAM set
to zero. Default sampling; no seed/temperature control asserted.
Five fixed tasks: arithmetic, JavaScript, ordering, copying words and
retrieval (491 input tokens including the template in the tested
profiles). Warm-up excluded from scoring. Four profiles, two trials,
40 scored calls; five additional scored calls for MoE, one trial.
All five separate warm-ups and 45 scored requests completed with
released leases; all temporary owned processes exited.

| Profile | Runtime | Requested GPU layers | KV | Exact | Median wall ms | Median TTFT ms | Sampled host peak VRAM MiB |
|---|---|---:|---|---:|---:|---:|---:|
| Qwen3-1.7B Q4_K_M | b9297 CUDA 13.1 | 99 | f16 | 4/10 | 83.5 | 45 | 4205 |
| Qwen3-1.7B Q4_K_M | b9297 CUDA 13.1 | 99 | q8_0 | 4/10 | 71 | 35.5 | 4106 |
| Ternary-Bonsai-2.5-27B PTQ1_0 | prism-b12303-ba8becb | 99 | f16 | 10/10 | 234.5 | 167 | 11006 |
| Ornith-1.0-9B Q8_0 | b9297 CUDA 13.1 | 16 | q8_0 | 10/10 | 2020.5 | 1818 | 7460 |
| Qwen3.6-35B-A3B UD-Q2_K_XL | stock v1.1.1, --cpu-moe | 99 | q8_0 | 5/5 | 4229 | 3673 | 4240 |

MoE single-trial observed wall times (ms): 6377, 4229, 3824, 4096,
6893; TTFT: 4550, 3535, 3673, 1479, 6600. Not in the repeated-ranking
matrix because the second trial was not run. Actual layer placement
was not independently attested. The larger GPU-resident ternary
configuration was faster on these cases than the partially offloaded
9B and CPU-expert MoE configurations; not a controlled architecture
comparison. At identical configured context and same model/runtime,
Q8 KV had lower sampled whole-host maxima and median latency than
FP16 in this short two-trial experiment. These noisy host samples are
not model-specific KV memory measurements, and 491 input tokens do not
qualify performance at a filled 4096-token context. No long-context
quality, multi-host or cloud qualification claim. The repeated selector
requires 5/5 in both trials and ranks ternary27 first; it rejects both
small-model configurations despite their lower latency. Live service
startup and model placement remained operator-controlled.

## W15: owned local process execution and qualified benchmark routing

`managedBenchmark` launches exactly one explicitly approved llama-server
executable and existing GGUF file (local absolute paths, header checked).
It uses fixed arguments for context, GPU layers, KV type and optional
CPU-MoE placement; no arbitrary arguments, model downloads or shell.
A fresh hardware snapshot must cover the declared incremental allocation
and reserve. This is admission, not a hard GPU memory limit.
The same device lease is held throughout startup, inference and shutdown.
Per-request leases live in an owned temporary directory. Other cooperating
processes must use the same outer device ID and lease directory.
A port availability check precedes launch; an occupied endpoint is refused.
A random model alias and temporary API key protect the loopback endpoint.
The key is never included in a receipt or cloud request. The child inherits
a limited set of OS and library lookup variables. The operator must trust
the binary, files, libraries, local users and parent directories; this is
not an OS sandbox, authenticated peer identity or process-tree containment.
The process is spawned without a shell, and termination targets its own
child handle only. Exit must be observed before the outer lease is released.
On uncertain exit the lease and temporary directory remain for manual
recovery. A coordinator crash may leave a child behind; no automatic stale
lease reclamation. Deadline includes startup and benchmark dispatch,
with bounded shutdown and probe/sampling overhead afterwards.
No persistent server or multi-server process management yet.

`qualifiedManagedBenchmark` validates the repeated comparison, intersects
qualified ranked profiles with explicit approved launches, verifies declared
model filename, GPU layers, KV and context, then runs the chosen benchmark
with fresh admission. No implicit fallback. CPU-MoE profiles are not
eligible through this selector because the W14 descriptor does not encode
expert placement. Runtime label and weight identity are operator-declared,
not cryptographically attested. Case and configuration hashes bind the
declared settings in the receipt, not binary/model file contents. The
command does not change general council routing. Both commands support
--dry-run (no file checks, server start or network calls).
See examples/model-management/managed-benchmark.json and
qualified-managed-benchmark.json (Windows placeholder paths, replace with
approved paths). Local case size cap is now 32768 UTF-8 bytes, still bounded
by transport and CLI limits; remote deployment argument caps remain.

### Live qualification 2026-12-08

Home RTX 5080, existing weights, own authenticated loopback processes.
The qualified selector chose ternary27 using W14 evidence and completed
5/5 scored tasks; child exit and outer lease release confirmed.
A separate Ternary-Bonsai 27B profile with context 8192 and Q8_0 KV
completed 3/3 fixed-word retrieval tasks, with reported input counts
1844/3544/7044, TTFT 881/941/1570 ms and wall times 974/999/1628 ms.
Observed host VRAM maximum 10860 MiB. All owned children exited.
Qwen3-1.7B with context 16384 Q8_0 returned two incorrect completed
answers (3544 and 7044 input tokens); a third request was unconfirmed.
The series halted and owned process exit and outer lease release were
confirmed. No claim of 16K or 32K quality. Repeated filler retrieval
is a narrow diagnostic, not a representative long-context benchmark.

A separate illustrative council comparison used two authenticated temporary
loopback servers (Qwen3-1.7B CPU and Ternary-Bonsai 27B CUDA, context 4096).
One synthetic arithmetic task, two experts and one chair in each run.
Homogeneous Qwen: 28205 ms, 3/3 successful calls, 403 output tokens total.
Mixed Qwen/Ternary with Ternary chair: 10240 ms, 3/3 successful calls,
626 output tokens total. Both final texts contained the expected integer
323; this is a substring check, not a correctness or reasoning verifier.
The comparison is confounded by device placement, output lengths, and
one task only. The two processes were manually controlled for this
experiment, not launched by the single-child manager; both exited.
No claim of optimized council composition or multi-device orchestration.

## W16: managed multi-model council and recovery evidence

`managedCouncil` owns up to four explicitly approved llama-server
processes on one host/GPU namespace, with one shared cooperating
device lease. Each launch declares its incremental RAM/VRAM envelope,
identical reserve, device and lease directory, distinct port and profile
ID. Before startup check the summed envelope; before each subsequent
launch recheck free capacity against remaining allocations and reserve.
These are advisory admission checks, not hard memory partitions.
Servers bind loopback, use a shared temporary API key and independent
random model aliases. No arbitrary flags, remote endpoints, automatic
downloads or unrelated process termination.

A private Node worker runs the real Consilium hybrid runtime with a
restricted environment, local-compatible routes only and serialized
external role calls. Legacy explicit export flags are needed for that
runtime; no cloud route is allowed by the worker. The manifest accepts
either a single task (up to 8192 UTF-8 bytes) or up to eight explicit
fixed-answer cases, one to four experts and one chair. Task mode
returns a concise chairman response (512 output token limit, requested
120 words); benchmark mode compares the actual chair text rather than
the decorated result. A failed/unconfirmed role stops subsequent cases.
Every owned worker/server must exit before the shared lease is released.
No persistent serving, dynamic eviction, OS sandbox, hard GPU allocation
or process-tree containment. Deadlines bound startup/dispatch; shutdown
and sampling can add bounded overhead.

`qualifiedManagedCouncil` applies the repeated-profile resident planner
to explicitly approved candidate launches and role-specific candidates.
The planner requires distinct declared models, quality/context eligibility
and aggregate RAM/VRAM limits. Rechecks launch descriptors and fresh
admission before execution; no implicit fallback. The evidence is
operator-declared and not binary/weight attestation. CPU-MoE candidates
are excluded because existing evidence lacks expert-placement identity.

A prelaunch journal, bounded start-event records, and terminal receipt
are stored under the existing private lease directory. Receipts contain
hashes, profile IDs, timing/usage metrics and cleanup state, not raw
task/answer content or temporary credentials. Hashes are not a privacy
guarantee. `managedCouncilHistory` reads bounded metadata, marks missing
terminal evidence as requiring manual verification and suppresses legacy
unverified correctness. Process IDs/ports are recovery hints only; no
automatic killing or lease reclamation after coordinator crash. Inspect
actual processes and identity before manual recovery. Journals are
operator-owned/unverified; no automatic retention/deletion. Examples
managed-council.json, qualified-managed-council.json (intentional
insufficient placement), and managed-council-history.json are provided.

### Live validation, Home, 2026-12-08

Qwen3-1.7B CPU plus Ternary-Bonsai 27B PrismML CUDA, context 4096,
existing GGUF files. Automatic startup and teardown, no download.
Initial benchmark completed all nine calls but the evaluator incorrectly
included the external-role warning in exact-match; those legacy scores
are not valid quality evidence. Corrected chair-only benchmark:
three tasks, nine confirmed calls, 3/3 exact matches, case wall times
4685/4691/2092 ms. A separate task-mode trial initially failed to
confirm the chair response; after using a concise bounded chair prompt,
a new run completed three confirmed calls and returned 644 characters
in 14821 ms. Both successful runs recorded terminal evidence, exited
owned processes and released the lease. No general quality claim,
16K/32K or MoE-placement qualification, physical multi-host test or
cloud inference. Actual automatic candidate selection was validated by
synthetic dry-run; the W14 large-model pair refuses insufficient
resident memory in the supplied example.

## W17: matched council series, historical selection and recovery diagnosis

`managedCouncilSeries` rotates two to four explicitly approved council
topologies over three to eight identical fixed-answer cases, two or three
trials (up to 96 scored cases). Every variant is validated before execution,
uses one cooperating device/lease namespace and must have a distinct
configuration fingerprint. A per-run deadline and shared series deadline
bound dispatch. Each run owns its servers and releases its lease before
the next topology starts. Order rotates deterministically, not randomly.
After an incomplete or unconfirmed receipt, missing evidence or cleanup
failure, remaining cells are skipped and no winner is recommended.
No phase-level eviction or exclusive lease across the entire series.

`managedCouncilComparison` checks the projected matched matrix,
scoring version, unique run IDs, case and configuration hashes and
correctness/timing fields. Only a complete matrix with each trial
meeting minCorrectPerTrial permits selection; rank by total exact
matches then median wall latency. This is descriptive evidence,
not a confidence interval or general intelligence measurement.
The series output contains the projected evidence alongside summaries;
for schema-validated comparison manifests use schemaVersion, scoring,
caseIds, caseHash, variants, repetitions, minCorrectPerTrial and runs.
The actual execution validates completed underlying receipts and
confirmed cleanup before projecting them. Offline evidence remains
operator-owned and unverified.

`selectedManagedCouncil` takes the original approved series, matching
evidence and a new task. It checks case and topology fingerprints,
trial count and thresholds, revalidates the task against every approved
variant, and runs the selected topology with fresh resource admission.
No implicit fallback. Fingerprints bind declared settings and paths,
not binary/weight contents or device identity. A successful old benchmark
does not guarantee quality on a new task. Use the actual original series
manifest and its recorded evidence together; the placeholder launch
paths in managed-council-series.json do not match the live comparison
example. The latter was projected from four real terminal receipts.

`managedRecovery` reads an explicit journal ID and lease directory,
correlates the recorded lease identity against the current lease and
probes the recorded loopback ports (TCP connectivity only, no request
payload). Journal entries now include the lease ID. Missing leases,
different owners and refused ports do not establish device idleness
or process identity. No automatic PID killing, lease removal or
reclamation, even when all observed ports refuse connections.
Worker stdout decoding now preserves UTF-8 characters split across
chunks and counts actual bytes against the existing output limit.

### Live validation, Home, 2026-12-08

Ternary-Bonsai-2.5-27B PrismML CUDA Q8_0 KV, context 16384 and 32768:
each profile returned three exact retrieval answers, actual input
4044/8043/14043 tokens. Wall times (ms): 1594/2924/5245 and
1615/3105/5211 respectively. Sampled whole-host VRAM maxima:
11000 and 11651 MiB. Both servers exited and leases released.
The 32K profile started successfully but the largest actual input
was 14043 tokens; no filled-32K or general long-context quality claim.

Two council variants, three matched tasks, two rotated trials:
homogeneous (all roles Ternary 27B CUDA) 6/6 exact, median 1886 ms;
mixed (one Qwen3-1.7B CPU expert, Ternary GPU expert/chair)
6/6 exact, median 3688 ms. All 36 calls confirmed, four terminal
receipts and cleanup verified. The historical selector revalidated
these receipts' projected evidence and automatically chose the
homogeneous variant for a new task: three confirmed calls,
179-character chair answer, 3374 ms, owned process exited,
lease released and evidence recorded. The new task was not scored.
The comparison is confounded by device placement and small task set.
The second RDC device Job was online but read-only hardware inspection
via system:exec was denied; multi-host inference remains unqualified.
MoE placement optimization, persistent serving, cloud inference
and automatic crash recovery remain open.

## W18: bounded resident task sessions and mixed API councils

`managedCouncil.tasks` is an alternative to task or cases. Supply 2..8
distinct task IDs and independent tasks (up to 8192 UTF-8 bytes each).
One owned server set and worker handle the whole session under the
same deadline and cooperating device lease. Each task constructs a
new Consilium invocation; model weights remain resident, but prior
task text is not added to subsequent prompts. This is not an OS
isolation boundary or a guarantee about runtime-internal caches.
On failure the worker skips remaining tasks; confirmed responses
are returned as answers, with null for failed/skipped tasks. Answers
are capped at 8000 bytes each and the entire worker protocol at 64 KiB;
overflow fails closed. No task/answer fields are written to terminal
evidence. The parent now validates and projects row counts, order,
role identities, completion, timing, usage, reservations and answers.
A successful worker report does not override an unconfirmed cleanup.
The session starts only once and terminates all owned processes at
the end. No open daemon, cross-command persistence, dynamic phase-level
eviction or automatic crash recovery.

An optional `managedCouncil.cloud` object accepts explicit allowExport
true, 1..3 approved cloud API agents, and a persistent apiBudget.
Together with local launches the total is at most four routes. Only
fixed provider origins are accepted and credentials come from each
provider's environment variable, not from manifests. The operator
must understand that the selected cloud role can receive the task
and expert advice. Missing credentials, unusable ledger, blocked
budget or insufficient remaining full-schedule reservations fail
before launching local servers. Preflight is not an atomic reservation:
each request still reserves against the persistent ledger, and shared
consumers may exhaust it. All existing scope and export guards remain.
The registry's explicit apiBudgetScope=cloud meters only fixed cloud
origins, keeping random loopback aliases out of the stable price-card
policy. The default apiBudget still requires cards for every API
route. Cloud-only scope rejects non-API agents and local price cards
or local provider quotas. Mixed councils cannot claim local-profile
qualification, and the historical selector remains local-only.
Credential presence does not establish authentication; operator prices
are not provider-side billing enforcement. The example uses dummy
model/paths and illustrative prices, for dry-run only until replaced
and verified. No paid inference or cloud request in W18 validation.

### Live validation on Home, W18

Ternary-Bonsai 27B PrismML CUDA, 4096 context: one session of three
tasks, 9/9 confirmed role calls, one server startup (4977 ms),
total elapsed 15908 ms including startup/cleanup. Separate runs of
the same three tasks: 7876/9578/8230 ms, 25684 ms total and three
startups. Observed total reduction 38.1 percent; one nonrandomized
comparison, no independent quality scoring. Final strict-report
version also completed a separate two-task session (6/6 calls,
one startup, all owned processes exited, lease released). Verified
no answer/answers field in terminal receipts.

Ternary-Bonsai 27B, Q8_0 KV, context 32768: three fixed-word
retrieval cases with 16043/24042/30042 reported input tokens,
all exact matches. TTFT 6124/9450/12191 ms, wall 6192/9502/12243 ms,
sampled whole-host VRAM max 11446 MiB. Largest actual input
91.7 percent of configured context. Not a comprehensive long-document
quality or maximum context test. No new weights downloaded.
Cloud credentials were missing for all 11 cloud providers on Home;
mixed-budget logic tested with synthetic transport only. Job was
listed online, but execution permission was denied in W17 and
multi-host inference remains unqualified. MoE placement optimization,
phase-level swapping and persistent service across CLI commands remain
open.

## W19: foreground resident service and task scheduling

The optional managedCouncil.service mode keeps the approved local model
set resident across separate client CLI processes. It replaces task,
tasks or cases, and disallows cloud agents. The operator runs the
foreground coordinator explicitly. A service port distinct from all
model ports binds 127.0.0.1 only; both coordinator and client require
the same operator-provided 64-character lowercase hex
CONSILIUM_SERVICE_TOKEN. Generate a fresh random token in the operator
environment; never put it in a manifest, command line or journal.
The local trust boundary remains operator-owned binaries, directories,
processes and loopback; HTTP bearer authentication is not TLS or
OS peer authentication. No service is installed or auto-started.

Use model-manage with examples/model-management/managed-service.json
and, from separate clients, managed-service-submit.json. Replace
placeholder runtime, weight and lease paths before execution.
The service accepts at most 16 jobs, with one active job and a bounded
FIFO queue of up to four waiting jobs. Request bodies are bounded,
duplicate request IDs rejected within the current service lifetime,
and each job uses a new worker. The original model processes and
device lease are retained until the job limit, idle timeout, shared
deadline, cancellation or unconfirmed execution. No automatic retry.
A client disconnect does not prove that inference stopped; an already
active job can finish within its bounded deadline. A client timeout
is unconfirmed, not permission to retry. Idle timeout excludes active
and queued work. Job/overall deadlines include dispatch; shutdown
can add bounded overhead. Completed replies are returned in memory;
only sanitized technical metrics and request IDs are journaled.
CLI manifests are operator files and are not deleted by the service.
The recovery diagnosis now includes the service port and accepts up
to 20 process-start hints. No stale-lease reclamation or PID-based kill.

managedTaskSchedule accepts one to four explicit local-only council
topologies and up to 16 tasks with explicit variant assignments.
FIFO preserves submission order and groups consecutive same-variant
tasks; group-independent explicitly authorizes reordering to group
same-variant tasks (up to eight per batch). Responses are returned in
original task order. Each batch checks actual resource admission and
requires a complete correlated receipt, released lease and confirmed
process exit before the next batch. On an uncertain result, no further
dispatch. There is no exclusive lease across batches, no automatic
model or workload assignment, and no swapping within a council phase.
The service and scheduler are separate modes. This is bounded
residency reuse rather than an indefinitely running model daemon.

### Live validation on Home, W19

Ternary-Bonsai 27B PrismML CUDA, context 4096: one foreground CLI
coordinator and three separate CLI clients. One server launch,
three completed jobs, six confirmed role calls; per-job execution
wall times 1803/1906/2242 ms and queue times 0/1784/3689 ms.
All clients returned answers, the coordinator stopped at the job
limit, owned processes exited, lease released and evidence recorded.
No scoring of answer correctness. In a separate grouped schedule,
three tasks explicitly assigned Ternary/Qwen/Ternary planned three
FIFO batches or two grouped batches. Actual grouped run started
Ternary once (startup 5472 ms) and Qwen3-1.7B CUDA once (17107 ms),
completed all three tasks and returned answers in original order.
No matched live FIFO latency comparison. No foreign processes evicted,
no downloads or cloud calls. Job was online but system:exec remained
denied. MoE placement optimization, cross-device inference, phase-level
swapping, automatic workload classification and crash reclamation
remain open.

## W20: sequential phase placement and explainable workload routing

`managedPhaseCouncil` implements a deliberately separate text-only
advisory pipeline: one to three independent experts, followed by one
chair. Each role runs on an explicitly approved local GGUF placement.
Exactly one owned server is launched at a time; it must exit and
release its device lease before the next phase. Ports may be reused.
Each phase checks fresh memory admission and uses authenticated
loopback inference. Expert advice is treated as untrusted text,
truncated to 2000 characters per expert for the chair, and not
included in phase receipts. Final answer is returned in memory.
Phase output is capped at 256 tokens; a missing terminal response,
mismatched receipt, unconfirmed cleanup or deadline stops dispatch.
No fallback, downloads, foreign eviction, code execution or cloud.
Per-phase lease is not an exclusive reservation across all phases.
This is not full standard Consilium debate/revision parity, persistent
residency or OS process-tree containment. A new process is launched
even for consecutive roles with the same profile. No durable phase
journal or automatic crash recovery; the existing owned-server lease
rules apply. Configuration fingerprints bind the declared launch and
prompt hash, not actual weights or runtime binary.

`autoManagedSchedule` validates all explicitly approved local
topologies and applies a deterministic, bilingual lexical classifier
(coding, review, reasoning, translation, writing, general).
The operator supplies the workload-to-variant table; an optional
per-task workload overrides lexical classification. Ties and no
keywords become general, and absent mappings refuse the entire
schedule before any dispatch. There is no inferred authorization,
model quality guarantee or semantic classification. Fresh resource
admission and the W19 scheduler's FIFO or explicitly independent
grouping apply to selected variants. Decision metadata contains
scores, reason and approved variant, not raw task text.
Examples: managed-phase-council.json and auto-managed-schedule.json.

### Live validation on Home, W20

Qwen3.6-35B-A3B UD-Q2_K_XL, stock v1.1.1, 4096 context Q8_0 KV:
three identical scored tasks, one trial per configuration and a
separate warm-up. CPU-MoE with 99 requested GPU layers: 3/3 exact,
wall 1764/1074/989 ms, median 1074 ms, median TTFT 963 ms,
sampled whole-host VRAM max 3907 MiB. Partial placement with 16
requested GPU layers and CPU-MoE disabled: 3/3 exact, wall
1140/1077/829 ms, median 1077 ms, median TTFT 867 ms,
sampled whole-host VRAM max 6902 MiB. Both servers exited and
leases released. These are requested placement flags, not independent
layer-placement attestation. One small trial per configuration;
no reliable superiority or quality conclusion. The initial attempt
using the system PATH runtime (b9294) failed startup; owned child
exited and lease released. Retried with the previously qualified
explicit v1.1.1 binary rather than changing the installed runtime.

Sequential phase council: Qwen3.6 MoE CPU-expert placement followed
by Ternary-Bonsai 27B GPU chair, one arithmetic task. Both responses
confirmed, both children exited and leases released. Expert inference
9928 ms, chair inference 921 ms, full cycle 20615 ms; final text
contained the expected integer 323 (substring, not exact scoring).
Automatic routing separately selected MoE for a reasoning task and
Ternary for a JavaScript task according to the supplied workload
map; both completed with returned answers and terminal receipts.
This does not validate the suitability of the map on unseen tasks.
No cloud inference or downloads. Physical second-node qualification,
fine-grained expert placement tuning, broad quality benchmarks and
automatic crash reclamation remain open.

## W21: evidence-qualified workload routing

`evidenceManagedSchedule` builds the workload-to-council mapping from
explicit matched historical series, not an operator-selected winner.
It takes the approved variants, new tasks, and 1..6 workload-labeled
qualifications. Each contains cases, repetition count, per-trial
threshold, series deadlines and projected comparison evidence. All
approved topologies and tasks are validated before dispatch. The
case-set hash, configuration hashes, ordered case IDs, trial settings
and number of calls must match the series preview. Duplicate workload
labels, repeated case-set hashes and reused completed run IDs across
workloads are rejected. Only a complete qualifying matrix supplies a
route. An absent, partial or nonqualifying category refuses the entire
schedule; no cross-category or cloud fallback. The selected route
uses W20 classification (or explicit workload override) and W19 fresh
admission and grouping. Evidence remains operator-supplied, unsigned
and unverified; workload labels are operator-defined, exact short
answers are not general task quality, and repeated cases are not
independent. No automatic discovery of training or benchmark tasks.
The example evidence-managed-schedule.synthetic.json has placeholder
paths and explicitly synthetic receipts: use for dry-run only.
Real execution requires matching approved variants and actual evidence.

### Live validation on Home, W21

Two homogeneous local council configurations, both 4096 context and
Q8_0 KV: Qwen3.6-35B-A3B UD-Q2_K_XL (CPU-MoE, stock v1.1.1) and
Ternary-Bonsai-2.5-27B PTQ1_0 (PrismML CUDA). Three JavaScript
expression-evaluation cases, two rotated trials, four council
launches, 24 confirmed role calls. Both configurations scored 6/6
exact answers; median case wall times 7624.5 and 1189 ms,
respectively. Evidence recommends Ternary for this specific coding
case set. No general coding quality or significance claim.
Job remains online but system:exec is denied. No cloud requests
or downloads.

The evidence-selected Ternary topology then completed a held-out
JavaScript filter-length task through evidenceManagedSchedule; one
server launch, terminal receipt and cleanup confirmed, answer
contained the expected integer 2 (substring check, not exact scoring).

## W22: standard deliberation with managed phase placement

The new managedDeliberation command executes the actual Consilium.run
orchestration with approved local GGUF profiles. It supports the
standard expert, debate (two rounds), optional skeptic, chair, judge
and conditional revision/re-judge cycle. A role is assigned to an
explicit profile; the same profile may serve multiple roles. One to
four profiles, one to three experts, up to two revisions, bounded
per-call output (64..2048 tokens), per-phase deadline and one run
deadline. The existing external-role authorization, FIFO slots,
read-only overlay and retry/fallback rules remain in force. An
internal AsyncLocalStorage scope intercepts only the exact approved
routes; the reserved managed-w22 local-compatible aliases cannot
fall through to normal API dispatch outside this scope. The scope
is not a project configuration option. The internal hybrid export
flags satisfy the existing role policy, but no cloud routes or
credentials are provided. The coordinator uses a private temporary
cwd; this is not an OS sandbox.

Every dispatched phase launches an owned local server using the
existing managed benchmark lifecycle, checks fresh admission and
requires a correlated receipt, confirmed direct child exit and
lease release before accepting the response. On any failure or
unconfirmed cleanup, cancel the council and prevent later calls.
No arbitrary tools, sessions, cloud fallback or foreign process
eviction. A single model is resident at a time; even consecutive
calls using the same profile currently reload the weights.
The shared deadline includes dispatch, but resource sampling and
bounded process cleanup may add overhead. No exclusive lease across
the entire run or process-tree crash containment. Phase fingerprints
include prompt hash, output cap and declared execution settings;
they do not attest binary/weight content. Receipts omit raw prompts
and advisory answers. Only a complete run returns its final answer;
when revision is requested, judge acceptance and accepted/not-needed
revision are required. A configured reviewer with no assessable claims
is not silently counted as a completed review. This is a separate
model-manage manifest entry point, not yet main CLI/MCP/plugin parity.

### W22 validation on Home

A real standard two-round council used Qwen3.6-35B-A3B UD-Q2_K_XL
(stock v1.1.1, CPU-MoE) and Ternary-Bonsai-2.5-27B PTQ1_0
(PrismML CUDA), 4096 context, Q8_0 KV. Two expert calls, two debate
calls and one chair call completed; all five owned processes exited
and released their leases. Full cycle 66564 ms. Per-call inference
wall times: 5210, 1534, 20676, 4951 and 4722 ms. The final answer
contained expected integer 323 (substring check, not exact scoring).
A synthetic placement runner through the real Consilium cycle
verified nine calls including skeptic, judge, revision and re-judge;
the revised answer was selected and judge recommendation accepted.
This is structural integration evidence, not live model judge/revision
quality qualification. Separate tests verified unknown cleanup blocks
queued dispatch, invalid topology/cancellation, overlapping scope
isolation and no HTTP fallback for reserved aliases.
No downloads or cloud inference. Consecutive-phase residency reuse,
full crash recovery and real multi-host/remote provider qualification
remain open.

## W23: consecutive phase residency and placement study

Optional managedDeliberation.reuseResident=true keeps the current
owned GGUF server alive for consecutive roles assigned to the exact
same approved profile. The run-scoped session permits one outstanding
request and at most 16 calls; each request checks current reserve and
uses a bounded timeout. A completed request is provisional evidence,
not child exit or lease release. Before switching profiles or returning
a final answer, the coordinator requires a terminal session receipt,
confirmed direct-child exit, released lease and recorded evidence.
A failed request, expired deadline, missing receipt or failed cleanup
stops subsequent phases; no implicit retry or eviction. A different
profile starts a new session. This is not a permanent daemon, process
tree containment, full-run device lease or KV-cache isolation guarantee.
Default reuseResident=false preserves the cold mode.

The launch option cpuMoeLayers (1..256, only with gpuLayers>0 and
cpuMoe=false) maps to llama.cpp --n-cpu-moe N. This is a requested
placement flag, not a measured tensor-level placement. Existing
qualification formats lacking this field cannot authorize it.

managedPlacementStudy compares two to four explicit configurations
of the same local runtime and weights over two or three rotated
trials. Configuration may vary GPU layers, CPU-MoE count, context
or KV type. It requires disjoint scored and held-out task sets,
positive per-trial correctness thresholds, explicit observed memory
ceilings and a minimum context. The same candidate must qualify in
every scored trial. Rank by total exact matches, median wall time
and sampled whole-host VRAM, then run one held-out trial of the
winner. If the held-out gate fails, recommend nothing; do not test
alternative candidates against the same held-out set until one passes.
Stop on unknown cleanup, mismatched receipt, changed files, missing
measurements or exhausted deadline. Runtime executable SHA-256 and
weight size/mtime/first-64KiB hash are checked before/after each run.
This is not full-weight or library attestation, statistical proof,
continuous peak measurement or general workload-quality evidence.
The study returns advisory evidence; no automatic config mutation.

### W23 live validation

The first resident mixed run completed three requests and failed the
fourth; all four servers exited and leases released. The cause was
not established. With output cap 1024 (instead of 512), per-request
timeout 60s and per-phase 80s, the same arithmetic task completed
five roles in 64234 ms, four launches. Last Ternary server served
debate and chair. The final answer contained 323. All four launch
journals have terminal receipts. No matched latency superiority
claim due to changed caps and small sample.

Qwen3.6-35B-A3B UD-Q2_K_XL, stock v1.1.1, 4096 context Q8_0 KV,
99 GPU layers: full CPU-MoE and 24 first MoE layers on CPU, two
rotated trials, three scored cases per trial. Each profile 6/6 exact.
Median case wall 1122.5/878.5 ms, sampled whole-host peak VRAM
4216/10547 MiB. The faster partial profile failed held-out correctness
(2/3, requirement 3/3); study status insufficient, no recommendation.
Five launches completed and released leases. No new weights or
cloud requests. Do not select partial placement solely by latency.

## W24: durable launch evidence, service controls and tool entrypoints

The single-server benchmark/phase/resident lifecycle records an
exclusive fsynced intent before spawn, with run ID, cooperating
device/lease identity, profile, configuration hash, port and
coordinator PID. Spawn PID and terminal exit/lease status are
appended and fsynced. No prompts, answers, tokens or secrets are
persisted in the launch journal. A failed terminal write prevents
a completed receipt. managedLaunchRecovery reads a bounded journal,
checks event order and lease correlation, and reports incomplete
or terminal state. It never kills processes, reclaims stale leases
or treats PID hints as verified identity. A simulated coordinator
process exited after intent (before spawning a model); the inspector
preserved the journal and matching lease. Live terminal journal
from W23 was also read and correlated with the absent lease.
A crash before intent or between spawn and PID append is still
possible; OS-backed process containment and safe automated recovery
are outstanding.

managedServiceControl uses the same local bearer token as service
submit. status reports active/queued/accepted/completed counts.
stop is an authenticated graceful stop request: refuse new work,
skip queued jobs, let the bounded active job finish, then close
and release the owned resources. A 202 acknowledgement is not proof
of exit; cleanupConfirmed is always false in the control reply.
Verify the coordinator terminal receipt or recovery diagnosis.
No auto-restart, daemon installation or process killing.

MCP tool consilium_managed_deliberation and native OpenCode plugin
tool consilium managed use one operator-owned manifest configured
by the absolute CONSILIUM_MANAGED_MANIFEST environment path. Tool
callers supply only task text and optional execute boolean. Default
is dry-run, execution requires CONSILIUM_MANAGED_ALLOW_EXECUTION=1
and execute=true. No tool-supplied path, model, command or credentials,
no workspace discovery, no cloud or arbitrary tools. The plugin
registers the extra tool only when the manifest environment variable
is configured. Keep the manifest outside untrusted project control.
The MCP server now requests cancellation on shutdown and gives
queued processing up to 15s to settle; forced exit after the bound
does not guarantee child cleanup. Both host integrations passed
synthetic dry-run/denial tests; live inference exercised through
the shared library rather than through an actual MCP host/plugin.
CLI examples: managed-deliberation.json, managed-placement-study.json,
managed-launch-recovery.json, managed-service-control.json.
Example paths/model names are placeholders, not approved live paths.
Job online but system:exec SCOPE_DENIED. Real multi-host execution
and cloud qualification remain external blockers.

Additional real MCP stdio smoke: spawned the packaged bin/mcp.js
entrypoint with an operator-owned temporary manifest and explicit
local execution enablement. Initialized protocol 2025-06-18,
listed the new tool, completed dry-run and executed a synthetic
arithmetic task. Two roles completed on one Ternary server,
final answer contained 45, terminal journal recorded, direct child
exited and lease released. MCP process exit 0. Native OpenCode
plugin host execution remains unqualified.

## W25: cleanup and distribution audit

Owned single/multi-server launches now check loopback ports after
direct-child exit and before releasing the cooperating device lease.
Only ECONNREFUSED is evidence of a closed IPv4 loopback listener;
accepting or unknown ports retain the lease. A bounded observation
does not prove process-tree containment, future availability, or
absence of other GPU allocations. No foreign socket or PID is killed.
Multi-server completion also fails closed if terminal journal writing
fails. Tests exercise an unrelated listener which remains untouched.

Placement study: Ternary-Bonsai-2.5-27B PTQ1_0 on PrismML CUDA,
99 requested GPU layers. Three candidates, two rotated trials each:
4096/Q8_0 (6/6, median 228.5 ms, sampled host peak 10686 MiB),
4096/F16 (6/6, 212 ms, 10948 MiB), and 8192/Q8_0 (5/6,
10914 MiB; failed per-trial correctness gate). The 4096/F16 winner
also passed three held-out arithmetic, JavaScript and text retrieval
cases (3/3, median 196 ms). Seven owned launches completed with
released leases and recorded evidence. Retrieval tasks used synthetic
filler, not a representative RAG benchmark. Observed peak is for
the whole host; no isolated KV effect or general quality claim.
No automatic production profile mutation.

Distribution: scripts/verify-package.mjs checks two same-build
archives, public export targets, offline installation into a clean
consumer with isolated npm config/cache, all 22 public JS subpath
imports, CLI version and four managed dry-run manifests. npm-publish
uses the verified archive with SHA-256 recheck and no rebuild.
runtime-qualification.yml is a manual-only Windows/Linux/macOS
Node 24 matrix; it was not dispatched. See docs/releasing.md.
The native OpenCode binary v2.4.5 is installed on Home, but live
native-plugin execution was not attempted because an isolated
host configuration and local-only provider route were not verified.
MCP stdio live validation remains the W24 evidence.

## W26: Windows owned-model jobs and canonical paths

On Windows, managed llama-server launches use a private Win32 Job Object
with kill-on-close and suspended assignment. The built-in Windows
PowerShell helper reads one operator-generated launch request on stdin;
EOF signals coordinator loss. Job cleanup is confirmed by zero active
processes, followed by the existing loopback check. No stored PID is
used for termination. Ambiguous cleanup retains the lease. A live
Ternary inference and coordinator crash were exercised on Home; port
closure and restored VRAM were observed. On POSIX, the direct-child
mechanism remains, without crash-tree guarantees. The council worker
is separately tracked. See the W26 acceptance plan for limitations.

The W26 six-domain exact-answer placement study is available as
examples/model-management/managed-placement-study-w26.json. Both
F16 and Q8_0 failed the strict per-trial gate; no profile was recommended
and the holdout was not executed. This is a bounded fixture, not a broad
quality benchmark. Local-only static configuration is not OS egress isolation.

## W27: atomic ownership and native host smoke

Windows starts a process already assigned to its job using the Win32
job-list creation attribute; no post-creation assignment gap. On POSIX,
a detached watchdog verifies its own process group and signals only that
live group on EOF or owned server failure. A read-only group-disappearance
observation and loopback closure are required before cleanup is accepted.
The POSIX mechanism does not cover descendants that escape the group or
watchdog death. See docs/plans/runtime-acceptance-w27.md for evidence and
remaining limits.

The native OpenCode V2.4.5 host successfully executed the managed tool using
a local deterministic tool-calling fixture and real resident Ternary GPU
expert/chair inference. The operator-only smoke harness
scripts/smoke-native-opencode.mjs defaults to dry-run and takes explicit
absolute executable and managed-manifest paths; --execute is required for
real inference. No provider credentials are inherited. Static provider
policy is not OS-level network isolation.

## W28: file identity and real autonomous native smoke

Managed lease and evidence files use bounded regular-file identity checks.
Native/MCP explicit managed execution is single-flight per host process;
separate processes still require the same operator-owned device lease.
The private directory remains a trust boundary; these checks do not defend
against a hostile administrator or guarantee atomic conditional unlink.

The native smoke harness now accepts --router-manifest (exclusive of
--execute), running an approved real local routing model while the managed
council remains dry-run. Use the paired native-smoke-managed.json and
native-smoke-router.json examples with approved paths, the same private
lease namespace and distinct ports. A Qwen3-1.7B tool choice was verified
through the real OpenCode host. See the W28 acceptance report.

## W29: bounded local service supervision

An explicit supervisedManagedService manifest wraps a local managed council
service in a foreground supervisor. The previous run must have confirmed
process cleanup, released lease, closed ports, matching durable intent and
terminal receipt including lease ID, and zero accepted jobs before a
listener/owned-server failure can trigger another admission. Restart count,
backoff and deadline are bounded. Clean idle/job-limit/operator stop is
terminal; no accepted or ambiguous job is automatically replayed. A new
lease or occupied port blocks restart without mutation. Startup failures
without a verified service receipt do not qualify. See the example
supervised-managed-service.json and W29 acceptance report.

## W30: managed status and correlated tool routing

Native managed_status and MCP consilium_managed_status return read-only
operator-configured topology and advisory lease state, without network,
process launch, paths or lease identifiers. A missing lease is not proof
of idleness. The smoke harness accepts --multi-tool after --router-manifest
and requires exactly one status followed by one dry-run plan, matching
call/result identity, final model stop and natural host termination. See
W30 report for a positive Gemma run and negative Qwen duplicate-call run.
The diagnostic script replays four known synthetic failures with direct
and derive/review responses; it is exploratory, not a qualification gate.

### Managed autonomous execution and durable admission

The operator may select `answerFormat: "task"` in managed deliberation to request the original task's output format rather than the default report. This mode is incompatible with findings and revision rounds. Tool callers cannot change the manifest's policy.

Native and MCP managed execution use a durable, receipt-only operation ledger in the operator-controlled lease directory. Exact normalized task text, device and configuration are bound before dispatch; an optional operationId is an additional correlation binding, not permission to repeat the same task under a new ID. A successful duplicate returns status replayed, execution false, and previous execution metadata, not the original answer. Conflicts and incomplete receipts fail closed. CLI operators can opt into the same policy with the idempotentManagedDeliberation manifest action (deliberation plus optional operationId). The legacy managedDeliberation action is an explicit operator-directed run, not automatically deduplicated.

This is cooperative at-most-one admission within the same private namespace, not exactly-once execution. It does not deduplicate paraphrases or different device/lease namespaces; no automatic removal of incomplete intents is performed.

### CPU-only protocol qualification

Service adapter callbacks must return cleanupConfirmed=true with a completed answer; a mere successful text result is no longer sufficient. This is an intentional stricter contract for direct callers of serveCouncilQueue. The managed council worker already returns that proof after owned-process cleanup. Synthetic test generations exercise serial admission, job-limit completion and listener shutdown without loading a model. These tests are not a real inference soak or production capacity claim.

### CPU-only autonomy and recovery drills

The Native qualification gate can be exercised with deterministic tool calls, the real MCP subprocess and an isolated owned Node HTTP model fixture. This validates transport, role dispatch, resident reuse and cross-interface deduplication, not real model autonomy or the native OpenCode host. The supervisor derives the expected case/configuration hashes from each actual invocation before accepting its journal receipts. Resident cancellation suppresses late replies. The service-only endurance script uses fresh loopback listeners and synthetic callbacks; no LLM, physical GPU, external provider or production service is needed.
