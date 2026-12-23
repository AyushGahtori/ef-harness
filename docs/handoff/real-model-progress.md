# Real-Model Proof Progress

## Status
- Branch: `feat/real-model-proof` in `C:\Users\Ayush\Desktop\ef-wt\real-model-proof`
- Merged `4a1a6dcc` cleanly (zero conflicts) and passed full `pnpm build`.
- Step 1 (`tools/real-model/relay.ts`, `tools/real-model/run.ts`): complete (`548c35fb`, `5a484d04`).
- Step 3 Run A (v1 — pre-fix baseline): **DID NOT FINISH** — 46 calls, 287,679 in / 39,154 out tokens (\$1.45), deadlocked on `task-sqlite-store`.
- Step 4 fixes committed with failing-first tests:
  1. `f7306307` — `packages/planner`: enable `git -c core.longpaths=true` for Windows worktree checkouts.
  2. `36140ed3` — `packages/worker-loop`: unblock `R3` when no DB code module exists; stop on `flag_blocked`/prose loops; dedupe history.
  3. `7ad5b5a8` — `packages/planner`: fix narrative `TODO/TBD` regex false positives; fast-fail stub `pnpm-lock.yaml` (306.7s -> 51ms).
  4. `e2dabbb0` — `packages/discovery`: deduplicate `project-local-critic` prompt (2,068 -> 1,015 tokens, −50.9%).
  5. `4df4e6a2` — `apps/daemon`: fix `spec-expansion-cells` bugs, scale `domain-spec@1` counts, align `system-architect@1` 24 keys.
  6. `89e353a7` — `packages/planner`: author Phase 0 recipe tasks deterministically without LLM calls (`taskAuthor`).
  7. `dc2eb06a` — `apps/daemon`: omit fake sign-in/webhooks/PII on single-user local apps.
  8. (testing now) `packages/planner`: persist `git config core.longpaths true` in repo config on Windows so `native-worker-driver`'s `git add -A` succeeds on >260-char worktree paths.
- Run A (v2 — `tools/real-model/runs/run-a-todo-v2`):
  - Discovery (4 calls, 2 user Qs) + Spec Expansion (2 calls, 0 fake sign-in/webhooks) + Research (1 call) + Architecture (1 call, 0 retries) + Feature Planning & Oracles (4 calls) + Narrative Docs (4 calls, 0 TODO rejections!) -> `plan_preview` READY!
  - Phase 0 passed in ~75s (`dependency_population` 51ms vs 306.7s in v1!).
  - Wave 1 `task-sqlite-store` started (`#030`), hit `git add -A` >260-char Windows path error -> fixing in `git-workspace.ts` now, then resuming build!
- Next: Finish Run A v2 build + browser test -> Run C -> Run B -> `real-model-report.md` -> `real-model-DONE.md`.

## Questions for the lead
- None open. Non-editable file notes for report Section 7: `daemon-server.ts:2115` (`build-activity.json` ignores `EF_HARNESS_PROFILE`), `native-worker-driver.ts:671` (`runGit` omits `-c core.longpaths=true` on Windows).
