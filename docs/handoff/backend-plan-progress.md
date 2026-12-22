# EF backend plan: progress on `feat/backend-plan`

Worktree: `C:\Users\Ayush\Desktop\ef-wt\backend-plan`. Base: `1a97ea83`. Untouched copy for comparison: `..\backend-base`.
Plan: `C:\Users\Ayush\Desktop\ef harness\EF_BACKEND_PLAN.md`. Never push. Never touch the owner's folders or projects.

## Done
| Items | Commit | Notes |
|---|---|---|
| N1-N4 | 7c16706c | The reply fixture is synthetic, not the real draft of that night |
| N5-N7 | 6399272d | No end-to-end test yet for rewritePlanFiles, keep_answer, the feature-loss guard |
| N8-N10 | 6bd7819e, 89d6b6bc | "A model answers" is checked without a paid call. Internet question is still a text refusal, not two buttons |
| N11 | see `git log` | The "lint rule" is a test (`tests/safety/direct-deletes.test.ts`), not eslint |
| L1, L2, L7, P7, S1 | 3ebe1d34 | L7 had a real remaining bug in `brain-model.ts`. L3-L6 had tests already (L4 not checked closely) |
| S4 (message), S5, S6, S8 | see `git log` | S5 step 3 (eslint rule for unhandled work) not done. S4 step 1 (rename old folders) is the owner's |

## Next
1. (checked) `continuous-scheduling.release` fails only when free memory is low (one agent admitted); it passes with
   about 4 GB free. Not caused by this branch's scheduler behaviour.
2. (done) S2, S3, S9, S7 step 4 only.
   Open: S2 step 2 on Windows (`Start-Process` loses stderr), S2 steps 4-5 (database work off the main thread, step
   on screen). S7 steps 1-3 (non-blocking git in the build files EF Center is editing, combined status calls).
3. Planning: P4, P6, P7, P8 done. P3 only stops account errors (no model switching). P5 was mostly in the code; the
   Leave-it-out / Change-model buttons are missing. P1 keeps old work and restores it, but still one fingerprint for
   all answers (no per-stage split, no cost notice). P2: cells are grouped already; no cap added (it would drop
   requirements). P9 (conflicting answers) not done.
4. B5 done (a change reaches the task brief or becomes a follow-up task; the follow-up path has no end-to-end test).
   B9 retry reason was already given to the next try (the choice card is a screen part). D2: backup before each build,
   five kept, half files removed. Open: backups before redesign / plan change / database update, plan files in the
   backup, "Restore an earlier version".
   M3, M4 (change requests on a finished project become a task), M6 (documents reach the design; no "use them?"
   question or disagreement check), M7 (warning only). Fixed on the way: every chat-added task was refused with
   `missing_required_checks`; such tasks are now checked only for their files existing. B6 still has no planning step.
   B6-B8, D2, D3, M1a, M3, M7, T65, E18, bug gate.
4. M1b, M2, M4-M6, M8, the 50 situations, section 20 (coordinate the renderer with the EF Center session).

## Still open inside done items
- N8: check EF Center shows `build.failed` (screen check).
- N10: two buttons for the internet question (screen part, section 20).

## Bug gate (2026-12-22)
All fast and system tests after the changes: 44 failed, 6957 passed (before any change: 75 failed, 6867 passed).
The files with a new failing name were rerun here and on the untouched copy; only 2 failures were this branch's
(a prompt version, and a closed build reopening as paused), both fixed. The other failures happen without it too.
Release tier not rerun since the planning and chat changes.

## T65, old failing tests (2026-12-22, done except three)
From 75 failing tests to 3 known ones. Still failing, each for a reason outside the code under test:
- `document-contract.system` — QUESTION FOR THE OWNER, and likely a real product bug: the app's PDF/Word converter
  runs `node <EF's own worker>` through the sandbox, which refuses a script outside the work folder. So attaching a
  PDF is probably refused in the app. Proposed fix, same pattern as the existing read-only tsc allowance (commit
  2ed3826c): allow exactly that one worker file by real path and sha256, with tests that every other outside script
  is still refused. It changes the sandbox policy, so it waits for a yes.
- `vault.system` — Windows Credential Manager answers win32=8 from this session (service is running).
- `fused-app.smoke.system` — refuses to start because an EF Harness window is already open on this laptop.
Also: several tests were writing to real folders (%LOCALAPPDATA% database, C:\L); both now use temp folders.

## Done since the owner's "fix every failing test and finish everything" (2026-12-22)
- D2: records copied before a replan and a chat change too. M1a: an unsorted message in an empty folder is asked about.
- S5: lint rule `no-floating-promises` on source, its one finding fixed. M7: long messages kept whole for the design step.
- B8: the built-in-worker notice is in plain words. Bug gate: kill-at-10-random-moments test passes.

## Where things stand
Phase 2 is mostly open: M2 Quick fix and Feature routes, M5, M8, M1b front desk, P9, the screen parts, and almost all
of the 50 situations (they also need screens, real-model runs and the owner's check). The plan's bug gate is not met.

## Test facts
- Run: `EF_TEST_BUDGET=warn node node_modules/vitest/vitest.mjs run <paths> --maxWorkers=2`
- Untouched copy, fast + system: 75 tests failed in 42 files before any change.
- Fail on the untouched copy too: `m2-concurrent-builds` daily spend cap, `owner-answers.system`.
- Release tier: `m4-worker-loop-adapters-pacing` fails without my changes too.
- harnessd park / pipe-client tests need the daemon bundle, which this worktree does not build.
- Fail on the untouched copy too: 7 tests in `durable.release` and 1 in `durable.mid-reply.release`;
  9 in `git-engine/tests/worktrees/slot-pool.release` fail when only the release tier is run.
- Never call a real delete on home, Desktop or Documents in a test; use `assertOwnedFolder`, which only checks.

## Merge with EF Center (`feat/ef-center`)
It also has a "paused" status, a `build.failed` event, `lastCrash` and daemon-server changes (uncommitted on
2026-12-22). Merge to one `build.failed` shape. Its featureSlug fix in `build-coordinator-support.ts` is not here.
Agreed with that session: keep this branch's `build.failed` / "paused" code. Its screens read `build.failed`
`payload.reason`, and `build.completed` with status "paused" plus `heldTaskIds`. Keep its `lastBuild:` line in
`daemon-server.ts` (must read "failed" after a crash). Its featureSlug fix stays in its branch.

## Section 20 (screen parts): waiting on the EF Center branch
That branch's screens are uncommitted (asked 2026-12-22), so no `apps/renderer` change is made here. It has parts of
U1, U2, U3, U11, U14, U16; nothing of U4-U10, U12, U13, U15. After the merge, its `event-coverage` test will need
`recovery.unexpected_end` (and any other new event) handled by a screen or listed as not for the screens.

## Owner instruction (2026-12-22, after the second restart)
"fix every failing test and finish every thing in the list that I gave you, just leave the task in which you wanna ask
some questions". So: fix all failing tests first, then every remaining item that needs no owner decision. Skip (and
list in the report) whatever needs a question to the owner.

## Attachments (owner said yes, 2026-12-22: "attachments are important, any kind which that specific model/sub. supports")
Approved: the sandbox may run EF's one converter worker (real path + sha256, tests that other outside scripts stay
refused). Found: the plugin drops every file part (`brain-model.ts` latestInput) and declares `input: ["text"]`
(`agent.ts`); the backend stores attachments but passes only name/size to models; `ConversationMessage` is text only.
To do: (1) converter allowance, (2) plugin sends files, (3) document text reaches chat and design, (4) images/PDF sent
natively by the provider adapters that support them, with a plain message when a model cannot read one.

### Attachment state (2026-12-22, afternoon)
Done and committed: converter allowance (bf60a4a8); file text reaches chat, discovery (project snapshot
`attachedFiles`) and design (research fact) (3cb46ab5); plugin sends files and the backend accepts them (0f64ba94).
Pictures are now shown to models (all four protocols and the subscription path), for the turn they are attached in.
Not done: a scanned PDF with no text layer gives no text; the protocol request forms for pictures have no test of
their own; nothing is proven with a real subscription or seen on screen.
Last full run: 7000 pass, 13 fail = 3 known (vault, fused-app, and document-contract, now fixed) + load timeouts
(owner-answers, workspace-inspect, merge-queue also time out on the untouched copy).

### Merge (2026-12-22)
EF Center (snapshot/ef-center) and brand (snapshot/ef-brand) are merged into feat/backend-plan; nothing pushed, their
folders untouched. Fixed: crash handler conflict, doubled "held work is paused" rule, missing activity sentence for
recovery.unexpected_end, launcher test reading the real app build. Full run before those last fixes: 7202 pass,
10 fail; after fixes only vault (win32=8) and fused-app (owner's window open) remain, plus slow-laptop timeouts.
The brand fork changes (ef-harness-app, branch ef-brand) are not part of this repo and are not rebuilt.
The screen parts of the plan (section 20) are no longer blocked: EF Center is now in this branch.
