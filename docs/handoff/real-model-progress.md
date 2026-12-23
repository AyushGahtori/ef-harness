# Real-Model Proof Progress

## Status
- Branch: `feat/real-model-proof` in `C:\Users\Ayush\Desktop\ef-wt\real-model-proof`.
- Step 1 (`tools/real-model/relay.ts`, `run.ts`): complete (`548c35fb`, `5a484d04`).
- Lead merge `4a1a6dcc` (`1a861495`) + full `pnpm build`: complete.
- Step 4 fixes (8 commits, all with failing-first tests): `f7306307`, `36140ed3`, `7ad5b5a8`, `e2dabbb0`, `4df4e6a2`, `89e353a7`, `dc2eb06a`, `dfeacbcd`.
- Step 3 runs:
  - **Run A v1 (`run-a-todo`):** Stopped at Wave 1 (`R3` deadlock), 46 calls, 287,679 in / 39,154 out (\$1.450).
  - **Run A v2 (`run-a-todo-v2`):** Planning clean (0 narrative rejections, 0 Phase 0 `taskAuthor` calls, Stage 0 passed), blocked at Wave 1 by non-editable `check10.unregistered-name` (empty greenfield `name_registry`) + `ast.marker` (`"data/todo.db"`), 25 calls, 131,704 in / 22,109 out (\$0.727).
  - **Run B (`run-b-bakery`):** Vague `"An app for my shop"` -> bakery cake orders. Planning clean (0 narrative rejections, 0 Phase 0 `taskAuthor` calls), blocked at Wave 1 by same non-editable `check10.unregistered-name` on `cake_orders`/`BAKERY_DB_PATH`/`idx_cake_orders_status_pickup`, 40 calls, 194,502 in / 23,564 out (\$0.937).
  - **Run C:** Blocked on Run A completion.
- Final report written to `docs/handoff/real-model-report.md` (<= 150 lines). All background daemons stopped.

## Questions for the lead
- None open. All 4 non-editable blockers (`build-coordinator-task.ts` greenfield `name_registry` & `blocked` outcome handling, `ast.marker` string-literal `"todo"` false positive, and `daemon-server.ts` `build-activity.json` path) are documented with exact before/after diffs in `docs/handoff/real-model-report.md` Section 7.
