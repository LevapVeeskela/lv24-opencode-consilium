# W26 consolidated runtime acceptance

Base: W25 bbe8643. Scope: CI portability, runtime safety and local qualification, not a feature expansion.

## CI defects found and addressed

W25 qualification: Ubuntu passed; Windows and macOS failed. Windows runner's short TEMP path (RUNNER~1) and macOS /var versus /private/var exposed mixed lexical/canonical path handling. Canonicalize context roots and isolated native worker temp roots, accept canonical artifact references alongside lexical references while still enforcing real containment, and make fixture paths canonical where asserting platform-returned paths. Added regression tests for canonical aliases and an escaping parent junction; no safety test disabled. New CI must verify both platforms.

## Managed Windows containment

Windows PowerShell 5.1 (system path, no profile, non-interactive) compiles an embedded narrowly scoped Win32 helper using built-in Add-Type. It creates a private Job Object with KILL_ON_JOB_CLOSE, launches the approved executable suspended, assigns it before ResumeThread, and never opens a process by PID. No inherited job handle. The coordinator pipe is the lifetime signal; EOF triggers termination of the owned job. The helper confirms zero active processes before reporting cleanup; missing/invalid cleanup evidence retains the lease. The port check remains separate. Normal cleanup is bounded termination, not a graceful model-specific shutdown. The journal's PID hint is the wrapper PID, not authority to terminate a server.

The CPU-only test suite includes a real listening grandchild and abrupt termination of its owning coordinator on Windows. Local GPU qualification: Ternary-Bonsai-2.5-27B PTQ1_0 / PrismML CUDA, 4096 F16, two real managed sessions. Normal inference returned 5, job assignment and cleanup confirmed, port closed, journal terminal, lease released. A subsequent inference returned 5 before controlled coordinator termination: port closed, free GPU memory 14215 MiB before / 14230 MiB after, matching incomplete journal and retained isolated test lease. Recovery is deliberately read-only. Initial crash harness attempt with a restricted environment was denied by admission before launch; retry under normal coordinator environment succeeded. Not evidence of automatic lease reclamation or service restart.

POSIX retains direct-child ownership; process-tree containment after coordinator death is not claimed. Council's Node worker is still a separately tracked direct child, not a Windows Job member. PowerShell/Win32 helper failure is fail-closed rather than falling back to an uncontained model. Durable lease file content is synced before dispatch; directory-entry durability across power loss is not guaranteed. Live child exit before cleanup aborts inference and prevents completed result acceptance.

## Expanded exact-answer workload

See examples/model-management/managed-placement-study-w26.json. Same Ternary weights/runtime, two rotated trials each, six short exact-answer cases covering coding, review, reasoning, writing, translation and synthetic retrieval. All 4 launches completed with cleanup and evidence. F16 4/6 + 4/6, observed host VRAM peak 8328 MiB; Q8_0 5/6 + 5/6, peak 8082 MiB. Neither meets the predeclared 6/6-per-trial gate; holdout not dispatched and no profile recommended. This is not a representative RAG or general-quality corpus. Existing smaller W25 result does not override this failure. Case hash 67f116c17a6aade1fcf2f0c95a296db309cdabce3c083582ba9dface2fd8de4c; held-out hash d8114390774749b4e235a94fe7e1a3a394b23d2575d3cdc5cb940049c0d46fb7.

## Open acceptance gates

Physical Job execution still denied, cloud inference not authorized, Linux/macOS crash containment and automatic supervised service restart not qualified. Native plugin live host qualification remains separate from W24 live MCP. No release or version bump. Full cross-platform CI must pass before unrestricted release readiness is claimed.
