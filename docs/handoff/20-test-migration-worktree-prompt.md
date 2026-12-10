# Prompt: finish the test migration in an isolated worktree

## For the owner, before you paste

The test agent was blocked because it worked in the same folder as the product agents and the running app. The fix is to give it **its own git worktree**: a second checkout of the repo, in its own folder, on its own branch. Everything there is separate: its own `dist/` builds, its own `node_modules` links, its own profile and pipe. Nothing it does can change the files the product agents edit, or the build your running app loads. When it finishes, you review its report and merge its branch.

**One step for you first:** the worktree must start from a commit that contains today's fix wave. Most of the product work is still uncommitted, so a worktree made now would miss it. When the fix wave is finished (the orchestrator will tell you), commit it on `main`, or ask the orchestrator to make a snapshot branch. Then fill in `<BASE>` below with that commit or branch, and paste everything under the line.

---

You are finishing the EF Harness test migration (`docs/handoff/11-tests-finish-parallel.md` is the finish line; your last status is in the 07–10 reports). Your previous run stopped because the rules in `docs/handoff/12-tests-resume-safe.md` forbade what the remaining work needs. Those rules existed because you shared one checkout with other agents and the owner's running app. **That is no longer true:** you now work in your own git worktree. Below are the new rules, then a solution for each blocker.

## 1. Set up your worktree (first, once)

Main checkout (do NOT edit anything in it): `C:\Users\Ayush\Desktop\ef harness\ef-harness`.

```powershell
git -C "C:\Users\Ayush\Desktop\ef harness\ef-harness" worktree add "C:\Users\Ayush\Desktop\ef harness\ef-harness-tests" -b tests/migration-finish <BASE>
cd "C:\Users\Ayush\Desktop\ef harness\ef-harness-tests"
pnpm install --offline --frozen-lockfile
```

- `--offline` reuses the shared pnpm store, so it is fast and downloads nothing. If it fails for a missing package, stop and report the package name.
- From now on, run every command with the working directory set to `ef-harness-tests`. Before each write, check that the path starts with `C:\Users\Ayush\Desktop\ef harness\ef-harness-tests\`. If it doesn't, do not write.

## 2. New rules (these replace document 12)

1. **Git:** inside your worktree you may commit on branch `tests/migration-finish`, as often as you like, with small commits and clear messages. Never touch `main`. Never push, merge, rebase onto main, or run git with `-C` pointing at the main checkout, except the one `worktree add` above. Never `git worktree remove` or prune others' worktrees.
2. **Builds are allowed in your worktree.** `pnpm build`, `tsc -b`, the renderer bundle: they write only to your worktree's `dist/`, which the running app never loads. Full typecheck is plain `tsc -b` (no `--noEmit`; that TS6310 problem is gone).
3. **Product source:** you may edit product source ONLY for the items listed in section 3, and each such edit must be listed in your final report with file, reason and diff summary. Anything else in product source: stop and ask. Test files, `packages/test-kit`, `vitest.config.*`, `scripts/run-tests.mjs`, `scripts/test-kit/**`, docs: free.
4. **Never touch the running app or its data.** For every process you start (harnessd, smoke, Electron):
   - set `EF_HARNESS_PROFILE` to a temp folder under `%TEMP%\ef-tests-<random>`;
   - use a unique pipe name: find the env var `apps/daemon/src/bootstrap/paths.ts` reads (`EF_HARNESS_PIPE`) and set it to `\\.\pipe\efharness-test-<random>`;
   - for Electron, pass a separate `--user-data-dir` in `%TEMP%`.
   Never use `%LOCALAPPDATA%\EFHarness-dev` or a pipe named `efharness-dev-*`. Kill only processes you started, by their pid. Never use kill-all-node/electron.
5. **No downloads, no new dependencies, no admin.** Never use real API keys; use fake providers.
6. **Efficiency:** run single files while fixing; run the full suite only for the final proofs.

## 3. Each blocker and its solution

**B1. Prompt hash** (`system-architect.schema-guide`). The fix wave changed this prompt on purpose (it added product, screens, quality targets, operations and open questions to the architect). So:
- bump its version in `packages/planner/src/prompts/index.ts` (1.0.0 → 1.1.0);
- regenerate `packages/planner/tests/prompts/prompt-hashes.json` with the repo's own regeneration script or command (find it; do not hand-edit hashes).

Product-source edit allowed (version string only). In the report, say: "when merging, if main changed any prompt text, regenerate the hashes again".

**B2. `scripts/bin/ef.test.mjs`** (2 failing, 1 leaked timer). It is no longer protected. `scripts/bin/ef.mjs` was heavily changed in the fix wave (spawn lock, compile cache, stale-build guard, daemon bundle), so fix against the version in your worktree:
- the test that calls the real `child_process.spawn`: inject the spawn function through the seam `ef.mjs` already uses for its newer tests (see `scripts/bin/ef-stale-build.test.mjs`, `ef-daemon-bundle.test.mjs`). If no seam exists for that path, add a minimal injectable parameter to `ef.mjs` (allowed; report it);
- the `["run","dev"]` args expectation: check what `ef.mjs` now records, and fix whichever side is wrong (test or recorder), saying which in the report;
- the leaked timer: find it with `--reporter=hanging-process` or by reading the code; clear or `unref()` it.

**B3. Vault `win32=8` while VaultSvc is Running.** This is a pre-existing failure: the fix-wave agent built the pre-change vault and got the same error. Investigate before deciding:
1. Log the byte size of the credential blob the failing tests write. Windows Credential Manager caps a generic credential blob at 2560 bytes (`CRED_MAX_CREDENTIAL_BLOB_SIZE`, 5 × 512). An oversize write is a known cause of a misleading error. If the blob is over the cap, the real fix is in `packages/governor/src/vault/*`: store the DPAPI-encrypted payload in a file and keep only a small key or pointer in Credential Manager, or chunk it. That is a product edit: allowed, but write it up in the report, and keep the public vault API identical.
2. If the size is fine, check whether the test process runs in a non-interactive or service logon session (CredWrite fails there), and report what you find.
3. Keep using the real vault, as the finish line requires. Do not mock it.

**B4. `execution.release.test.ts`: "No connections context is configured."** First try a test-side fix: give the test a fake connections context through the same `test-kit` helper other release tests use (grep `connections` in `packages/test-kit`). Only if no seam exists, add the smallest one in `model-gateway.ts` and report it.

**B5. Full `pnpm test` fast tier at 175 s** (transform about 64%) **and the daemon fast wall at 33 s** (import 54%, transform 34%). You may now change `vitest.config.*` and `scripts/run-tests.mjs`. Measure each change with `--reporter=verbose` timings. Options, in order of expected gain:
1. Resolve `@ef-harness/*` imports to each package's built `dist` (one `pnpm build` in your worktree first) instead of transforming every package's TS again in every test file.
2. Turn on the Vitest deps optimizer for SSR (`deps.optimizer.ssr`).
3. `pool: "threads"` with `isolate: false` for the pure fast projects only. Keep isolation for anything with globals or singletons: check for cross-test leaks by running twice with a shuffled order.
4. Split the fast tier into projects that run in parallel workers.
5. Persist the Vitest cache.

The targets are in document 11. If a target is unreachable, give the measured breakdown.

**B6. Smoke 7/7 ≤ 45 s.** Run it in your worktree with the isolated profile, pipe and user-data-dir from rule 4, using your worktree's own built daemon and plugin. Steps 3 and 6 were recorded as product gaps (the starter is not in the embed, and the permission card comes from harnessd `permissionCards`). The fix wave changed the plugin and the Canvas, so re-check them. If a gap remains, record it as a product gap with evidence; do not change the app to make the test pass. If the fork app (`ef-harness-app`) refuses to start a second instance next to the owner's running app, stop and ask the owner to close it. Do not kill it.

**B7. Lint (64 violations).** The previously protected tests are now yours to fix in the worktree. Fix the violations; do not disable rules.

**B8. The state version and other expectations from the fix wave.** The fix wave added state migration v9 (discovery turn `thread_id`) and many new tests. Run the new tests too; they are part of the suite now. If a fix-wave test is slow or in the wrong tier, move it to the right tier (rename `*.system.test.ts`, etc.) and list the moves. Do not delete it.

## 4. The finish line (unchanged from document 11)

- Smoke 7/7 in ≤ 45 s (or proven product gaps).
- Reef ≤ 15 s.
- Preview crash detection < 10 s.
- Vault files green.
- Daemon, renderer and plugin fast walls ≤ 15 s, or a measured explanation.
- `pnpm test` three times in a row, each ≤ 3 min, 0 failures, identical counts.
- `pnpm gate:release` green.
- `tsc -b` clean.
- verify-patches ok.
- Ledger, coverage and lint clean.
- Reports 07–10 updated with real numbers.

## 5. Final report: `docs/handoff/21-tests-migration-final-REPORT.md` (in your branch)

1. The finish-line table: each item PASS or FAIL, with the exact command and the measured number.
2. Every product-source edit: file, reason, a short diff summary, and the risk.
3. Every moved, renamed or changed test: why.
4. The vitest and run-tests config changes, with before/after timings.
5. Merge notes for the owner:
   - the branch name and the commit list;
   - the files most likely to conflict with `main` (anything also changed by the fix wave);
   - the regeneration steps to run after the merge (prompt hashes; anything else).
6. Anything not done, and why.

Only report the migration as finished if every finish-line item is PASS or has a measured, owner-acceptable explanation. Then stop. Do not merge. The owner merges `tests/migration-finish` into `main` after reading your report.
