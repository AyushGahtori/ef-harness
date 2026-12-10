# 06 — Verify audit bug fixes in 6 worktrees, then merge into one branch

Read `00-START-HERE.md` first (rules apply), BUT this task works in a DIFFERENT place with DIFFERENT git rules.

## WHERE you work

- ONLY inside `C:\Users\Ayush\Desktop\ef-wt\`. NEVER touch `C:\Users\Ayush\Desktop\ef harness\ef-harness`.
- These are git worktrees of the repo `C:\Users\Ayush\Desktop\ef harness` (its `main` is 6497730).
- The audit was made against commit **2cb1953**. All 6 bugfix branches start from 2cb1953.

## Background

An external audit listed bugs in 12 files: `C:\Users\Ayush\Downloads\bugs-row-01-*.md` … `bugs-row-10-*.md`,
`bugs-row-13-*.md`, `bugs-row-15-*.md`. Another AI (Antigravity) already wrote fixes in 6 worktrees, mostly
UNCOMMITTED. Your job: verify each bug is really fixed, fix what is missing, commit, merge, clean up.

| Worktree folder (in ef-wt) | Branch | Audit rows | State when stopped |
|---|---|---|---|
| bugfix-1-installer-fork | bugfix/installer-fork | 15, 13 | 1 commit (ed42fcf) + 3 uncommitted files |
| bugfix-2-opencode-plugin | bugfix/opencode-plugin | 09 | 0 commits, 25 uncommitted files |
| bugfix-3-pipe-planner | bugfix/daemon-pipe-planner | 05, 10 | 0 commits, 15 uncommitted |
| bugfix-4-runtime-perms-opencode | bugfix/runtime-perms-opencode | 06, 07 | 1 commit (de0a9b4) + 5 uncommitted |
| bugfix-5-sandbox-exit-leak | bugfix/sandbox-exit-leak | 01, 08 | 0 commits, 42 uncommitted |
| bugfix-6-worktree-checkout-pool | bugfix/worktree-checkout-pool | 02, 03, 04 | 0 commits, 16 uncommitted |

Previous checker's partial notes for worktree 5: sandbox wrappers now delegate to real providers (FIXED);
the factory still defaults to refusing doubles (PARTIAL); the empty-slot ACL hook is not called from the daemon
checkout (PARTIAL).

## Git rules for THIS task

- You MAY `git add` + `git commit` on the 6 bugfix branches and on the new branch `bugfix/audit-merged`.
- You MAY create `bugfix/audit-merged` and its worktree.
- NEVER push. NEVER touch `main`. NEVER delete branches. NEVER `reset --hard`, `stash`, or force anything.
- Do not touch other worktrees in ef-wt (`audit-handoff`, `integration`, `task-*`).

## STEPS

1. For each worktree, for each audit row it owns, for each bug in that row's file:
   - **Skip** bugs that only say a file/module is absent/missing (owner said ignore those).
   - Compare the code with 2cb1953 (`git -C <wt> diff 2cb1953 -- <file>`) and mark FIXED / PARTIAL / MISSING.
   - Fix PARTIAL and MISSING. Keep each fix small with a test.
   - Quick checks only (typecheck of the package + the test files you touched; each < 2 min).
2. Commit per audit row on that worktree's branch: message `fix(audit-row-NN): <short summary>` ending with
   `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
3. Create merge worktree: from `C:\Users\Ayush\Desktop\ef harness` run
   `git worktree add C:\Users\Ayush\Desktop\ef-wt\audit-merged -b bugfix/audit-merged 2cb1953`.
4. In `audit-merged`, merge in THIS order (`git merge --no-ff <branch>`):
   1 `bugfix/sandbox-exit-leak`, 2 `bugfix/worktree-checkout-pool`, 3 `bugfix/runtime-perms-opencode`,
   4 `bugfix/daemon-pipe-planner`, 5 `bugfix/opencode-plugin`, 6 `bugfix/installer-fork`.
   Resolve conflicts keeping BOTH fixes' intent. Typecheck after each merge.
5. Heavy final verification on `audit-merged` (background): full typecheck + full test suites of every package
   that changed. Any failure: check if it also fails on 2cb1953 (run that test in a temporary detached worktree
   of 2cb1953 you create and then remove). Pre-existing = list it; new = fix it.
6. Remove the 6 bugfix worktrees ONLY after step 5 passes: `git worktree remove <path>` (no `--force`; if it
   refuses, something is uncommitted — commit or report). Keep the branches.

## Files you may edit

Anything inside the 6 bugfix worktrees and `ef-wt\audit-merged`. Nothing else.

## PASS CRITERIA

1. A table: every non-absent bug from all 12 audit files → FIXED (file:line evidence) or PRE-EXISTING/NOT FIXABLE
   with reason. Zero MISSING.
2. Each bugfix branch has commits; `git status` clean in each before removal.
3. `bugfix/audit-merged` contains all 6 merges in the right order (`git log --oneline --merges`).
4. Full typecheck 0 errors on audit-merged; full tests pass except listed pre-existing failures (with proof).
5. `git worktree list` shows the 6 bugfix worktrees gone and `audit-merged` present; all 7 branches still exist.
6. Nothing pushed.

## Warning to put in your report

Many of these bugs were ALSO fixed separately in the uncommitted work in `ef-harness` (main). Merging
`bugfix/audit-merged` into that work later WILL conflict. Do not try to resolve that — the owner decides later.
