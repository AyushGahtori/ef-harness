# Worktree-per-agent isolation (owner direction, 2026-12-08)

## Decision
EF Harness does the planning (questions, architecture, plans, waves, Reef). OpenCode does the coding with its own
tools (grep, read, edit, bash...). Every coding agent (the Head's octlings) gets its **own git worktree**. A worktree is
how agents are isolated from **each other**. Heavy sandboxes (WSL/Docker/Tier A/B) are **not required**.

## What a worktree does and does not do (be honest in UI and docs)
- DOES: separate branch + folder per agent, no edit conflicts, clean merge/undo per agent, parallel builds.
- DOES NOT: stop a command from touching files outside its folder, reading secrets, or using the network.
  OpenCode itself runs this way (its permission rules are the guard), so we match it:
  1. OpenCode permission rules per agent (edit/bash limited to the agent's worktree path; risky bash patterns = ask/deny).
  2. On Windows, keep the free Tier C "low integrity" wrap when available: blocks writes/deletes outside the worktree,
     no install needed. Best-effort, never a blocker.
  3. WSL/Docker tiers stay as optional hardening (off by default), not a prerequisite.

## Changes
1. Sandbox policy: default `isolation = worktree`. A build is never *held* for lack of A/B/D. sandbox.status reports
   `worktree (+ low-integrity guard | no guard)` with a plain-language note on what is and isn't protected.
2. Leader → sub-agent flow: the Head (coordinator) creates one worktree per task via the existing
   `checkoutAttemptFolder` (git worktree add + seal), starts the OpenCode session with `cwd` = that worktree,
   and the merge queue integrates finished branches (already built). Verify whether OpenCode v2.4.5 has native
   worktree/workspace support; use it if it does, otherwise our checkout code.
3. Per-agent OpenCode permissions: generated config limiting edit/write paths to the worktree, bash `ask` for
   rm -rf outside cwd, curl|sh, git push, credential paths.
4. Remove "needs WSL/Docker" from Wave 5 prerequisites; Tier D work paused (kept as optional).
5. Tests: two agents in parallel worktrees edit the same file → no conflict until merge; build runs on this host
   with no A/B/D; status text; permission config denies edits outside the worktree.
