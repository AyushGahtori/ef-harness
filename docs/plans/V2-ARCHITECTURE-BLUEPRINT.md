# EF Harness V2 Architecture Blueprint & Implementation Status

Synthesized from the dual-AI Deep Research review (30 Dec 2026) and grounded directly in EF Harness's local-first desktop architecture (Node 24 daemon over Named Pipes, SQLite WAL `state.db`, isolated Git worktrees, ThreePoolCapacityScheduler, and DeepSeek V4.1-Flash-1214 live telemetry).

## Key Architectural Decisions (What We Adopted vs. Rejected)

### Adopted (Local-First Desktop Fit)
- **Selective simplification + hard structural boundaries:** Keep EF's SQLite WAL state graph, Git worktrees, Red-Before-Green verifier, and append-only KV-cache prefix determinism; eliminate brittle intermediate choke points.
- **P0.1 Visible Check Attempt #1 Diffs (`e35b54a8`):** Surface concrete `expected=` / `observed=` diffs on Attempt #1 for visible checks while keeping held-back checks strictly redacted (`packages/verifier/src/runner/clean-verifier-runner.ts`).
- **P0.2 Zero-FP CFG-Aware AST Gates + Security Omissions (`7d857d70`):** Exempt cleanup catches inside `catch`/`finally`, null-guarded `JSON.parse`/`req.json()`/`new URL`, `// ef-allow:swallow(<reason>)`, telemetry log-only catches, disabled buttons, and Radix/shadcn `*Trigger`/`*Close` `asChild` buttons; add `ast.security-omission` catching SQL template interpolation, client-exposed `NEXT_PUBLIC_*`/`VITE_*` secrets, and wildcard CORS + credentials (`packages/completeness-gate/src/ast-scanners/`).
- **P0.3 Absolute Tool Broker & Isolated Sandbox Caches (`c542cca6`):** Resolve `pnpm exec <tool>` / `pnpm x <tool>` directly to `node.exe <worktree/node_modules/<tool>/bin/...>` and isolate `npm_config_cache`, `COREPACK_HOME`, and `PNPM_HOME` inside `attemptTemp` (`packages/sandbox/src/harness-run/`).
- **P0.4 Failure-Classified Retry Recovery + Structured Post-Mortem (`9fa3e710`):** Carry files forward on every new failure stage or fingerprint; reset cleanly *only* on identical repeated failure ×2 paired with a Structured Post-Mortem (never a silent blank reset) (`apps/daemon/src/execution/retry-recovery.ts`).
- **P1.1 Adaptive Complexity Tier Classifier (`52fe4d3f`):** Added `classifyComplexityTier` (`XS`/`S`/`M`/`L`) in `apps/daemon/src/pipeline/complexity-tier.ts` with slice LOC/file/task caps per app size.
- **P1.4 Hash-Anchored Range Edits & Model-Adaptive Edit Routing (`0fbcac9f`):** Add `line:xxxx` hash anchors (`replaceHashRange`, ±3-line unique drift recovery, `StaleRangeHashError` with fresh hash-annotated view) and model-family routing (`search_replace` for DeepSeek/Qwen, `apply_patch` for GPT-5/6/Codex, `str_replace` + hash fallback for Claude/Gemini/Grok) (`packages/worker-loop/src/edits/hashline.ts`).
- **P2.1 KV-Cache-Preserving Epoch-Batched Observation Masking & DeepSeek V4 `reasoning_content` Guard (`76a115ec`+):** Keep trajectories 100% append-only below 35 steps (preserving DeepSeek's 50× KV-cache discount), flush stale >240-char tool outputs only on `K=25` epoch boundaries (`M=10` recent verbatim), and always emit `reasoning_content: ""` (never omitted/null) on DeepSeek V4 assistant tool-call turns (`packages/worker-loop/src/`).
- **P2.3 Deterministic Interactive Overlap Probe (`b6f83505`):** Added severe interactive bounding-box overlap detection in Layer B Playwright audit (`apps/daemon/src/execution/playwright-browser-port.ts`).
- **P2.4 Startup Crash Reconciliation for Effects Ledger (`7b223fe2`):** Add `listUnfinished()` and `reconcileOnRestart()` on `EffectsRepo` (`packages/db/src/effects/repo.ts`) to transition stale in-flight `sent` effects to `unknown` before resuming checkpointed worktrees.
- **P3.3 MergirafSemi-Style Duplicate-Export Merge Gate (`782c766b`):** Added AST duplicate value/default export collision checks (`scanDuplicateExportsInSource` / `scanDuplicateExportsInRange`) wired into `CombinedRegressionGate.audit` (`packages/integrator/src/merge-queue/`).

### Explicitly Rejected (Misaligned with Local-First Desktop Scope)
- **Kubernetes / Ray GPU cluster orchestration, Redis, Milvus/Qdrant external servers, and Temporal/DBOS:** Unwarranted operational/RAM overhead for a single-user local desktop daemon; SQLite WAL + `effects` ledger + ThreePoolCapacityScheduler already provide sub-millisecond local durability.
- **Naive every-turn observation masking:** Destroys DeepSeek's 50× prefix cache discount (inflating input spend ~4.9–5.3× on 40–80 step trajectories).
- **Hashline as primary edit format for DeepSeek:** Empirical benchmarks show DeepSeek degrades (-8.3 pts) on hashline primary vs `search_replace`; therefore kept as Step-3 recovery fallback and model-adaptive option.
- **WSL2 / Hyper-V as default Windows sandbox:** Adds 1–3+ GB RAM overhead and degrades cross-OS Git/file-watcher performance; Windows native containment (absolute binary broker + Job Objects + MXC ProcessContainer when available) remains primary.

## Remaining V2 Roadmap (Next Waves)
- **P1.1–P1.3:** Adaptive complexity-scaled vertical-slice planner (`XS`/`S`/`M`/`L`), compiled Contract-First SSOT (`contracts.ts` + `schema.sql` + `states.ts` checked by `tsc --noEmit` + in-memory SQLite before coding), and executable Vitest + `fast-check` Tier 1/2 suites replacing declarative JSON oracles.
- **P2.2–P2.3:** Windows 11 MXC ProcessContainer (`Learning -> Enforcement`) capability probe + 3-viewport Playwright DOM/contrast/authz/CSP audit + calibrated VLM craft rubric judge.
- **P3.1–P3.3:** Local Tree-sitter repo map + TS Language Service call graph + OpenSpec delta mode for brownfield; React-Fiber Point-to-Fix; MergirafSemi duplicate-signature merge gate + split Source/Test review UI.
