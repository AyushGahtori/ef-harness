# Real-Model Proof — DONE

- **Verdict:** EF Harness runs discovery, spec expansion, architecture, and planning cleanly with a real model after 8 committed fixes, but cannot yet finish building greenfield apps due to 3 non-editable Wave 1 blockers in `build-coordinator-task.ts` and `completeness-gate`.
- **Runs executed:** Run A v1 (46 calls, $1.450, Wave 1 `R3` deadlock), Run A v2 (25 calls, $0.727, Wave 1 `check10` + `ast.marker`), Run B bakery (40 calls, $0.937, Wave 1 `check10`), Run C skipped (blocked on A).
- **Measured improvements (A v1 -> A v2 / B):**
  - Planning cost $1.186 -> $0.620 ($0.494 excl. pause timeouts); `project-local-critic` tokens −50.9%; `architecture` 1st-try pass (−55.8% cost); `narrativeWriter` 0/8 false-positive `TODO` rejections; `taskAuthor` 0 LLM calls on Phase 0 (−53% calls on Run B); Phase 0 dependency population 306.7s -> 48–55ms; Windows >260-char `git worktree` and `git add -A` unblocked.
- **Blocking non-editable fixes documented in report Section 7:**
  1. `build-coordinator-task.ts:645-657` & `build-coordinator-verify.ts:325`: load greenfield `name_registry` from `stateDb` (currently `registry: { names: [] }`, breaking every greenfield DB table/index/env var).
  2. `packages/completeness-gate/src/ast-scanners/terms.ts:22`: stop case-insensitive `\bTODO\b` false positives on string literals like `"data/todo.db"`.
  3. `build-coordinator-task.ts:581-604`: handle `run.result?.outcome === "blocked"` as held instead of re-auditing and looping.
- **Full report:** `docs/handoff/real-model-report.md` (75 lines).
- **Last commit before DONE:** `1b7b150a` (branch `feat/real-model-proof`, zero background processes left).
