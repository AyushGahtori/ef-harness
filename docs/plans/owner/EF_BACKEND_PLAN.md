# EF backend plan: stop the failures, handle 50 situations

> ## ⚠️ Do not press Start Build on todo2 yet
>
> The build on 2026-12-22 at 00:00 deleted what was in `C:\Users\me\Desktop\todo2`, including its git history.
>
> - **What is safe:** an automatic backup from three minutes earlier (23:57) still has the full plan, all 39 tasks and your answers.
> - **What is at risk:** another build could wipe the only copy of the exported plan files. They are in EF's own data folder, in `phase0-integration`.
> - **If you had your own files in `todo2`:** say so before anything else is written to this disk. Recovery gets harder with every new file.
> - **When it is safe again:** after the repair in section 4 **and** Build 2 in section 5.

> ## The rule for this plan
>
> **1. Every single bug is fixed first. 2. Then every single one of the 50 situations is handled to the fullest.**
>
> - The goal is **50 yes, 0 partly, 0 no**. "Partly" is not finished.
> - Work on the situations starts only after the bug gate in section 14 has passed.
> - No bug is skipped because it is rare, old, small or hard to find.
> - If a cause is not known yet, it must be found. Until then, EF must recover from it by itself and log enough to find it.
> - A new bug found on the way gets a number, goes on the list in section 19, and is fixed before the gate too.
> - No situation may be dropped, merged or reworded to make it pass. Only the owner can take one off the list.
> - **The screen counts too.** A bug or a situation is done only when EF Center shows it correctly while it happens. The screen is looked at along the way, in every step (section 20).
> - Nothing is ticked without proof: the name of the test and the commit.

Written 2026-12-22. This is a plan only. No app code was changed and nothing was committed.

The screen side (EF Center) has its own plan in `EF_CENTER_PLAN.md`. This file covers the backend: starting, staying alive, reading a project, architecture, planning, building, and continuing. Section 20 joins the two plans and gives the order for both.

> **Name, logo and colours** are in `EF_BRAND_PLAN.md`. It mostly touches the desktop app, so it can run next to this plan. New screens use its colours and words from the start.

**All code paths below start from** `C:\Users\me\Desktop\ef harness\ef-harness\`.

How sure each finding is:

| Label | Meaning |
|---|---|
| **Reproduced** | I made it happen again in a small script outside the project |
| **In the logs** | It is recorded in your real EF logs |
| **In the code** | The code clearly does this, but I have not run it |
| **Suspected** | It fits what I saw, and still needs a test |

---

## Contents

1. Short version
2. What happened to todo2, minute by minute
3. **Build 1: fix the architecture crash, then you test**
4. Repair todo2
5. **Build 2: make "Start build" honest and safe**
6. Backend start, stop and connection problems
7. Planning problems
8. Coding problems
9. Data safety problems
10. Message problems: EF treats every request as a new app
11. The 50 situations: handled today, why not, how to handle it
12. Fixed already, could come back
13. How to stop "fix one thing, break another"
14. Order of work
15. Tests, build and rollback
16. Decisions for you
17. What I did not check
18. Error list from the logs
19. Checklists: every bug and every situation
20. **EF Center for the 50 situations**

---

## 1. Short version

Most of last night was **one chain, not many separate bugs**. Each step caused the next one:

1. You pressed build. The first setup step cleaned up after itself and **deleted your `todo2` folder**.
2. After the restart, EF saw that `ARCHITECTURE.md` was gone from the folder, so it dropped the architecture score from 100% to 75%.
3. Because of that score, EF started designing the architecture again, although the finished one was safe in its database.
4. The model made two tiny mistakes. EF's repair step then **threw away the whole draft** because the model's correction came back in a slightly different shape. That is the `skeleton.ok is not allowed` message.
5. On a later try the model invented requirement names. EF treated that as *your* missing answer, **erased an answer you had already given**, and asked you a question made from an internal error.
6. Erasing the answer changed the project's fingerprint, so EF **threw away all saved planning work** too.

The folder deletion in step 1 is already fixed, but not committed or covered by a test. Steps 2 to 6 are not fixed.

There are five deeper causes behind most of the other problems:

| Cause | What it leads to |
|---|---|
| A model's small mistake is treated as a total failure | Planning stops, or your answers get reopened |
| Saved status is trusted without checking the real folder | EF skips setup, or redoes finished work |
| Failures are only written to a log | "Build started" and then nothing |
| Every request gets the full new-app process | No way to ask for a small fix |
| There are several copies of EF and hundreds of uncommitted changes | A fix in one copy is missing from another |

**The plan in one line:** Build 1 fixes the architecture crash and repairs todo2 so you can test. Build 2 makes coding start safely. Then every other bug is fixed. Only after that come the 50 situations, each one handled fully.

---

## 2. What happened to todo2, minute by minute

From your screenshots and the logs of 2026-12-21 and 12-22.

| Time | What you saw | What really happened | Fix |
|---|---|---|---|
| 23:57 | You typed "hi" and got "Where should this project go?" | EF could not tell that "hi" was small talk. The planner shows as failed after 67 ms, so the small model call that sorts messages most likely failed. EF then treats any message as a build request. | M1 |
| 23:57 | "Architecture 100%, Plan 100% (39 tasks), Code 0%" | Correct. The daily backup was made at this moment. | |
| 23:59 | `/build` refused twice with the same text | The internet question is only asked after you press build, and the answer is a command you have to type. | B7 |
| 00:00 | "Build started. I'll post progress here." Board: 39 queued, 0 workers, badge says Building | The build crashed at 00:00:49 with `EBUSY … rmdir 'C:\Users\me\Desktop\todo2'`. The error went only to the log. The project stayed marked "building". | N8, D1 |
| 00:00 | Nothing | Almost everything in the `todo2` folder was deleted, including its git history. | D1, section 4 |
| 00:02 | "Detected partial architecture (75% complete) … completing only the missing slices" | Nothing was missing in the database. Only the exported file was gone. EF started a **full** redesign, not a completion. | N7 |
| 00:02 to 00:04 | "Planning stopped at architecture (20 issues; first: skeleton.ok is not allowed)" | Four tries, about 30 seconds each, all with the same model and the same repair bug. | N1, N2, P3 |
| 00:04 | "Retry continues from there; finished work is kept" | Not true. The saved architecture and planning steps had been cleared at the start of the redesign. | P1 |
| 00:04 | Office shows the architect "completed" and "Proud", Spec/Plan says "Traceability Verified", Preview offers "Start Build" | The screen mixes the old plan with the failed run. | EF Center plan |
| 00:30 to 00:45 | EF would not reconnect, messages failed with "harnessd client is closed" | Old copies of the plugin kept retrying a connection they had already closed. | S1 |
| 00:52 to 00:55 | EF started five times | One start hung without a word. The reason for the other restarts is not recorded. | S2, S3 |
| 00:56 | Architecture ran again, then "F-Tasks cites requirement REQ-1, REQ-2, which was not supplied" | The model invented requirement names. EF reopened the question "who uses the app?" and erased your answer. | N3, N5, N6 |
| 00:57 | "Retrying in progress as stated…" | Nothing was retrying. The chat model is not told the real state, so it guessed. | M3 |

**Your answer that was erased:** "Single shared user role with no login wall". It is still in the backup and can be restored.

---

## 3. Build 1: fix the architecture crash, then you test

This is the top priority. It contains only what is needed to get past the error you just hit. Seven fixes, one build, then you test while the rest continues.

### N1. A small correction must never replace the whole design

**Priority:** critical. **Status:** reproduced.

**Problem.** After a draft, EF asks the model for a small correction (a "patch"). If the reply is not in exactly the expected shape, EF assumes it is a complete new architecture and drops the good draft.

I ran EF's own code on the draft saved from last night:

| The model's correction | Draft size after | Result |
|---|---|---|
| Correct list of changes | 4,238 → 4,225 characters | One of two issues fixed |
| Same change wrapped as `{ok, value: [...]}` | 4,238 → **75** | **20 issues; first: `skeleton.ok is not allowed`** |
| Same change, not inside a list | 4,238 → **53** | 20 issues |
| Only the corrected section | 4,238 → **730** | 19 issues |

The second row is exactly the message on your screen. It also explains the 00:56 run, where a very short reply led to "feature_map, stack and diagrams are missing".

**Cause.** `applyRepairResponse` in `packages/planner/src/system-arch/synthesizer.ts` (around line 670) passes anything that is not patch-shaped through as a full draft. The loop at line 96-97 then stores it as the new base.

**Fix.**
1. Unwrap common wrappers first: `{ok, value}`, `{result}`, `{data}`, `{patch}`, `{operations}`, and text inside code fences.
2. Turn a single change into a list with one change.
3. If the reply holds only some sections (for example only `entities`), put those sections into the existing draft and keep the rest.
4. Accept a reply as a full replacement only if it has every required section and at least as many features as the draft it replaces.
5. Otherwise refuse it, keep the good draft, and ask again with the reason.
6. Never store a rejected reply as the base draft.

**Files:** `packages/planner/src/system-arch/synthesizer.ts`, `packages/shared-contracts/src` (`parsePatchResponse`), and the same pattern in `packages/planner/src/system-arch/narrative-writer.ts:269`.

**Done when:**
- All four replies in the table leave the draft complete.
- A test uses last night's saved draft as its input.
- No reply can make a draft lose a section or a feature.

### N2. Fix trivial shape mistakes in code, not with the model

**Priority:** critical. **Status:** in the logs.

**Problem.** Last night's draft had two small mistakes: an empty default value, and an empty list of allowed values. Both mean "not set". EF used its repair tries on these.

**Fix.** Add one clean-up step that runs before checking:
- Empty default → remove it.
- Empty list of allowed values → remove it.
- Missing `relations`, `events` or `rewrites` → empty list.
- Extra unknown keys → remove and log.
- Spaces around IDs → trim.
- A route without a leading `/` → add it.

Do **not** invent missing real content. If the features, the stack or the diagrams are missing, the model still has to supply them.

**Files:** `packages/planner/src/system-arch/architect-schema.ts` (new `normalizeArchitectDraft`, called at the top of `parseArchitectOutput`, line 51).

**Done when:** last night's draft passes the shape check with no model call, and each clean-up is logged with a count.

### N3. Give requirements short names the model can copy

**Priority:** critical. **Status:** in the logs.

**Problem.** The model receives 192 requirements with IDs such as `spec:WI-PROJECT:actors.roles` (58 characters on average, up to 106). It invents its own instead: `REQ-1`, `req:list-tasks`. EF's own example in the prompt says `"requirements": ["REQ-ID"]`, which invites this. The error then says "Use an exact ID from the requirements list" and does not show the list.

**Fix.**
1. Send short names `R1` to `R192`. Keep the table that maps them back in code.
2. Change the example in the prompt to `["R1", "R7"]`.
3. Map the names back before any check or save.
4. If a name is unknown, remove it and note it. Do not guess which requirement was meant.
5. If requirements are left without a feature, make one small call: "Here are 12 requirements and 8 features. Put each in one feature." Only the given names are allowed as answers.
6. If some are still left, attach them to the closest feature by shared words, mark them "placed by EF", and show them as a warning in the plan.

**Files:** `packages/planner/src/system-arch/synthesizer.ts` (prompt text, `unknownRequirementRefs` at line 357), new `requirement-aliases.ts` beside it, `apps/daemon/src/pipeline/architecture-stage.ts` (`buildSynthesisInput`), `packages/planner/src/system-arch/consistency-gate.ts:245`.

**Done when:** a draft that cites `REQ-1` finishes with every requirement placed, none lost, and a visible list of the ones EF placed itself.

### N4. Repair until it stops improving, not exactly twice

**Priority:** high. **Status:** in the code.

**Problem.** EF allows two repair passes (`MAX_REPAIR_PASSES = 2`, `types.ts:6`). It checks shape first and content only afterwards, so shape errors use up the passes and the content errors appear when none are left.

**Fix.**
1. Run every check that can run, and send all issues together.
2. Shape clean-up (N2) does not count as a pass.
3. Allow up to 4 passes, and only continue while the number of issues goes down.
4. Stop early if the same issues come back twice, and move on to P3 (another model).
5. Put the allowed names in every issue that is about a wrong name.

**Files:** `synthesizer.ts:75-125`, `types.ts:6`.

**Done when:** a draft with one shape and one content error is fixed in a single pass.

### N5. A model mistake must never become a question to you

**Priority:** critical. **Status:** in the logs, all three recorded reopenings.

**Problem.** In `architecture-stage.ts:295-302` only two kinds of error count as EF's own failure. Everything else "reopens discovery" and asks you. Then `resolveArchReopenTarget` picks the first ID that matches any decision. Because the list is sorted, it chose `actors.roles` every time, whatever the real error was.

**Fix.**
1. Ask the user only in three cases: two of your answers contradict each other, the model says which decision is missing, or a change would rewrite existing code without permission.
2. Everything else is an EF failure: repair, retry, then show an honest failure card.
3. Choose the question from the violation's own named decision. Never from the list of unplaced requirements.
4. Write the question in plain words. Never show internal error text as a question.

**Files:** `apps/daemon/src/pipeline/architecture-stage.ts:285-360`, `apps/daemon/src/pipeline/pipeline-orchestrator-reopen.ts`.

**Done when:** a test runs every known error code and only those three cases produce a question.

### N6. Never erase an answer you gave

**Priority:** critical. **Status:** in the logs and in the database.

**Problem.** `reopenDiscovery` sets your answer to empty and deletes where it came from.

**Fix.**
1. Keep the old answer. Mark it "being checked" in a separate field.
2. Change it only when you answer the new question.
3. The first option on such a card is always "Keep my answer: …".
4. On opening a project, restore answers that an earlier version erased. The old text, the chosen option and the quotes are still stored, so EF can detect and repair them.

**Files:** `apps/daemon/src/pipeline/pipeline-orchestrator-reopen.ts`, `apps/daemon/src/project/project-runtime.ts` (repair on open).

**Done when:** closing the card without answering leaves the answer and the saved work exactly as before.

### N7. "Continue" must not redesign a finished architecture

**Priority:** critical. **Status:** in the logs.

**Problem.** Two parts:
- `continuation-analyzer.ts:330` gives 25 of the 100 architecture points for `ARCHITECTURE.md` being in the folder. If you delete or move that file, a finished architecture counts as 75%.
- Anything under 100% runs a full new design (`resume-controller.ts:305-316`, with `resetFromStage: true`), although the text says "completing only the missing slices". One of last night's new drafts had **1 feature**. Your saved architecture has **8**. If it had passed the checks, it could have replaced the good one.

**Fix.**
1. Score the architecture from the database only. A missing file is a missing *export*.
2. If only files are missing, write them again from the database. No model call, no cost.
3. If something real is missing, send the existing architecture along and ask only for the missing part.
4. Save a new design beside the old one. Replace the old one only when the new one passes and does not lose features. If it would lose any, show both and ask.
5. Report errors. The run ends with `.catch(() => undefined)`, so a failure disappears.
6. Make the text match what EF does.

**Files:** `apps/daemon/src/resume/continuation-analyzer.ts:318-335, 413-425`, `apps/daemon/src/resume/resume-controller.ts:270-345`, `packages/planner/src/views-export/exporter.ts`.

**Done when:** deleting `.ef-harness/plans` and pressing Continue restores the files and goes to "ready to build" with zero model calls.

### Your test after Build 1

Use a **new, empty folder** first, then todo2 after its repair (section 4).

1. Ask for a small to-do app. Architecture finishes, or fails with a plain message and a Retry button.
2. No question contains words like "skeleton", "REQ-" or "F-Tasks".
3. Close EF during architecture and open it again. It continues, and your answers are still there.
4. Press Retry twice. Your answers do not change.
5. On a project with a finished plan, rename `.ef-harness/plans` and choose "Continue this project". It says the plan is ready and does not start designing.

**Do not press Start Build on todo2 until Build 2.** See N8 and N9 for the reason.

---

## 4. Repair todo2

**What was lost:** the folder's git history and exported plan files. The code score before the deletion was 0% and none of the 46 planned files existed, so it is unlikely that code you wrote was in there. I cannot prove that, because the folder is gone.

**What is safe:** the backup from 23:57 on 12-21, three minutes before the build. I compared copies of both databases:

| | Backup, 23:57 | Now |
|---|---|---|
| Phase | Plan ready | Discovering |
| "Who uses the app?" | Your answer, settled | Conflict, empty |
| Tasks / features / contracts | 39 / 8 / 19 | 39 / 8 / 19 |
| First setup marked as done | No | **Yes, but the files are gone** |

**Steps** (needs your OK, because it changes your data):

1. Close EF.
2. Copy the whole project data folder `…\EFHarness\projects\proj-eef5a007ec240b73` to a safe place.
3. Copy its `phase0-integration` folder out separately. It holds the only copy of the exported plan and the generated starter files, and EF deletes that folder at the next setup.
4. Put the backup in place of the current `state.db`, and remove the old `state.db-wal` and `state.db-shm` files that belong to the replaced database.
5. Copy the exported plan back into `todo2\.ef-harness\plans`.
6. Start git in `todo2` with a first commit.
7. Open todo2. It must say "Architecture 100%, Plan 100%, Code 0%".

**If you had your own files in `todo2`,** tell me before anything else is written to that disk. Windows File History or a recovery tool may still find them, and the chance drops with every new file.

---

## 5. Build 2: make "Start build" honest and safe

Built while you test Build 1.

### N8. A build that fails must say so

**Priority:** critical. **Status:** in the logs.

**Problem.**
- `build.start` answers "started" at once and runs in the background. If it fails, `daemon-server.ts:1711-1720` only writes a log line.
- If the first setup does not pass, `build-coordinator-loop.ts:100-122` returns early and sends nothing.
- The screen already listens for a `build.failed` event (`daemon-store.ts:1088`), but nothing in the backend sends it.
- After a failed or stopped build, the project stays in "building" forever. The chat then treats every message as an instruction to a running build.

**Fix.**
1. Send `build.failed` with a plain reason, the step, and whether Retry helps.
2. Put the project in a clear state: failed, stopped, paused or complete. Never "building" with no build.
3. Say it in chat: "The build stopped before any code was written. Reason: … Nothing in your folder changed."
4. Answer "started" only after the pre-checks (N10) pass.
5. On opening a project marked "building" with no build running, correct the state.

**Files:** `apps/daemon/src/bootstrap/daemon-server.ts:1658-1725`, `apps/daemon/src/execution/build-coordinator-loop.ts:60-125, 470-556`, `apps/daemon/src/project/project-runtime.ts`, `apps/opencode-plugin/src/server/live-progress.ts`.

**Done when:** a build forced to fail at each step shows a message in chat and in EF Center within 2 seconds.

### N9. "Pause" in chat must not lock the project forever

**Priority:** critical. **Status:** in the code. Needs a test to confirm.

**Problem.** If you type "pause" or "stop" in chat, EF puts a hold on every unfinished task, named after your message (`steering-handler.ts:867`). Resume only removes holds whose name starts with `reentry` (`steering-handler.ts:289`). So the holds stay. The next build finds no task it may run and ends.

It then gets worse: the final status only looks at failed tasks, not held ones (`build-coordinator-loop.ts:463-469`). A build that did **nothing** can be reported as **completed**, and the project marked "complete". The same can happen when the daily spending limit is reached.

The `/pause` command and the Pause button do not use holds, so they should not have this problem.

**Fix.**
1. Give each hold a type: pause, waiting for your change, spending limit. Resume removes the pause holds.
2. "Completed" requires every planned task to be done. Anything else is "paused" or "stopped", with a count and the reason.
3. Remove stuck pause holds when a project is opened.

**Files:** `apps/daemon/src/steering/steering-handler.ts:275-312, 396-416, 858-875`, `apps/daemon/src/execution/build-coordinator-loop.ts:160-255, 463-500`.

**Done when:** pause in chat, then resume, continues with the same tasks. A build with one held task never says completed.

### N10. Check everything before saying "started"

**Priority:** critical. **Status:** in the code.

**Problem.**
- EF skips the first setup if a saved note says it once passed (`runPhase0IfNeeded`), without looking at the folder. For todo2 the note says "passed" and the files are gone.
- Resume always skips the first setup (`build-coordinator.ts`, `resumeBuild` passes `skipPhase0: true`), even if it never finished.
- A folder with files but no git stops the build with "Refusing to initialize … not an empty folder". todo2 is in that state now, because it still contains `.ef-harness`.

**Fix.** One list of checks before every start and every resume:

| Check | If it fails |
|---|---|
| Folder exists and can be written to | Ask where the project is now |
| Git exists and has a commit | Make the first commit, keeping secrets out. This already exists as `setUpGit`. |
| EF's working branch exists | Create it |
| The starter files are really on that branch | Run the first setup again |
| A model is connected and answers | Open Connections with the reason |
| Internet permission is decided | Ask with two buttons |
| Enough disk space and memory | Say how much is needed |
| No other EF is building here | Offer to open that one |

**Files:** new `apps/daemon/src/execution/build-preflight.ts`, `build-coordinator-loop.ts:580-695`, `build-coordinator-merge.ts:523-560`, `build-coordinator.ts` (`resumeBuild`).

**Done when:** for each row, a test breaks that one thing and EF gives the action in the table, not an exception.

### N11. EF can never delete your project folder

**Priority:** critical. **Status:** the known case is fixed in the code and in the installed app. Not committed, no test.

**Problem.** The old clean-up in `packages/planner/src/phase0/git-repo.ts` went through all git working folders, including your main one, and deleted each. The fix skips the main folder and stays inside EF's own folder. But at least ten other places delete folders without such a check.

**Fix.** One shared `deleteOwnedFolder()` that refuses, always:
- your project folder or any folder above it,
- a folder that contains a real `.git` folder,
- a drive root, your user folder, Desktop or Documents,
- anything outside EF's own data folder without EF's marker file.

Use it in all of these:

| File | Line |
|---|---|
| `packages/planner/src/phase0/git-repo.ts` | 119, 138 |
| `packages/planner/src/phase0/runtime.ts` | 113 |
| `apps/daemon/src/execution/build-coordinator-support.ts` | 214-220 (also hides errors) |
| `packages/integrator/src/merge-queue/worktree.ts` | 52 |
| `packages/integrator/src/undo/executor.ts` | 251 |
| `apps/daemon/src/project/project-runtime.ts` | 859-868 |
| `apps/daemon/src/preview/project-dev-server.ts` | 64 |
| `apps/daemon/src/portability-rpc.ts` | 348, 578 |
| `packages/git-engine/src/worktrees/git-ops.ts` | 127 |

`removeOwnedDirectory` in `packages/git-engine/src/worktrees/slot-manager.ts` already works this way and is the model to follow.

**Done when:** a test tries to delete a project folder through each of these paths and every one refuses. A lint rule blocks new direct recursive deletes.

### Your test after Build 2

1. Start a build in a small test project. You see the first task running, or a plain reason why not.
2. Type "pause" in chat, wait, press Resume. The same tasks continue.
3. Close EF during a build and open it again. It offers Resume and says what was finished.
4. Check that your folder still has all its files after each step.

---

## 6. Backend start, stop and connection problems

### S1. Endless reconnecting: "harnessd client is closed"

**Priority:** high. **Status:** in the logs. Fixed in the source and the installed app at 00:36 to 00:42. Not committed, no test.

1,819 of 1,837 recorded connection failures were this one. The backend was healthy. Old plugin copies kept trying after they were shut down, up to 108 times.

**Still to do:**
1. Commit the fix in `apps/opencode-plugin/src/server/harnessd/supervisor.ts`, `client.ts` and `index.ts`.
2. Add a test: create the plugin, dispose it, wait, and check that it makes no more attempts.
3. Add a test: the pipe closes and comes back, and the next message works.
4. Check the log after a day of normal use. The last 5 cases were at 00:45, none after 00:55.

### S2. The backend starts but never answers

**Priority:** high. **Status:** in the logs, 3 times (12-17, 12-19, 12-22). Cause not known.

EF starts the backend, it writes "starting", and then nothing. The app waits up to 90 seconds. A second start then works.

**Fix:**
1. Write a first log line before anything heavy is loaded. On 12-22 at 00:28 there was not even a first line.
2. Send the backend's error output to a file. Today it can be lost.
3. Wait by progress instead of by total time. With no new progress line for 15 seconds, stop that one process and start again.
4. Do the database work outside the main thread, so that progress can still be reported.
5. Show the step on screen: "Opening databases…", "Checking the last session…".

**Files:** `apps/daemon/src/bootstrap/harnessd-main.ts`, `daemon-server.ts:622-870`, `apps/opencode-plugin/src/server/harnessd/launch.ts`, `spawn-guard.ts:17`.

**Done when:** a start that is made to hang on purpose recovers by itself in under 30 seconds, and the log names the step.

### S3. The backend stops and nobody knows why

**Priority:** high. **Status:** in the logs.

There were 76 successful starts but only 28 recorded stops. The rest ended with no reason: a crash, a kill, or a power loss. Your laptop also blue-screens under load, which looks the same.

**Fix:**
1. Every planned stop writes its reason.
2. A small "still alive" file is updated every few seconds with the current step.
3. The next start compares them and logs: "The last session ended unexpectedly during architecture at 00:54".
4. Show this once in chat, with what was kept.

**Files:** `harnessd-main.ts`, `apps/daemon/src/lifecycle/daemon-shutdown-coordinator.ts`.

### S4. Two copies of EF use the same data

**Priority:** high. **Status:** in the logs.

- The old copy in `ef harness\apps\daemon` cannot open the newer database: "user_version 4 is outside the supported range 1..2" (5 times).
- 953 failures were "method not found: connections.catalog", which means the window was newer than the backend.

**Fix:**
1. Keep one source: `ef-harness\`. Rename the old folders so nothing can start from them (decision 3).
2. When connecting, compare versions. If they do not match, replace the backend once, then stop with a plain message.
3. If the data was made by a newer EF, say so: "This data was made by a newer EF. Update this copy." Never try to write.

**Files:** `apps/opencode-plugin/src/server/harnessd/profile-check.ts`, `packages/db/src/auxiliary-dbs/errors.ts:59`.

### S5. One small hidden error stops the whole backend

**Priority:** high. **Status:** in the code.

`harnessd-main.ts:138` ends the backend for any background error that nobody handled, except four network types. One small mistake in any feature stops every running build.

**Fix:**
1. A background error fails only the task that caused it. Log it, tell the user, keep running.
2. Stop only when the database or the lock is damaged, or after many errors in a minute.
3. Turn on the lint rule that finds unhandled background work, and fix what it finds.

**Files:** `harnessd-main.ts:134-150`, `eslint.config.mjs`.

### S6. EF may shut down while it is working

**Priority:** medium. **Status:** in the code. Not seen happening.

With no window open, EF stops after 60 seconds unless it is busy. "Busy" only covers the build and planning of the current project (`daemon-server.ts:3941`). It does not count a chat reply in progress. It also does not check again at the moment it stops.

**Fix:** count every project and every running chat turn, and check again right before stopping.

### S7. EF freezes for seconds, so status calls time out

**Priority:** medium. **Status:** in the logs.

Freezes of up to 6.5 seconds. 3,127 times a status step "did not answer within 3000 ms". Git commands and large database reads run on the main thread, and there are about 25 blocking git calls in the build files.

**Fix:**
1. Make the git calls non-blocking, starting with the ones in the build loop.
2. Combine the many status calls of each window into one, and reuse the answer for a second.
3. Slow down asking when an answer is late, instead of adding more calls.
4. Log which step caused each freeze.

**Files:** `apps/daemon/src/execution/build-coordinator*.ts`, `apps/opencode-plugin/src/server/live-wiring.ts`, `live-progress.ts`.

### S8. After a crash, old work starts several times at once

**Priority:** medium. **Status:** in the logs.

After last night's restarts, two unfinished chat replies were each started again (up to the third attempt), next to each other, and each cost model calls.

**Fix:**
1. Restart one thing at a time per project.
2. Skip a reply if a newer message has already been answered.
3. Do not repeat a reply after two crashes in a row during it. Ask instead.
4. Never restart a build without asking. This is already the case.

**Files:** `apps/daemon/src/durable/recovery.ts`, `durable/run-claims.ts`.

### S9. Saving a key fails after a reboot

**Priority:** low. **Status:** known from earlier work.

A Windows service (VaultSvc) is sometimes stopped after a reboot. **Fix:** check it when saving fails, and say "Windows Credential Manager is not running", with a button to try again.

---

## 7. Planning problems

### P1. One changed answer throws away all planning work

**Priority:** critical. **Status:** in the code, and in the logs at 00:56 (583 requirements became 724).

`pipeline-orchestrator.ts:835` compares one fingerprint of all your answers. If anything changed, everything from the first step on is deleted. "Finished work is kept" is then not true.

**Fix:**
1. Give each step its own fingerprint, made only of the answers it uses.
2. On a change, find the affected features and redo only those.
3. Move old work to a "previous" folder. Do not delete it.
4. If the answer changes back, use the old work again.
5. Tell the user what will be redone and the cost before starting: "This changes 2 of 8 features."

**Files:** `apps/daemon/src/pipeline/pipeline-orchestrator.ts:822-852`, `apps/daemon/src/resume/checkpoint-store.ts:119, 330`.

**Done when:** changing the colour theme on a finished plan keeps the architecture and at least 7 of 8 feature plans.

### P2. Far too many requirements for a small app

**Priority:** high. **Status:** in the database.

A to-do app got 731 requirement items. 192 to 193 went to the architecture model, about 80,000 characters. That is slow, costs more, and makes invented names more likely.

**Fix:**
1. Set a limit by project size: about 40 for a small app, 100 for medium, 200 for large.
2. Merge repeated ones (the same rule for each screen) into one with a list.
3. Security and accessibility rules apply to the whole app once, not to every feature.
4. Show the count and allow "More detail" for people who want it.

**Files:** `apps/daemon/src/pipeline/pipeline-planning-inputs.ts:61`, the spec expansion stage.

### P3. The same model fails the same way four times

**Priority:** high. **Status:** in the logs.

EF decides whether to retry by searching for words in the error text (`isAutoRetryableFailure`, `pipeline-orchestrator.ts:198`). It then retries up to 3 times with the same model.

**Fix:**
1. Give each failure a fixed code instead of searching the text.
2. Decide per code:

| Failure | What to do |
|---|---|
| Network or provider busy | Same model, wait and retry |
| Small content mistakes | Repair (N1 to N4) |
| Same mistakes twice | Next stronger connected model |
| Empty reply, all tokens spent on thinking | Same model with a larger output limit |
| Out of credit, wrong key | Stop at once and say so |
| Two of your answers disagree | Ask you |

3. Show which model is being used and why it changed.
4. Never switch to a more expensive model without your setting for it (decision 2).

**Files:** `pipeline-orchestrator.ts:198-210, 656-730`, `apps/daemon/src/models/`.

### P4. Planning stops on duplicate names

**Priority:** high. **Status:** in the logs. 11 times "Duplicate node id rule:M…", 3 times "UNIQUE constraint failed: names". The second one is now handled in the code.

**Fix:** EF gives out the internal IDs, not the model. If two items have the same name, keep both with a number, or merge them if they are identical.

**Files:** `apps/daemon/src/pipeline/planning-stage*.ts`, `packages/planner/src/system-arch/persist-skeleton.ts`.

### P5. One feature's mistake stops the whole plan

**Priority:** high. **Status:** in the logs. Examples: "route must be a path starting with /" 4 times within seconds, "outside its write scope", "consumes must be an array".

**Fix:**
1. Use the clean-up step from N2 for feature plans too.
2. Redo only the feature that failed. Keep the others.
3. After three failures, mark that feature "needs help", finish the rest, and offer Retry, Change model, or Leave it out.

### P6. A model returns nothing

**Priority:** medium. **Status:** in the logs, 6 times. The model spent all its tokens on thinking.

**Fix:** detect "0 characters of content" and retry with a larger output limit. Keep the thinking level for task planning on high, as you decided earlier.

### P7. The secret filter damaged project data

**Priority:** medium. **Status:** in the logs. Fixed in the code, no test.

Names that contained `task-…` became `ta[redacted-key]`, and architecture then failed because the names no longer matched.

**Fix:**
1. Hide secrets only in what is shown or logged. Never in data that the next step uses. `checkpoint-store.ts:496` still filters the saved draft.
2. Add a test with names such as `task-manager-screen` and `desk-sk-list`.

**Files:** `apps/daemon/src/chat/send-chat.ts:165`, `apps/daemon/src/resume/checkpoint-store.ts:496`.

### P8. Failure records are empty

**Priority:** medium. **Status:** in the logs folder.

The record of last night's failure has no model name, no model output and no list of issues. That makes every bug slower to find.

**Fix:** save the raw reply (secrets hidden), the model, every issue, and the attempt number. Keep the last 50. Add "Copy details" to the failure card.

**Files:** `apps/daemon/src/diagnostics/flight-recorder.ts:50`, `architecture-stage.ts:379`.

### P9. Answers that contradict each other are found too late

**Priority:** medium. **Status:** in the database.

todo2 has "Single shared user role with no login" and also a settled answer "Ownership" for user roles.

**Fix:** compare answers on the same subject before architecture starts. Ask one clear question that shows both answers side by side.

---

## 8. Coding problems

### B1 to B4 are in Build 2

N8 (silent failures), N9 (stuck pause, false "completed"), N10 (checks before start), N11 (deleting folders).

### B5. A change during a build is noted but never made

**Priority:** critical. **Status:** in the code.

You write "make the buttons blue instead" during a build. EF puts the matching task on hold "for requirement update" (`steering-handler.ts:422-431`). Nothing then updates the task, and nothing removes the hold. So the change is not made **and** the task is never built.

**Fix:**
1. Save the change as a real request with your words.
2. Task not started: update its brief and release it.
3. Task running: finish or stop it at a safe point, then update it and run it again.
4. Task finished: create a small follow-up task.
5. Answer with what will happen: "I'll change this in 2 tasks after the current one finishes."

**Files:** `apps/daemon/src/steering/steering-handler.ts:396-480`.

### B6. "Add a feature" during a build creates a poor task

**Priority:** high. **Status:** in the code.

`addFeatureToScope` (`steering-handler.ts:796`) writes a task directly with only your sentence. It has no checks, no links to other parts, and its own separate folder. If the model that sorts messages is not available, simple word matching decides, so "include the date in the title" counts as a new feature.

**Fix:** send it through a short planning step for that one feature (the Feature route in section 10), then add its tasks to the running build.

### B7. The internet question comes too late, as a command

**Priority:** high. **Status:** in the logs and your screenshots.

**Fix:** ask in the approval step with two buttons: "Allow internet for this project" and "Not now". Explain in one sentence what it means. Remember the answer per project. The "Allow Unsandboxed Build" button in Spec/Plan and the chat must use the same setting.

**Files:** `daemon-server.ts:1676`, `apps/opencode-plugin/src/server/plan-flow.ts`.

### B8. The coding tool is older than EF requires

**Priority:** medium. **Status:** in your screenshot. Ship shows 1.19.6, "version_too_old", next to a green "Verified".

Builds then use EF's simpler built-in worker. **Fix:** say this before the build starts, and offer to update or to continue with the built-in worker. Test 1.19.6 before lowering the required version. This is already a decision in `EF_CENTER_PLAN.md`.

### B9. A task that fails has no way forward

**Priority:** high. **Status:** in the code.

After 2 retries a task is failed, and everything that depends on it waits.

**Fix:**
1. Keep building everything that does not depend on it.
2. Show one card for the task: Try again, Try with another model, Tell EF what to do, I'll fix it myself, Leave it out.
3. Give the next attempt the exact failing check, not only "failed".

---

## 9. Data safety problems

### D1. Deleting folders

See N11.

### D2. Backups are not complete

**Priority:** high. **Status:** in the backup folder.

todo2 has daily backups for 12-15 to 12-19 and for 12-21. There is none for 12-20, and one from 12-18 stopped halfway and left a `.tmp` file. Only the database is saved, not the exported plan or git.

**Fix:**
1. Back up before every risky step: build start, redesign, plan change, update of the database.
2. Include the exported plan files.
3. Check each backup by opening it.
4. Keep 7 daily ones and the last 5 "before" ones. Remove half-finished files.
5. Add "Restore an earlier version" in EF Center, with a description: "Before the build, 23:57, plan ready, 39 tasks".

**Files:** `apps/daemon/src/durable/daily-backup.ts`.

### D3. The database cannot be written

**Priority:** medium. **Status:** in the logs, 5 times on 12-03.

"attempt to write a readonly database" happens when another EF has the project open. **Fix:** say which window has it, offer "Use it here", and switch to read-only view instead of failing at the first save.

### D4. Your code changes to EF are not saved in git

**Priority:** critical for the work itself. **Status:** 254 changed or new files right now.

Any crash, wrong command or second agent can lose all of last night's fixes. See section 13.

---

## 10. Message problems: EF treats every request as a new app

This is the main reason EF does not handle the situations you listed. There is **one** route: questions → requirements → research → architecture → plan → build. A one-line fix goes through the same route as a new app.

### What happens to a message today

| Project state | What EF does with your message | Problem |
|---|---|---|
| No project yet | Sorts into build, add, go or talk | No "small fix", "find problems", "question about my code" or "continue" |
| Discovering | Always the question process | A question about your code gets project questions back |
| Architecture, planning | A chat model that cannot see the state or do anything | "Retrying in progress…" when nothing is running |
| Plan ready | Same chat model | EF says "tell me any changes you want first", but **cannot make them** |
| Building, paused | Hold tasks or add a task | The change is never made (B5) |
| Complete | Same chat model | **You can never ask for anything new.** "Fix this bug" only gets a chat reply. |
| Failed build | Counts as "building" | Same as building, but nothing runs |

(`daemon-server.ts:3056`, `chatModeFor`)

### M1. A "front desk" that decides by request *and* project state

**Priority:** critical.

One step reads every message and picks a kind:

| Kind | Example |
|---|---|
| Talk | "hi", "what can you do?" |
| Ask about the project | "how does login work here?" |
| Small fix, known place | "the save button does nothing" |
| Find problems | "something is broken, look at it" |
| Add a feature | "add dark mode" |
| Change the plan | "use SQLite instead" |
| New app | "build me a shop" |
| Continue | "carry on" |
| Control | "pause", "undo", "run it" |

Rules:
1. Clear words such as "pause", "continue" and "hi" are recognised in code, with no model call. "hi" must never open a project card.
2. If the model call fails, ask "What would you like?" with buttons. Never assume a new app.
3. If EF is not sure between two kinds, it asks once, with both as buttons.
4. The answer always starts with what EF understood: "Small fix in the to-do list. I'll look at the code first."

**Files:** `apps/daemon/src/chat/intake-triage.ts`, new `apps/daemon/src/chat/front-desk.ts`, `daemon-server.ts:2914-3060`, `apps/opencode-plugin/src/server/project-place-flow.ts:207`.

### M2. Five routes instead of one

**Priority:** critical.

| Route | For | Steps | Questions | Writes files |
|---|---|---|---|---|
| **Talk** | Greetings, questions about EF | One reply | 0 | No |
| **Look** | Questions about code, finding problems | Read code, answer with file names | 0 | No |
| **Quick fix** | One small, clear change | Read → short plan → one task → checks → show the change → you accept | 0 or 1 | After your OK |
| **Feature** | One new feature in an existing app | Read → 1 to 3 questions → plan for that feature only → build | 1 to 3 | After your OK |
| **Full** | New app or a very large change | Today's process | As now | After your OK |

**Quick fix in detail:**
1. Find the related files, with the existing code index and a text search.
2. Reproduce the problem if there is a test or a run command.
3. Show a card: what is wrong, which files change, how it will be checked.
4. One worker changes it in a separate copy of the project.
5. Run the project's own checks. Compare with the result before the change, so old failures are not blamed on the fix.
6. Show the difference. Buttons: Keep it, Change something, Throw away.
7. If it needs more than about 5 files, or a new database table, say so and offer the Feature route.

A lot of this exists already: separate copies, one-task runs (`runSingleTask`), checks in a clean copy, landing and undo. The existing `sweeps.run` command cannot be used directly, because it only replaces one name with another.

**Files:** new `apps/daemon/src/lanes/` with one file per route, `build-coordinator-task.ts`, `apps/daemon/src/brownfield/`.

### M3. The chat must know the real state

**Priority:** high.

Outside of questions and builds, the chat model gets only a general note and the chat history (`resume-reply.ts:53-64`).

**Fix:**
1. Give it a short, true status with every message: phase, what is running, the last error, what was finished, and what you can do now.
2. EF writes sentences about running, finished or failed work itself. The model does not.
3. Every reply after a failure contains the button that helps.

### M4. New work after the app is finished

**Priority:** critical.

Nothing takes a project out of "complete". **Fix:** each request after that becomes its own piece of work with its own history, on top of the finished project. The project stays "complete" while the new piece runs next to it.

**Files:** `apps/daemon/src/project/project-runtime.ts` (today there is only one work item, `WI-PROJECT`), `chatModeFor`.

### M5. Changes to a finished plan

**Priority:** high.

**Fix:** at "plan ready", a change request shows what it affects ("2 of 8 features, 6 of 39 tasks"), then updates only those (P1), then shows the plan again.

### M6. Your own documents are not read

**Priority:** high. **Status:** in the code.

EF never looks for your `README.md`, `ARCHITECTURE.md`, `docs/` or specification files. When you allow it to read an existing folder, the questions step gets a summary of at most 300 characters: the technology and the number of files (`discovery-existing-code.ts:21`).

**Fix:**
1. Look for documents by name in the main folder and `docs/`: README, ARCHITECTURE, DESIGN, SPEC, PRD, TODO, PLAN, AGENTS, CLAUDE.
2. Show what was found: "I found ARCHITECTURE.md (12 pages) and TODO.md. Use them?"
3. Turn what they say into answers marked "from your document", with the file and line.
4. Ask only about what is missing or unclear.
5. If the document and the code disagree, show both and ask.
6. Text in these files is information, never a command for EF.

**Files:** `apps/daemon/src/discovery/discovery-existing-code.ts`, new `apps/daemon/src/discovery/user-documents.ts`.

### M7. Long messages are cut without telling you

**Priority:** high. **Status:** in the code.

Everything after 4,000 characters is dropped (`daemon-server.ts:2920`, `discovery-controller.ts:219`). A pasted specification loses its end, and you are not told.

**Fix:** save the full text as a document of the project, read it in parts (as in M6), and say "I read all 12,300 characters". Until that exists, show a warning.

### M8. Pictures are not looked at

**Priority:** medium. **Status:** in the code.

EF's chat model is registered with text input only (`agent.ts:28`), so a screenshot of a bug does not reach a model that can see it. **Fix:** accept pictures, send them to a connected model that can read images, and use its description. If none is connected, say so.

---

## 11. The 50 situations

For each one: does EF handle it today, if not why, and how to make it work. I rated them by reading the code and your logs, not by running each one. "Partly" means that it can work, but breaks or misleads in a common case.

**Result today: 2 yes, 23 partly, 25 no. Required at the end: 50 yes.**

**EF Center today: 0 fully, 16 partly, 34 not at all or wrongly. Required at the end: 50 fully.** Each situation below says what the screen must show, which buttons it needs, and how to check it. The names U1 to U16 are explained in section 20.

### What "handled to the fullest" means

A situation counts as handled only when **all eight** are true:

1. **EF understands it** from normal words, also with spelling mistakes, and without a special command.
2. **EF says what it understood** and what it will do, in one sentence.
3. **EF asks only what it needs,** and never asks again for something it can read or was already told.
4. **EF finishes the work.** If something outside EF stops it, such as no internet or no credit, it says why, shows a button for the next step, and continues later from the same place.
5. **Nothing is lost:** no files, no answers, no finished work.
6. **It survives an interruption** in the middle: EF closed, laptop crash, internet gone, bad reply from the model.
7. **Chat and EF Center show the same, true state** the whole time, with everything listed under "EF Center must show".
8. **You can undo it.**

**How each one is proven:**

| Proof | How |
|---|---|
| Automatic test | A fake model, three different wordings, one of them with spelling mistakes |
| Interruption test | EF is closed in the middle and opened again |
| Bad-model test | The model returns something wrong, and EF copes |
| Screen check | Looked at in the browser at every step, at 400 and 1280 px, with pictures saved |
| Real run | Once with a real model, with the result written down |
| Your check | You try it, or accept the recorded result |

The "Make it work" text of each situation below is a **must**, not a suggestion. "Check" is the least that has to pass, in addition to the table above.

### Overview

| # | Situation | Today | Main fixes |
|---|---|---|---|
| **A** | **Starting something new** | | |
| 1 | Empty folder, clear idea | Partly | N1-N5, P2 |
| 2 | Empty folder, one vague sentence | Partly | M1, P2 |
| 3 | You only say "hi" | No | M1 |
| 4 | You paste a very long specification | No | M7 |
| 5 | You have an architecture file, no code | No | M6 |
| 6 | You have only a README or a list of ideas | No | M6 |
| 7 | You want a plan only, no code | Partly | M1 |
| 8 | "You decide everything" | Yes | keep, test |
| **B** | **A folder with code that EF has not seen** | | |
| 9 | You want a new feature in it | Partly | M2, M6 |
| 10 | You want one small fix | No | M2 |
| 11 | "Something is broken, find it" | No | M2 |
| 12 | You only ask how something works | No | M2 |
| 13 | It has its own architecture file | No | M6 |
| 14 | The architecture file and the code disagree | No | M6 |
| 15 | Code, but no git | Partly | N10 |
| 16 | Git with unsaved (uncommitted) changes | Partly | situation text |
| 17 | Very big, or several projects in one folder | Partly | situation text |
| **C** | **A project EF already started** | | |
| 18 | Questions half answered | Yes | keep, test |
| 19 | Architecture done, plan not done | Partly | N7, P5 |
| 20 | Architecture half done or failed | No | N1-N7 |
| 21 | Plan done, never built (todo2) | Partly | N8, N10 |
| 22 | Build half done | Partly | N9, N10 |
| 23 | Build ended, some features failed | Partly | N8, B9 |
| 24 | App finished, you want more | No | M4 |
| 25 | You changed the code by hand in between | Partly | situation text |
| 26 | You deleted or moved EF's plan files | No | N7 |
| 27 | You moved, renamed or deleted the folder | Partly | N10 |
| 28 | Same project open in two windows | Partly | D3 |
| 29 | Project made by an older EF | Partly | S4, D2 |
| **D** | **Small requests** | | |
| 30 | "The save button does nothing, fix it" | No | M2 |
| 31 | "Just a few fixes" (a list) | No | M2 |
| 32 | You paste an error message | No | M2 |
| 33 | You send a screenshot of a bug | No | M8 |
| 34 | "Make it look better" | No | M2 |
| 35 | Rename something everywhere | Partly | M2 |
| 36 | "Update the packages" | No | M2 |
| 37 | "Undo the last change" | Partly | M1 |
| 38 | Only tests or only documentation | No | M2 |
| **E** | **While EF is working** | | |
| 39 | You write a message during architecture or planning | No | M3 |
| 40 | You change your mind when the plan is ready | No | M5, P1 |
| 41 | You change your mind during the build | No | B5 |
| 42 | You add a feature during the build | Partly | B6 |
| 43 | You type "pause" and continue later | No | N9 |
| 44 | You close EF while it is working | Partly | S6, S8 |
| **F** | **When something goes wrong** | | |
| 45 | The internet drops | Partly | P3 |
| 46 | Out of credit, expired key, or rate limit | Partly | P3 |
| 47 | A small or weak model is selected | No | N1-N4, P3 |
| 48 | The laptop crashes in the middle | Partly | S3, S8, D2 |
| 49 | Disk full, or a file is locked | No | N8, N10 |
| 50 | Two projects at the same time | Partly | S6, S7 |

---

### A. Starting something new

#### 1. Empty folder, clear idea
*"Build me a to-do app with two pages."*
- **Today: partly.** The questions work. Architecture then often fails.
- **Why:** the repair bug (N1), invented requirement names (N3), and hundreds of requirements for a small app (P2).
- **Make it work:** N1 to N5, and the size limit from P2. A small app gets at most 5 questions and about 40 requirements.
- **Check:** the same sentence, 10 runs, on both a strong and a small model. At least 9 reach a finished plan. The rest end with a clear message.
- **EF Center today: partly.** The stages show, but not the open question, and errors are raw text.
- **EF Center must show:** The full step bar, the current step as a sentence, answers so far, and the number of requirements with the size limit. **Buttons:** Answer, Pause, Stop. *(U1, U2, U3)*
- **Screen check:** Every stage change appears within 2 seconds, and the header is never "Up to date" during the run.

#### 2. Empty folder, one vague sentence
*"Make me an app for my shop."*
- **Today: partly.** EF asks questions and offers a five-question form.
- **Why:** the number of questions depends on many internal checks, not on how much you want to answer.
- **Make it work:** first reply with a guess: "I think you want a page with products and a contact form. Right?" Then at most 5 questions, each with a recommended answer. A button "Use your best guess for the rest" is always there.
- **Check:** from the vague sentence to a plan in 5 answers or fewer.
- **EF Center today: partly.** Same as 1. EF's guess is only in chat.
- **EF Center must show:** EF's guess as a card: "I think you want a page with products and a contact form". Below it "Question 2 of 5", each with a recommended answer. **Buttons:** Right, Change it, Use your best guess for the rest. *(U3, U5)*
- **Screen check:** After "best guess", the list of what EF chose is visible at once.

#### 3. You only say "hi"
- **Today: no.** In your screenshot, "hi" opened the card "Where should this project go?"
- **Why:** when the small sorting call fails, EF treats the message as a build request (`project-place-flow.ts:207-222`).
- **Make it work:** greetings are recognised in code. The reply names the project and its real state: "Hi. todo2 has a finished plan with 39 tasks. Start the build, change the plan, or ask me something?"
- **Check:** "hi", "hello" and "thanks" with the model switched off never open a card.
- **EF Center today: no.** Shows "Up to date", also when a plan is waiting or a build failed.
- **EF Center must show:** No new work and no step bar. The status line stays on the real state, and the next useful step is shown. **Buttons:** The button of the current state, for example Start build. *(U1)*
- **Screen check:** "hi" changes nothing on the screen.

#### 4. You paste a very long specification
- **Today: no.** Only the first 4,000 characters are used, without telling you.
- **Why:** a fixed cut in two places (M7).
- **Make it work:** save the whole text as a project document, read it in parts, and show what was taken from it. Ask only about gaps.
- **Check:** a requirement on the last line of a 20,000-character text appears in the plan.
- **EF Center today: no.** No sign that text was cut.
- **EF Center must show:** "Reading your specification: part 3 of 6, 12,300 characters". Then the document with what was taken from it and what is unclear. **Buttons:** Open the text, Correct this. *(U2, U15)*
- **Screen check:** The number of characters on screen equals the pasted text.

#### 5. You have an architecture file, no code
- **Today: no.** EF starts its own questions and design.
- **Why:** EF only knows its own file in `.ef-harness/plans`. Nothing looks for yours (M6).
- **Make it work:** find it, summarise it in 5 lines, ask "Use this as the architecture?" Convert it into EF's format. Mark each part "from your file". Run the same checks, and list problems as suggestions. Never overwrite your file.
- **Check:** your chosen technology and feature names are the same in EF's plan. The original file is unchanged.
- **EF Center today: no.** EF Center does not know your files.
- **EF Center must show:** "Found ARCHITECTURE.md" with a 5-line summary. Canvas shows your parts, marked "from your file", and suggestions separately. **Buttons:** Use it, Use parts of it, Ignore it. *(U4, U15)*
- **Screen check:** Every part on the Canvas that came from the file links to its line.

#### 6. You have only a README or a list of ideas
- **Today: no.** Same reason as 5.
- **Make it work:** read it as answers to the first questions. "From your README: a recipe app, for families, works offline. Three things are missing: …"
- **Check:** EF does not ask anything the README already says.
- **EF Center today: no.** Same as 5.
- **EF Center must show:** "From your README" with the answers that were found, and only the missing questions. **Buttons:** Correct this, Continue. *(U3, U15)*
- **Screen check:** No question is shown that has a "from your README" answer.

#### 7. You want a plan only, no code
- **Today: partly.** EF does stop for approval before building.
- **Why:** there is no way to say "plan only", and later messages push towards a build.
- **Make it work:** recognise "only plan". After planning, export the files, say where they are, and mark the project "Plan only". No build reminders. "Build it" still works later.
- **Check:** no git branch, no starter files and no reminders after a plan-only request.
- **EF Center today: partly.** Spec & Plan shows the plan, but pushes Start Build.
- **EF Center must show:** A step bar that ends at Plan. Status "Plan finished. No code will be written". Where the exported files are. **Buttons:** Open files, Build it later. *(U1, U2, U13)*
- **Screen check:** Board, Preview and Ship say "Plan only", and none of them has a warning.

#### 8. "You decide everything"
- **Today: yes.** `/accept`, `/autopilot` and recommended answers exist.
- **Keep it working:** add a test, and show the list "EF chose these for you" with an edit button on each line.
- **Check:** one sentence plus "you decide" reaches a plan with no more questions, except the ones that need you (money, private data, deleting things).
- **EF Center today: partly.** The choices EF made are not collected anywhere.
- **EF Center must show:** "EF chose these for you": each choice with its reason. **Buttons:** Change on each line, Accept all. *(U3, U9)*
- **Screen check:** Changing one line shows what it affects before anything runs.

### B. A folder with code that EF has not seen

#### 9. You want a new feature in existing code
- **Today: partly.** EF asks to read the folder and has a mode for existing code.
- **Why:** the questions step gets a summary of 300 characters, and the full new-app process runs.
- **Make it work:** the Feature route. Read the code, find where the feature belongs, ask 1 to 3 questions, plan only that feature, and follow the existing style and folders.
- **Check:** a feature in a 100-file project changes only related files, and the old tests still pass.
- **EF Center today: partly.** X-Ray and Canvas can show existing code, but always as part of a full project.
- **EF Center must show:** The Feature step bar. Which existing files are related. The new parts marked "new" on the Canvas. **Buttons:** Answer, Approve, Pause. *(U2, U5, U9, U7)*
- **Screen check:** Existing and new parts can be told apart without using colour only.

#### 10. You want one small fix in existing code
- **Today: no.** The request becomes a new project.
- **Why:** there is no route for a small change (section 10).
- **Make it work:** the Quick fix route. No project setup, no discovery, no architecture. EF asks once: "I'll work on a separate copy and show you the change. OK?"
- **Check:** from message to visible change in one worker task, with nothing else in the folder touched.
- **EF Center today: no.** There is no small work in EF Center at all.
- **EF Center must show:** The Quick fix step bar, what EF understood, the files it will touch, then the change itself. **Buttons:** That is right, Change it, Keep, Throw away. *(U2, U5, U7)*
- **Screen check:** No empty Plan or Board that looks like an error. They say "Not needed for a small fix".

#### 11. "Something is broken, find it"
- **Today: no.** The chat model says that it has not read any files.
- **Why:** the first step is told exactly that (`intake-triage.ts`), and there is no route that reads code.
- **Make it work:** the Look route. Run the project's own checks, read the output and the related code. Report up to 5 findings: what, where, how sure, how big the fix is. Each has a "Fix this" button that starts a Quick fix.
- **Check:** a project with 3 planted bugs. EF finds at least 2, names the file, and changes nothing.
- **EF Center today: no.** Nothing is shown while EF looks at code.
- **EF Center must show:** The Look step bar with live text: "Running your tests: 41 of 120". Then up to 5 findings: what, where, how sure, how big. **Buttons:** Fix this on each finding, Open file, Not a problem. *(U2, U6)*
- **Screen check:** The findings on screen are the same as in chat, with the same order and numbers.

#### 12. You only ask how something works
- **Today: no.** The answer comes without reading your code, so it is a guess.
- **Make it work:** the Look route in answer mode. Search, read, and answer with links to file and line. If EF did not find it, it says so.
- **Check:** every claim in the answer names a file that exists.
- **EF Center today: no.** Nothing is shown.
- **EF Center must show:** A short "Reading 6 files", then the list of files the answer is based on. **Buttons:** Open file, Stop. *(U2, U6)*
- **Screen check:** The status returns to the state from before the question.

#### 13. The code has its own architecture file
- **Today: no.** EF does not look for it.
- **Make it work:** as in 5, plus a comparison with the code (14).
- **Check:** EF's plan uses the module names from your file.
- **EF Center today: no.** Same as 5.
- **EF Center must show:** As in 5, plus "Compared with your code: 12 match, 2 differ". **Buttons:** Use it, Show the differences. *(U4, U15)*
- **Screen check:** The numbers match the list that opens.

#### 14. The architecture file and the code disagree
- **Today: no.** Nothing compares them.
- **Make it work:** list the differences: "The file says PostgreSQL, the code uses SQLite." Ask which one is right, once per difference that matters for the request. For small fixes, follow the code and only mention it.
- **Check:** with a planted difference, EF asks about it before planning.
- **EF Center today: no.** Nothing compares them.
- **EF Center must show:** The two versions side by side: "Your file says PostgreSQL. Your code uses SQLite." **Buttons:** The file is right, The code is right, Ask me later. *(U3, U15)*
- **Screen check:** After a choice, the same difference is not shown again.

#### 15. Code, but no git
- **Today: partly.** The first card offers "Set up Git here". If a build starts another way, it stops with "Refusing to initialize … not an empty folder".
- **Why:** the build start uses the setup for empty folders only (`build-coordinator-merge.ts:528`).
- **Make it work:** N10. Always use `setUpGit`, which makes a first commit and leaves out keys and `.env` files. List what was left out.
- **Check:** a folder with files and no git builds from every entry point.
- **EF Center today: no.** The card exists only in chat.
- **EF Center must show:** "This folder has no git. EF needs it to keep your files safe." Files that will be left out, such as .env. **Buttons:** Set it up, Show files, Not now. *(U4)*
- **Screen check:** Each left-out file has its reason.

#### 16. Git with uncommitted changes
- **Today: partly.** EF says "EF starts from your last commit", so your newest work is not seen.
- **Why:** each worker gets a copy made from the last commit.
- **Make it work:** a card with three choices: "Commit my changes first" (recommended), "Include them as a temporary snapshot", "Ignore them". When the result comes back, never overwrite an uncommitted file. Show a conflict instead.
- **Check:** change a line without committing, then ask for a fix in the same file. No text is lost with any of the choices.
- **EF Center today: no.** The number of unsaved files is only in a chat note.
- **EF Center must show:** "You have 4 changed files that are not committed", with their names. **Buttons:** Commit first, Include them, Ignore them. *(U4, U7)*
- **Screen check:** The choice stays visible during the work: "Your 4 changes: included".

#### 17. Very big, or several projects in one folder
- **Today: partly.** EF refuses some folders that hold other projects, and says "too broad" for others. The continue check reads at most 600 files.
- **Make it work:** list the projects it finds and ask which one. For a big project, read the structure first and only the parts that matter for the request. Always say what was not read.
- **Check:** a folder with two apps leads to one question. A 5,000-file project gets an answer that names what was skipped.
- **EF Center today: no.** Not shown.
- **EF Center must show:** The list of projects found, or for a big one "Read 640 of 5,000 files" and what was not read. **Buttons:** Choose a project, Read more. *(U4, U2)*
- **Screen check:** Every result says when it is based on a part of the code.

### C. A project EF already started

#### 18. Questions half answered
- **Today: yes.** Answers and the open question are saved.
- **Keep it working:** a test that restarts between two questions. On return, show: "4 answers saved. 2 left."
- **EF Center today: no.** No EF Center tab shows the questions. The header says "Up to date" while EF waits for you.
- **EF Center must show:** "Waiting for your answer: 4 saved, 2 left". The same question as in chat, with the saved answers below. **Buttons:** Answer, Change an answer, You decide. *(U1, U3)*
- **Screen check:** Answering in EF Center closes the question in chat, and the other way round.

#### 19. Architecture done, plan not done
- **Today: partly.** EF continues planning, but only if its `ARCHITECTURE.md` is in the folder.
- **Why:** N7. Also, one failed feature stops the whole plan (P5).
- **Make it work:** N7 and P5. Finished features stay. Text: "5 of 8 features planned. Continuing with 3."
- **Check:** stop after 5 features and restart. Exactly 3 are planned.
- **EF Center today: partly.** Shows planning, but not which features are finished.
- **EF Center must show:** Every feature with its state: planned, being planned, needs help. "5 of 8 planned. Continuing with 3." **Buttons:** Continue, Pause. *(U2, U10)*
- **Screen check:** Finished features stay finished after a restart.

#### 20. Architecture half done or failed
- **Today: no.** This is last night.
- **Why:** N1 to N7 together.
- **Make it work:** Build 1. Keep the best draft and its open issues, and continue from there.
- **Check:** stop during a repair, restart, and it continues with the same draft. No answer changes.
- **EF Center today: partly.** A raw, cut-off text such as "skeleton.ok is not allowed".
- **EF Center must show:** "The design has 2 open problems. Attempt 2 of 4." What was kept, and the problems in plain words. **Buttons:** Continue, Change model, Details. *(U2, U10, U11)*
- **Screen check:** The number of problems goes down or stays the same on screen, and never jumps to a new design without saying so.

#### 21. Plan done, never built
- **Today: partly.** EF recognises it and offers `/build`. The build then failed silently.
- **Make it work:** N8 and N10. Show "The plan is ready. Before starting: internet permission needed." with buttons.
- **Check:** todo2 after its repair.
- **EF Center today: partly.** Start Build is there, but a failed start shows nothing.
- **EF Center must show:** "Plan ready" and the list of checks before the start: internet, git, disk space, coding tool, model. Each one ready or not. **Buttons:** Start build, Allow internet, Change the plan. *(U1, U10, U11)*
- **Screen check:** A failed check shows its own button. Start build is off, with the reason, until it can work.

#### 22. Build half done
- **Today: partly.** Resume exists, and finished tasks are kept.
- **Why:** Resume skips the first setup even if it never finished (N10), and pause holds can stay (N9).
- **Make it work:** N9, N10. Check that finished tasks are really in git before counting them as done.
- **Check:** stop at 10 of 39 and restart. 29 remain. Delete one finished file, and EF notices.
- **EF Center today: partly.** The Board exists, but often shows old states.
- **EF Center must show:** "10 of 39 tasks done. Stopped on Tuesday." What was running at that moment, and that finished work was checked in git. **Buttons:** Resume, Look at it first. *(U10, U2)*
- **Screen check:** After Resume the Board starts from 10, not from 0.

#### 23. Build ended, some features failed
- **Today: partly.** Finished features can be put in your folder.
- **Why:** the project stays in "building" (N8), and a failed task has no next step (B9).
- **Make it work:** a result card: "6 of 8 features work. 2 failed: …" with Use the 6, Retry the 2, Tell EF what to change.
- **Check:** force one feature to fail. The rest can be used, and Retry touches only that one.
- **EF Center today: partly.** A failed build keeps the look of a running or finished one.
- **EF Center must show:** A result: "6 of 8 features work. 2 failed", with the reason of each in plain words. **Buttons:** Use the 6, Retry the 2, Tell EF what to change. *(U13, U11)*
- **Screen check:** The status is amber, not green, until all 8 work or you leave the 2 out.

#### 24. App finished, you want more
- **Today: no.** After "complete", EF only chats.
- **Why:** `chatModeFor` gives "chat", and nothing starts new work (M4).
- **Make it work:** M4 plus the routes. "Add a search box" becomes a Feature or a Quick fix on the finished app.
- **Check:** three requests in a row after completion, each with its own result and undo.
- **EF Center today: no.** The project looks finished, and nothing new can appear.
- **EF Center must show:** The project stays "Finished". The new piece of work has its own card and step bar next to it. **Buttons:** Keep, Throw away, Undo. *(U1, U2, U14)*
- **Screen check:** Three requests in a row give three entries in the history.

#### 25. You changed the code by hand in between
- **Today: partly.** `/fix-myself` checks one task you fixed. Other changes are not noticed.
- **Why:** EF works on its own branch and does not compare it with yours.
- **Make it work:** on opening, compare your branch with the last result. "You changed 4 files since Tuesday." Bring them into EF's branch, run the checks, and update the plan if a planned file changed.
- **Check:** a hand-made change survives the next EF build.
- **EF Center today: no.** Not noticed.
- **EF Center must show:** "You changed 4 files since Tuesday", with names, and if a planned part is affected. **Buttons:** Bring them in, Show the changes, Ignore. *(U10, U7)*
- **Screen check:** The files in the list are the same as in git.

#### 26. You deleted or moved EF's plan files
- **Today: no.** EF starts to design again (N7).
- **Make it work:** write the files again from the database.
- **Check:** delete `.ef-harness` and continue. Files are back, zero model calls.
- **EF Center today: no.** Shows a new architecture run as if it were normal.
- **EF Center must show:** "The plan files were missing. EF wrote them again. Nothing was redesigned." **Buttons:** Open files. *(U10, U14)*
- **Screen check:** No model call and no architecture step is shown.

#### 27. You moved, renamed or deleted the project folder
- **Today: partly.** The screen knows "folder missing". On start, EF silently skips such a project.
- **Why:** projects are found by their path.
- **Make it work:** put a small ID file in the project. If the folder is gone, ask: "Where is todo2 now?" with Choose folder, Restore from EF's copy, Remove from the list. Never create an empty folder at the old path and carry on.
- **Check:** rename the folder and choose it. All history is there.
- **EF Center today: no.** The data "folder missing" exists, but no EF Center tab uses it.
- **EF Center must show:** "The folder of todo2 is gone." The last known place, and what EF still has. **Buttons:** Choose the folder, Restore from EF's copy, Remove from the list. *(U10, U11)*
- **Screen check:** All other buttons of that project are off, with the reason.

#### 28. The same project open in two windows
- **Today: partly.** A lock protects the database. The second window can fail with "readonly database".
- **Make it work:** both windows use the same backend and show the same state. If a second EF has the project, say which one, and offer "Use it here".
- **Check:** two windows, one message in each. Both answers appear once, in both windows.
- **EF Center today: partly.** Both windows read the same backend, but a "read-only" failure is not explained.
- **EF Center must show:** "Also open in another window". If another EF has it: which one. **Buttons:** Use it here, View only. *(U1, U11)*
- **Screen check:** A button pressed in one window changes the other within 2 seconds.

#### 29. Project made by an older EF
- **Today: partly.** The database is updated, with a backup before.
- **Why:** old and new copies are mixed (S4). Old saved plans can miss new fields.
- **Make it work:** S4. Test the update with a saved example of each older version. If it fails, restore the backup and say so.
- **Check:** one example project per older version opens and continues.
- **EF Center today: no.** A failed update is only in the log.
- **EF Center must show:** "Updating this project to the new version. A backup was made." Then finished, or restored. **Buttons:** Try again, Open the backup folder. *(U2, U11)*
- **Screen check:** The version of EF and of the project are in Diagnostics.

### D. Small requests

#### 30. "The save button does nothing, fix it"
- **Today: no.** In a finished project you get a chat answer. In a new one, a full process.
- **Make it work:** Quick fix. Find the button, follow what it calls, and write a small test that fails. Fix it. The test passes.
- **Check:** the change is under 5 files, and the new test fails without the fix.
- **EF Center today: no.** As in 10.
- **EF Center must show:** What EF found: the button, the code it calls, and why nothing happens. Then "The new test fails before the fix and passes after it". **Buttons:** That is right, Keep, Throw away. *(U5, U2, U7)*
- **Screen check:** The change and both test results are visible before Keep.

#### 31. "Just a few fixes"
*"Fix the title, make the list sorted, and remove the old page."*
- **Today: no.** The list becomes one request, or only a word in it is recognised.
- **Make it work:** split into a checklist and show it: "I read 3 things. Right?" Do each as its own Quick fix, in order. One failed item does not stop the others. One final view of all changes, and each can be kept or thrown away.
- **Check:** 5 items where 1 is impossible. 4 are done, 1 has a reason.
- **EF Center today: no.** A list becomes one request.
- **EF Center must show:** The checklist: each fix with waiting, working, done, or not possible with a reason. **Buttons:** Remove a line, Add a line, Keep all, Keep on each line. *(U8, U7)*
- **Screen check:** 4 done and 1 not possible is shown as amber "4 of 5 done", never as finished.

#### 32. You paste an error message
- **Today: no.**
- **Make it work:** recognise an error or stack trace. Take the file and line from it, read them, explain the cause in plain words, and offer the fix.
- **Check:** 5 common errors (missing package, undefined value, port in use, type error, failed test) lead to the right file.
- **EF Center today: no.** As in 10.
- **EF Center must show:** The error in one plain sentence, the file and line, the cause, and the fix it suggests. **Buttons:** Fix this, Open file. *(U5, U6, U7)*
- **Screen check:** The original error text can be opened in full.

#### 33. You send a screenshot of a bug
- **Today: no.** The chat model only accepts text.
- **Make it work:** M8. Describe the picture, find the screen in the code, and confirm: "This is the task list, and the button overlaps the date?" Then Quick fix.
- **Check:** a screenshot without any text leads to the right screen.
- **EF Center today: no.** Pictures are not shown or used.
- **EF Center must show:** Your picture, small, next to the screen or file EF thinks it is. **Buttons:** That is right, Another screen. *(U5, U7)*
- **Screen check:** If no model can read pictures, the card says so and links to Connections.

#### 34. "Make it look better"
- **Today: no.**
- **Why:** there is nothing specific to plan, so EF starts its questions.
- **Make it work:** look at the running app and the styles. Offer 3 concrete ideas with small pictures or short descriptions. You choose. Then do that one.
- **Check:** no code changes before you choose.
- **EF Center today: no.** Nothing to show.
- **EF Center must show:** 3 ideas next to each other, each with a small picture or a short text. After the change: before and after. **Buttons:** Choose this, More ideas, Keep, Throw away. *(U6, U7)*
- **Screen check:** Preview shows before and after at the same size.

#### 35. Rename something everywhere
- **Today: partly.** The backend has a rename command (`sweeps.run`), but the chat cannot reach it.
- **Make it work:** connect it to the Quick fix route. Show the number of places first, and list the unclear ones (the same word with another meaning).
- **Check:** a rename in 20 files keeps all tests passing.
- **EF Center today: no.** Not connected to the screen.
- **EF Center must show:** "23 places in 9 files", with the unclear ones first. **Buttons:** Rename all, Skip on each line, Keep. *(U6, U7)*
- **Screen check:** The number of changed places in the result equals the number that was confirmed.

#### 36. "Update the packages"
- **Today: no.**
- **Make it work:** list what is outdated in three groups: safe, needs checks, breaking. Update the safe ones, run the checks, and stop at the first problem. Ask before any breaking one. Needs the internet permission (B7).
- **Check:** an update that breaks a test is taken back automatically.
- **EF Center today: no.** Not shown.
- **EF Center must show:** Three groups: safe, needs checks, breaking. Live: "Updated 4 of 11, running your tests". **Buttons:** Update the safe ones, Ask me for each, Allow internet. *(U8, U2, U7)*
- **Screen check:** A package that was taken back is marked, with the test that failed.

#### 37. "Undo the last change"
- **Today: partly.** `/undo` works for a finished feature. The word "undo" during a build only holds tasks.
- **Make it work:** show the last changes with time and name. Undo the chosen one, run the checks, and say if something later depends on it.
- **Check:** works in chat, during a build, and after completion.
- **EF Center today: no.** There is no undo in EF Center.
- **EF Center must show:** The last changes with time, name and files. A preview of what goes back, and what depends on it. **Buttons:** Undo this, Cancel. *(U14, U9)*
- **Screen check:** After the undo, the entry says "undone" and can be done again.

#### 38. Only tests or only documentation
- **Today: no.** It becomes a full project.
- **Make it work:** Quick fix with a limit: may only write test files or documents. If a new test finds a bug, report it and do not change the app.
- **Check:** no app file is changed.
- **EF Center today: no.** As in 10.
- **EF Center must show:** The Quick fix step bar with the limit written on it: "Only tests" or "Only documents". **Buttons:** Keep, Throw away. *(U2, U6, U7)*
- **Screen check:** If a new test finds a bug, it is shown as a finding and not as a failed job.

### E. While EF is working

#### 39. You write a message during architecture or planning
- **Today: no.** A model answers without knowing the state, and nothing changes.
- **Make it work:** M3. Questions get an answer from the real state. Changes are saved and shown: "Saved. I'll use it when the current step ends." If the change makes the current step pointless, offer to restart it.
- **Check:** "use dark mode" sent during architecture appears in the final plan.
- **EF Center today: no.** The message has no effect that can be seen.
- **EF Center must show:** "Saved for the next step: use dark mode", with waiting, used, or not possible. **Buttons:** Use it now and restart this step, Remove. *(U3, U9)*
- **Screen check:** The entry changes to "used" with the step that used it.

#### 40. You change your mind when the plan is ready
- **Today: no.** EF invites you to do it and then cannot.
- **Make it work:** M5 and P1.
- **Check:** changing one feature redoes one feature, and the plan shows what is different.
- **EF Center today: no.** Only a full retry exists.
- **EF Center must show:** "This changes 2 of 8 features and 6 of 39 tasks", with names and cost. Then old and new plan next to each other. **Buttons:** Do it, Cancel. *(U9, U2)*
- **Screen check:** Only the named features show as "being planned".

#### 41. You change your mind during the build
- **Today: no.** The task is held, the change is not made (B5).
- **Make it work:** B5.
- **Check:** "make the buttons blue" during a build leads to blue buttons, and no held tasks are left.
- **EF Center today: partly.** The Board can show "held", but not why or what happens next.
- **EF Center must show:** Your change as a card: which tasks, and when. On the Board those tasks say "Waiting for your change: blue buttons". **Buttons:** Do it now, Remove the change. *(U9, U2)*
- **Screen check:** No task is still held after the change is made.

#### 42. You add a feature during the build
- **Today: partly.** A task is added without checks or links (B6).
- **Make it work:** B6. The running tasks continue while the new feature is planned.
- **Check:** the added feature has checks and is part of the final test.
- **EF Center today: partly.** The new task appears without a sign that it is new.
- **EF Center must show:** The new feature as its own group on the Board: "Being planned", then its tasks. The total goes from 39 to 44 with the reason. **Buttons:** Approve, Later, Remove. *(U5, U2, U9)*
- **Screen check:** The percentage does not fall without an explanation.

#### 43. You type "pause" and continue later
- **Today: no.** The next build may do nothing and say completed (N9).
- **Make it work:** Build 2.
- **Check:** pause at 5 of 39, resume, and 34 remain and run.
- **EF Center today: no.** Pause Build in EF Center does nothing, and the header does not know "paused".
- **EF Center must show:** "Pausing: 2 tasks are finishing", then "Paused at 5 of 39". **Buttons:** Resume, Stop. *(U1, U2)*
- **Screen check:** Pause from chat and from EF Center give the same screen. After Resume no task stays held.

#### 44. You close EF while it is working
- **Today: partly.** Planning continues from its last saved step, and a build asks first.
- **Why:** replies can run twice (S8), and the busy check has gaps (S6).
- **Make it work:** a choice when closing: "Keep working in the background" or "Pause and close". On return, one summary of what happened.
- **Check:** close at each of the 6 steps. Nothing is done twice, nothing is lost.
- **EF Center today: no.** The welcome-back data exists, but no EF Center tab uses it.
- **EF Center must show:** One card: what was finished while you were away, what was open, and what EF did on its own. **Buttons:** Continue, Stay paused. *(U10)*
- **Screen check:** The card shows once, in chat and EF Center, and closes in both.

### F. When something goes wrong

#### 45. The internet drops
- **Today: partly.** "Continue this project" checks the connection. A running step fails.
- **Make it work:** a lost connection is a pause, not a failure. Show "Waiting for internet", check every 30 seconds, and continue by itself. It does not use up retries.
- **Check:** switch the network off for 2 minutes during architecture. It finishes without a click.
- **EF Center today: no.** A stopped connection looks like "Up to date" or a failure.
- **EF Center must show:** "Waiting for internet since 14:02. EF tries again in 20 seconds." The step keeps its place. **Buttons:** Try now, Pause. *(U1, U12)*
- **Screen check:** The status is amber, not red, and the number of attempts does not go up.

#### 46. Out of credit, expired key, or rate limit
- **Today: partly.** A missing key has a clear message. The others mostly look like a general failure.
- **Make it work:** the table in P3. Say which provider, what is wrong, and link to the right page. Wait for a rate limit with a countdown. Offer another connected model.
- **Check:** each of the three shows its own message, and work continues after the fix.
- **EF Center today: partly.** A raw error text.
- **EF Center must show:** Which provider, and which of the three: no credit, wrong key, or limit reached. For a limit, a countdown. **Buttons:** Open Connections, Use another model, Try now. *(U12, U11)*
- **Screen check:** Each of the three has its own text. No key is ever shown.

#### 47. A small or weak model is selected
- **Today: no.** This was last night: one gpt-4o draft had 1 feature where your saved plan has 8.
- **Make it work:** N1 to N4 make small mistakes harmless. Before architecture, compare the model with the project size: "This model is weak for architecture. Recommended: …". For small models, ask for one part at a time (first features, then data, then connections).
- **Check:** the to-do app reaches a plan on the smallest supported model, or EF says beforehand that it will not.
- **EF Center today: partly.** A raw error text after several tries.
- **EF Center must show:** Before the start: "This model is weak for this project. Recommended: …". During: which part is being made, 3 of 9. **Buttons:** Use the recommended one, Continue anyway. *(U11, U2)*
- **Screen check:** The model on screen is the one that is really used, also after EF changed it.

#### 48. The laptop crashes in the middle
- **Today: partly.** Most state is saved.
- **Why:** half-written files, old locks (29 old ready files were found), and no reason shown (S3).
- **Make it work:** S3, S8 and D2. After a crash, check the database and git first, then show what was kept. Run fewer workers after a crash under load.
- **Check:** kill the backend at 10 random moments. Every time, the project opens and continues.
- **EF Center today: no.** Nothing says that something ended unexpectedly.
- **EF Center must show:** "EF ended unexpectedly at 00:54 during architecture. Nothing was lost: 5 features and 12 answers were kept." **Buttons:** Continue, Details. *(U10, U11)*
- **Screen check:** The time and the step match the log.

#### 49. Disk full, or a file is locked
- **Today: no.** `EBUSY` last night ended the build without a message.
- **Make it work:** check free space before starting (N10). For a locked file, wait and retry a few times, then name the file: "index.html is open in another program." Never continue with a half-finished delete.
- **Check:** hold a file open during setup and clean-up. EF names it and continues after it is closed.
- **EF Center today: no.** The failure is only in the log.
- **EF Center must show:** "index.html is open in another program" or "Only 200 MB free. EF needs 1 GB." **Buttons:** Try again, Open folder. *(U12, U11)*
- **Screen check:** The card closes by itself when the problem is gone.

#### 50. Two projects at the same time
- **Today: partly.** Each project has its own state, and workers are limited by free memory.
- **Why:** the busy check only covers the current project (S6), and one project's heavy step can freeze the other (S7).
- **Make it work:** S6 and S7. One shared limit for workers, a fair share for each project, and every message shows its project name.
- **Check:** two builds at once. Each ends with its own files, and closing one window does not stop the other.
- **EF Center today: partly.** All Projects lists them, but with old or guessed states.
- **EF Center must show:** Every project with its true status line. In the header: "1 other project is working". **Buttons:** Open, Pause on each project. *(U1, U2)*
- **Screen check:** Every number and card belongs to the project in the header.

---

## 12. Fixed already, could come back

These are fixed in the code on your disk, but most are not committed or have no test. Each one needs a test before any other work touches the same file.

| # | Problem | Where the fix is | Test to add |
|---|---|---|---|
| L1 | Build clean-up deleted the project folder | `packages/planner/src/phase0/git-repo.ts`, `runtime.ts` | Set up a project, clean up, check that every file is still there |
| L2 | Endless reconnecting | `harnessd/supervisor.ts`, `client.ts`, `index.ts` | No attempts after the plugin is closed |
| L3 | Secret filter broke names | `chat/send-chat.ts` | Names containing `task-`, `risk-`, `desk-sk-` stay as they are |
| L4 | Duplicate names stopped architecture | `architecture-stage.ts` | Two items with the same name are both kept or merged |
| L5 | Messages too large for the connection | the event sender in the backend | A 10 MB list of events arrives in parts |
| L6 | Window newer than the backend (953 failures) | version check | An older backend is replaced once |
| L7 | "Controller is already closed" (6,202 times, last on 12-15) | `client.ts` | Closing a window during a reply logs nothing |

**Rule:** a bug counts as fixed only when a test fails without the fix and passes with it.

---

## 13. How to stop "fix one thing, break another"

Why it keeps happening:

- **254 changed files are not in git.** Nobody can see what last night's fix changed, or take back one part of it.
- **Two AI agents edit the same files** at the same time.
- **Finished files were copied by hand** into the installed app, at 00:28 and 00:42. The source, the copy and the running version can all be different.
- **The tests check parts, not the whole path** that you use.

The rules:

1. **Save the current state first.** Commit everything as "state on 2026-12-22, not reviewed" on the branch `feat/coding-engine`. Nothing is pushed.
2. **One agent per file.** Section 14 says who owns what. The other agent stops during Build 1.
3. **One fix, one commit,** with its test.
4. **One way to install.** One script builds, checks, copies, writes the version, and keeps the previous version for going back. No copying by hand.
5. **The version is visible** in EF Center and in the first log line: commit, build time, "changed files: yes/no".
6. **A test for the whole path** runs before every install: open → answer → plan → build one task → pause → resume → close → open. At each point it also compares EF Center with the backend. It uses a fake model with recorded answers, so it costs nothing.
7. **A bad-model test.** The fake model returns wrong shapes, invented names, empty replies and cut-off text at each step. EF must never erase answers, delete files, or stop without a message.

Rule 7 would have caught most of last night.

---

## 14. Order of work

Two phases with a gate between them. **All bugs first, then all situations.** Every step includes its screen work, listed in section 20.

### Phase 1: every bug

| Step | What | Waits for | You |
|---|---|---|---|
| 0 | Commit the current state (D4), stop the other agent | your OK | OK |
| 1 | **Build 1, architecture:** N1 to N7 | 0 | |
| 2 | Repair todo2 (section 4) | your OK | OK |
| 3 | | 1, 2 | **Test Build 1** |
| 4 | **Build 2, safe build start:** N8 to N11, which includes D1 | 1 | |
| 5 | | 4 | **Test Build 2** |
| 6 | Tests for the bugs that are already fixed: L1 to L7, S1, P7 | 0 | |
| 7 | Whole-path test and bad-model test (section 13) | 1 | |
| 8 | One install script and a visible version: S4 | 1 | |
| 9 | **Build 3, start and stay alive:** S2, S3, S5, S6, S7, S8, S9 | 4 | **Test Build 3** |
| 10 | **Build 4, planning:** P1, P2, P3, P4, P5, P6, P8, P9 | 1, 9 | **Test Build 4** |
| 11 | **Build 5, coding, data and true chat replies:** B5, B6, B7, B8, B9, D2, D3, M3, M7, and M1a | 4, 10 | **Test Build 5** |
| 12 | The 65 tests that already failed, and every line of section 18 | 9, 10, 11 | |
| 13 | The rest of the wrong data in EF Center: Office, Reef and the system tabs (section 20) | 9 | |
| 14 | **Bug gate** | 0 to 13 | **Your OK** |

Notes:
- Steps 4, 6, 7 and 8 can start while you test Build 1.
- **M1 is split.** M1a is the bug: "hi" must never open a card, and a failed sorting call must ask you instead of assuming a new app. M1b is the new front desk and belongs to Phase 2.
- **B6 in Phase 1:** a feature added during a build is saved and planned with real checks before it runs. The full Feature route follows in step 16.
- **M7 in Phase 1:** the whole message is kept and used. Nothing is cut without telling you.

### The bug gate

Phase 2 may not start until all of these are true:

- [ ] Every bug in list A of section 19 is ticked, with its test and commit.
- [ ] No test in the project fails. A test that is wrong is corrected or removed, with the reason written down.
- [ ] The whole-path test passes 20 times in a row.
- [ ] The bad-model test passes at every step: no erased answers, no deleted files, no silent stop.
- [ ] The backend is killed at 10 random moments. The project opens and continues every time.
- [ ] One normal day of use gives none of the errors in section 18.
- [ ] EF Center shows the same state as the backend at every step of a recorded run.
- [ ] UI-A1 to A12, UI-B1 to B13, UI-C1 to C4, UI-D1 and UI-D2 are done. No tab shows an invented value.
- [ ] The first nine states of the status line in section 20 are right, each with a test.
- [ ] You tested Builds 1 to 5 and said they are fine.

### Phase 2: all 50 situations, to the fullest

| Step | What | Situations finished in this step |
|---|---|---|
| 14b | The screen parts that all situations share: the work state, U1 to U16, the new layout and all controls (section 20) | none yet |
| 15 | Front desk, and the Talk, Look and Quick fix routes: M1b, M2 | 3, 10, 11, 12, 30, 31, 32, 34, 35, 36, 37, 38 |
| 16 | Feature route, new work on a finished app, plan changes: M2, M4, M5 | 7, 9, 24, 40, 42 |
| 17 | Your documents, long text and pictures: M6, M8 | 4, 5, 6, 13, 14, 33 |
| 18 | Situations with their own extra work, described in section 11 | 1, 2, 8, 15, 16, 17, 25, 27 |
| 19 | Continuing, interruptions and outside problems. Phase 1 fixes the bugs behind these. This step brings each one to all eight points. | 18, 19, 20, 21, 22, 23, 26, 28, 29, 39, 41, 43, 44, 45, 46, 47, 48, 49, 50 |
| 20 | **Situation gate:** list B of section 19 is fully ticked, 50 of 50, in the backend **and** on the screen. List C is ticked too. | all |
| 21 | **Your final test:** pick any 10 situations yourself, in your own words | |

After each step, all situations finished earlier are tested again. If one breaks, it is repaired before anything new starts.

### Files only one agent may edit at a time

| File | Steps |
|---|---|
| `apps/daemon/src/bootstrap/daemon-server.ts` | 4, 9, 11, 15, 16 |
| `apps/daemon/src/pipeline/pipeline-orchestrator*.ts` | 1, 10, 16 |
| `apps/daemon/src/execution/build-coordinator*.ts` | 4, 9, 11 |
| `apps/daemon/src/steering/steering-handler.ts` | 4, 11 |
| `packages/planner/src/system-arch/synthesizer.ts` | 1, 10 |
| `apps/opencode-plugin/src/server/project-place-flow.ts` | 11, 15, 17 |
| `apps/renderer/src/shell/daemon-store.ts` | 1, 4, 9, 10, 14b |
| `apps/renderer/src/shell/shell.ts` | 4, 11, 14b |
| `apps/renderer/src/dashboard/DashboardShell.tsx` | 1, 9, 11, 14b |

New features go into new files, so that these stay small.

---

## 15. Tests, build and rollback

**While working** (one file at a time, because the laptop crashes under load):

```powershell
pnpm test:file packages/planner/tests/system-arch/patch-repair.system.test.ts
```

```powershell
pnpm test:changed
```

**New test files**

| File | Covers |
|---|---|
| `packages/planner/tests/system-arch/repair-reply-shapes.test.ts` | N1, N2 |
| `packages/planner/tests/system-arch/requirement-aliases.test.ts` | N3 |
| `packages/planner/tests/fixtures/todo2-2026-12-22/` | The real failed draft, without private text |
| `apps/daemon/src/pipeline/__tests__/reopen-rules.test.ts` | N5, N6 |
| `apps/daemon/src/resume/__tests__/continuation-analyzer.test.ts` (exists) | N7 |
| `apps/daemon/src/execution/__tests__/build-preflight.test.ts` | N8, N10 |
| `apps/daemon/src/steering/__tests__/pause-resume.test.ts` | N9 |
| `packages/planner/tests/phase0/never-delete-workspace.test.ts` | N11, L1 |
| `tests/e2e/fifty-situations/` | One folder per situation |

There were 65 tests already failing at the last full run. Write that list down before Build 1, so that new failures are visible.

**Build**

```powershell
npx tsc -b
```

```powershell
pnpm --filter @ef-harness/daemon bundle
```

```powershell
pnpm --filter @ef-harness/opencode-plugin build
```

**Install.** The desktop app uses its own copies in `%LOCALAPPDATA%\Programs\com.efharness.desktop\resources\`:
- `harnessd\app\harnessd-main.js`
- `plugins\ef-harness\dist\ef-harness.plugin.js`
- the check file `integrity-manifest.json`

For every build: close EF, save the current files with their date, copy the new ones, update the check file, start EF, and compare the version. A full installer is made once after step 8, and again after each gate.

**Going back:** close EF and copy the saved files back. Your projects are not touched by this.

---

## 16. Decisions for you

| # | Question | My recommendation |
|---|---|---|
| 1 | May I commit the 254 changed files as they are, on your computer only? | **Yes.** It is the only protection for last night's fixes. |
| 2 | May EF switch to a stronger model by itself after the same failure twice? | **Ask the first time, then remember.** It can cost more. |
| 3 | May the old copy of EF in the outer folder be renamed, so it cannot start? | **Yes.** Rename, do not delete. |
| 4 | Repair todo2 from the 23:57 backup? | **Yes.** It has the plan and your answers. |
| 5 | Should a small fix change your files directly, or show the change first? | **Show first,** with "always keep small fixes" as a setting. |
| 6 | May EF read your project's files without asking? | **Ask once per project.** Reading only, and never `.env` or keys. |
| 7 | May EF Center open by itself when something needs you? | **No.** Show a number on its button and one line in chat. |

Only decisions 1 and 4 are needed to begin.

---

## 17. What I did not check

- I did not run the app or start any build. Only N1 was reproduced, in a script outside the project.
- **N9** (stuck pause and false "completed") comes from reading the code. The final check of a build may catch some cases.
- **S2** (silent start) and the restarts from 00:52 to 00:55 have no known cause. The other agent may have caused the restarts by replacing files.
- **Why "hi" opened the card:** the failed 67 ms call fits, but I did not find its log line.
- **The raw replies of the model were not saved.** My reproduction gives exactly the same message and count as your screenshot, so the wrapped reply is very likely, but not proven.
- **What was in `todo2`** before the deletion, beyond EF's own files.
- Projects in Python, Java, Unity and other languages. EF's starter files are for web projects.
- Mac and Linux.
- The ratings in section 11, for the backend and for EF Center, have not been tested live. Phase 2 does that, one by one.

---

## 18. Error list from the logs

From 2026-12-01 to 12-22.

| Times | Message | Part | Last seen | Fix |
|---|---|---|---|---|
| 6,202 | Controller is already closed | Window events | 12-15 | L7 |
| 3,127 | Status step did not answer within 3000 ms | Status | 12-22 | S7 |
| 1,819 | harnessd client is closed | Connection | 12-22 00:45 | S1 |
| 953 | method not found: connections.catalog | Versions | 12-17 | S4 |
| 69 | planning-stage.workspace_head.failed | Git in planning | not noted | N10 |
| 42 | Task author used its fallback | Planning | not noted | P3, P6 |
| 32 | Feature model did not pass its checks | Planning | not noted | P5 |
| 11 | Duplicate node id rule:M… | Planning | 12-06 | P4 |
| 10 | Architecture rejected (4 of them `skeleton.ok`) | Architecture | 12-22 00:57 | N1-N5 |
| 6 | Empty reply from the model | Planning | 12-15 | P6 |
| 5 | Database is read-only | Database | 12-03 | D3 |
| 5 | user_version 4 is outside the supported range | Old copy | 12-15 | S4 |
| 4 | Screen route must start with `/` | Planning | 12-15 | P5 |
| 3 | UNIQUE constraint failed: names | Architecture | 12-15 | P4, L4 |
| 3 | Start without an answer | Start | 12-22 00:52 | S2 |
| 2 | No sandbox that can block the internet | Build start | 12-21 23:59 | B7 |
| 2 | No persisted project state found | Opening | 12-15 | 27 |
| 2 | CHECK constraint failed: json_valid | Database | 12-17 | P2, D3: find the writer |
| 1 | EBUSY … rmdir todo2 | Build setup | 12-22 00:00 | N8, N11 |
| 1 | Refusing to initialize … not an empty folder | Build start | 12-02 | N10 |
| 1 | Model connection ended ("terminated") | Provider | 12-02 | P3 |

---

## 19. Checklists: every bug and every situation

Whoever does the work fills these in. ☐ becomes ☑ only with a test name and a commit next to it.

### List A: every bug (Phase 1)

48 problems and 3 clean-up lines (T65, E18, C12). All must be ticked before Phase 2 starts.

| Done | Nr | Bug | Step | Test | Commit |
|---|---|---|---|---|---|
| ☐ | N1 | A small correction must never replace the whole design | 1 | | |
| ☐ | N2 | Fix trivial shape mistakes in code, not with the model | 1 | | |
| ☐ | N3 | Give requirements short names the model can copy | 1 | | |
| ☐ | N4 | Repair until it stops improving, not exactly twice | 1 | | |
| ☐ | N5 | A model mistake must never become a question to you | 1 | | |
| ☐ | N6 | Never erase an answer you gave | 1 | | |
| ☐ | N7 | "Continue" must not redesign a finished architecture | 1 | | |
| ☐ | N8 | A build that fails must say so | 4 | | |
| ☐ | N9 | "Pause" in chat must not lock the project forever | 4 | | |
| ☐ | N10 | Check everything before saying "started" | 4 | | |
| ☐ | N11 | EF can never delete your project folder | 4 | | |
| ☐ | S1 | Endless reconnecting: "harnessd client is closed" | 6 | | |
| ☐ | S2 | The backend starts but never answers | 9 | | |
| ☐ | S3 | The backend stops and nobody knows why | 9 | | |
| ☐ | S4 | Two copies of EF use the same data | 8 | | |
| ☐ | S5 | One small hidden error stops the whole backend | 9 | | |
| ☐ | S6 | EF may shut down while it is working | 9 | | |
| ☐ | S7 | EF freezes for seconds, so status calls time out | 9 | | |
| ☐ | S8 | After a crash, old work starts several times at once | 9 | | |
| ☐ | S9 | Saving a key fails after a reboot | 9 | | |
| ☐ | P1 | One changed answer throws away all planning work | 10 | | |
| ☐ | P2 | Far too many requirements for a small app | 10 | | |
| ☐ | P3 | The same model fails the same way four times | 10 | | |
| ☐ | P4 | Planning stops on duplicate names | 10 | | |
| ☐ | P5 | One feature's mistake stops the whole plan | 10 | | |
| ☐ | P6 | A model returns nothing | 10 | | |
| ☐ | P7 | The secret filter damaged project data | 6 | | |
| ☐ | P8 | Failure records are empty | 10 | | |
| ☐ | P9 | Answers that contradict each other are found too late | 10 | | |
| ☐ | B5 | A change during a build is noted but never made | 11 | | |
| ☐ | B6 | "Add a feature" during a build creates a poor task | 11 | | |
| ☐ | B7 | The internet question comes too late, as a command | 11 | | |
| ☐ | B8 | The coding tool is older than EF requires | 11 | | |
| ☐ | B9 | A task that fails has no way forward | 11 | | |
| ☐ | D1 | Deleting folders | 4 | | |
| ☐ | D2 | Backups are not complete | 11 | | |
| ☐ | D3 | The database cannot be written | 11 | | |
| ☐ | D4 | Your code changes to EF are not saved in git | 0 | | |
| ☐ | M1a | Bug half of M1: "hi" opens a card, and a failed sorting call counts as a new app | 11 | | |
| ☐ | M3 | The chat must know the real state | 11 | | |
| ☐ | M7 | Long messages are cut without telling you | 11 | | |
| ☐ | L1 | Build clean-up deleted the project folder (keep it fixed) | 6 | | |
| ☐ | L2 | Endless reconnecting (keep it fixed) | 6 | | |
| ☐ | L3 | Secret filter broke names (keep it fixed) | 6 | | |
| ☐ | L4 | Duplicate names stopped architecture (keep it fixed) | 6 | | |
| ☐ | L5 | Messages too large for the connection (keep it fixed) | 6 | | |
| ☐ | L6 | Window newer than the backend (953 failures) (keep it fixed) | 6 | | |
| ☐ | L7 | "Controller is already closed" (6,202 times, last on 12-15) (keep it fixed) | 6 | | |
| ☐ | T65 | The 65 tests that already failed | 12 | | |
| ☐ | E18 | Every line of the error list in section 18 | 12 | | |
| ☐ | C12 | EF Center: UI-A1 to A12, UI-B1 to B13, UI-C1 to C4, UI-D1, UI-D2 (steps in section 20) | 1 to 13 | | |

**New bugs found on the way** (add a line for each, starting with X1):

| Done | Nr | Bug | Found when | Test | Commit |
|---|---|---|---|---|---|
| ☐ | X1 | | | | |

### New abilities the situations need (Phase 2)

| Done | Nr | What | Step | Test | Commit |
|---|---|---|---|---|---|
| ☐ | M1b | The rest of M1: a "front desk" that decides by request *and* project state | 15 | | |
| ☐ | M2 | Five routes instead of one | 15, 16 | | |
| ☐ | M4 | New work after the app is finished | 16 | | |
| ☐ | M5 | Changes to a finished plan | 16 | | |
| ☐ | M6 | Your own documents are not read | 17 | | |
| ☐ | M8 | Pictures are not looked at | 17 | | |

### List B: every situation (Phase 2)

"8 of 8" means all eight points from section 11 are true. Anything less is not done.

| Done | Nr | Situation | Backend today | Screen today | Step | Points | Automatic test | Screen pictures | Real run | You |
|---|---|---|---|---|---|---|---|---|---|---|
| ☐ | 1 | Empty folder, clear idea | Partly | Partly | 18 | /8 | | | | |
| ☐ | 2 | Empty folder, one vague sentence | Partly | Partly | 18 | /8 | | | | |
| ☐ | 3 | You only say "hi" | No | No | 15 | /8 | | | | |
| ☐ | 4 | You paste a very long specification | No | No | 17 | /8 | | | | |
| ☐ | 5 | You have an architecture file, no code | No | No | 17 | /8 | | | | |
| ☐ | 6 | You have only a README or a list of ideas | No | No | 17 | /8 | | | | |
| ☐ | 7 | You want a plan only, no code | Partly | Partly | 16 | /8 | | | | |
| ☐ | 8 | "You decide everything" | Yes | Partly | 18 | /8 | | | | |
| ☐ | 9 | You want a new feature in it | Partly | Partly | 16 | /8 | | | | |
| ☐ | 10 | You want one small fix | No | No | 15 | /8 | | | | |
| ☐ | 11 | "Something is broken, find it" | No | No | 15 | /8 | | | | |
| ☐ | 12 | You only ask how something works | No | No | 15 | /8 | | | | |
| ☐ | 13 | It has its own architecture file | No | No | 17 | /8 | | | | |
| ☐ | 14 | The architecture file and the code disagree | No | No | 17 | /8 | | | | |
| ☐ | 15 | Code, but no git | Partly | No | 18 | /8 | | | | |
| ☐ | 16 | Git with unsaved (uncommitted) changes | Partly | No | 18 | /8 | | | | |
| ☐ | 17 | Very big, or several projects in one folder | Partly | No | 18 | /8 | | | | |
| ☐ | 18 | Questions half answered | Yes | No | 19 | /8 | | | | |
| ☐ | 19 | Architecture done, plan not done | Partly | Partly | 19 | /8 | | | | |
| ☐ | 20 | Architecture half done or failed | No | Partly | 19 | /8 | | | | |
| ☐ | 21 | Plan done, never built (todo2) | Partly | Partly | 19 | /8 | | | | |
| ☐ | 22 | Build half done | Partly | Partly | 19 | /8 | | | | |
| ☐ | 23 | Build ended, some features failed | Partly | Partly | 19 | /8 | | | | |
| ☐ | 24 | App finished, you want more | No | No | 16 | /8 | | | | |
| ☐ | 25 | You changed the code by hand in between | Partly | No | 18 | /8 | | | | |
| ☐ | 26 | You deleted or moved EF's plan files | No | No | 19 | /8 | | | | |
| ☐ | 27 | You moved, renamed or deleted the folder | Partly | No | 18 | /8 | | | | |
| ☐ | 28 | Same project open in two windows | Partly | Partly | 19 | /8 | | | | |
| ☐ | 29 | Project made by an older EF | Partly | No | 19 | /8 | | | | |
| ☐ | 30 | "The save button does nothing, fix it" | No | No | 15 | /8 | | | | |
| ☐ | 31 | "Just a few fixes" (a list) | No | No | 15 | /8 | | | | |
| ☐ | 32 | You paste an error message | No | No | 15 | /8 | | | | |
| ☐ | 33 | You send a screenshot of a bug | No | No | 17 | /8 | | | | |
| ☐ | 34 | "Make it look better" | No | No | 15 | /8 | | | | |
| ☐ | 35 | Rename something everywhere | Partly | No | 15 | /8 | | | | |
| ☐ | 36 | "Update the packages" | No | No | 15 | /8 | | | | |
| ☐ | 37 | "Undo the last change" | Partly | No | 15 | /8 | | | | |
| ☐ | 38 | Only tests or only documentation | No | No | 15 | /8 | | | | |
| ☐ | 39 | You write a message during architecture or planning | No | No | 19 | /8 | | | | |
| ☐ | 40 | You change your mind when the plan is ready | No | No | 16 | /8 | | | | |
| ☐ | 41 | You change your mind during the build | No | Partly | 19 | /8 | | | | |
| ☐ | 42 | You add a feature during the build | Partly | Partly | 16 | /8 | | | | |
| ☐ | 43 | You type "pause" and continue later | No | No | 19 | /8 | | | | |
| ☐ | 44 | You close EF while it is working | Partly | No | 19 | /8 | | | | |
| ☐ | 45 | The internet drops | Partly | No | 19 | /8 | | | | |
| ☐ | 46 | Out of credit, expired key, or rate limit | Partly | Partly | 19 | /8 | | | | |
| ☐ | 47 | A small or weak model is selected | No | Partly | 19 | /8 | | | | |
| ☐ | 48 | The laptop crashes in the middle | Partly | No | 19 | /8 | | | | |
| ☐ | 49 | Disk full, or a file is locked | No | No | 19 | /8 | | | | |
| ☐ | 50 | Two projects at the same time | Partly | Partly | 19 | /8 | | | | |

---

## 20. EF Center for the 50 situations

### The rule

**A situation is not done until EF Center shows it correctly while it happens.** The screen is built and looked at along the way, in the same step as the backend work. It is never left for the end.

Names: items from `EF_CENTER_PLAN.md` are written here as **UI-A1**, **UI-C4** and so on, because both plans use names such as B5 and D1. **U1 to U16** are the new shared screen parts below.

### What is missing today

Rated from the code: EF Center shows **0 of the 50 situations fully, 16 partly and 34 not at all or wrongly.**

| What happens | What EF Center does today | Where |
|---|---|---|
| Anything that is not running and not a rejected plan | Green "Up to date". Also when paused, disconnected, waiting for you, or after a failed build | `DashboardShell.tsx:114-128`, UI-A6 |
| EF waits for your answer | No tab shows the question | No file in `dashboard/` uses the question data |
| You come back to a half-done project | Nothing | The `welcomeBack` data is sent, but no tab uses it |
| You ask for a change during a build | Nothing explains it | The `steering` data is sent, but no tab uses it |
| The project folder is gone | Nothing | `folderMissing` is sent, but no tab uses it |
| A small fix, a question about code, finding problems | Nothing | EF Center only knows questions, plan and build |
| Something new in a finished project | Nothing | There is one work item per project |

There are older, finished screens for some of this that EF Center does not use: `apps/renderer/src/cockpit/welcome-back`, `inbox`, `stop-card`, `inspector` and `health`. Look at these first, before writing new ones.

### One true status, made by the backend

Chat and EF Center each work out the status themselves today, so they can disagree. In your screenshot the badge said "Building" while chat said "Architecture".

1. The backend makes one **work state** for each piece of work: route, title, step, steps in total, what it waits for, last problem, and which buttons are allowed.
2. Chat, EF Center and All Projects only display it. None of them works out its own version.
3. It is saved, so it is the same after a restart.
4. It is sent as a whole on opening (`work.snapshot`) and after every change (`work.updated`), through the single update path of UI-A1.
5. Only buttons that the backend allows can be pressed. The others are off and say why.

**Files:** new `packages/shared-contracts/src/packets/work-state.ts`, new `apps/daemon/src/work/work-state.ts`, `daemon-server.ts`, `apps/renderer/src/shell/daemon-store.ts`, `apps/renderer/src/shell/run-status.ts` (from UI-A6), `apps/opencode-plugin/src/gui/view-model.ts`.

### The status line: 16 states

UI-A6 has the first nine. The 50 situations need seven more.

| State | Example text | Colour | Main button |
|---|---|---|---|
| Not started | "No work yet. Tell EF what you want." | grey | none |
| Running | "Building: 12 of 39 tasks" | blue | Pause |
| Needs you | "Waiting for your answer" | amber | Answer |
| Plan ready | "Plan ready to review" | amber | Review |
| Paused | "Paused at 5 of 39" | amber | Resume |
| Stopped | "Stopped by you" | grey | Continue |
| Failed | "Planning stopped: 2 problems" | red | What to do |
| Complete | "Finished and checked" | green | Open the app |
| Offline | "EF is reconnecting" | grey | Try now |
| **Starting** | "Opening databases" | blue | none |
| **Looking** | "Reading 6 files to answer you" | blue | Stop |
| **Pausing** | "2 tasks are finishing" | amber | none |
| **Waiting outside** | "Waiting for internet" | amber | Try now |
| **Change ready** | "The fix is ready. Look at it." | amber | Review |
| **Partly done** | "6 of 8 features work" | amber | See the 2 |
| **Plan only** | "Plan finished. No code planned." | green | Build it |

Rules:
- Green is only for finished **and** checked work.
- The colour always has a word next to it.
- A state that is not in this table shows "Unknown state" and fails a test. It never becomes green.
- If work continues while something waits for you, both are shown: "Building · 1 waiting for you".

### Each route has its own step bar

Today there is one bar for a full project. A small fix must not look like a project with seven empty steps.

| Route | Steps |
|---|---|
| Talk | No bar |
| Look | Understand → Read → Check → Answer |
| Quick fix | Understand → Find → Change → Test → Your OK |
| Feature | Understand → Read → Questions → Plan → Build → Test → Your OK |
| Full | Questions → Spec → Research → Architecture → Plan → Build → Check → Ready |

### The 16 shared screen parts

Each part is built once and used in many situations. All new files go in `apps/renderer/src/dashboard/work/`.

| Nr | Part | What it shows | Used in | File |
|---|---|---|---|---|
| U1 | Status line | One of the 16 states, on every tab | 1, 3, 7, 18, 21, 24, 28, 43, 45, 50 and always in the header | `StatusLine.tsx` |
| U2 | Live steps | The step bar and the current step as a sentence | 1, 4, 7, 9, 10, 11, 12, 17, 19, 20, 22, 24, 29, 30, 36, 38, 40, 41, 42, 43, 47, 50 | `StepBar.tsx` |
| U3 | Question card | One question, a recommended answer, the saved answers | 1, 2, 6, 8, 14, 18, 39 | `QuestionCard.tsx` |
| U4 | Folder card | What EF found: code, git, documents, unsaved files, several projects | 5, 13, 15, 16, 17 | `FolderCard.tsx` |
| U5 | "I understood" card | The request in one sentence, and the route | 2, 9, 10, 30, 32, 33, 42 | `UnderstoodCard.tsx` |
| U6 | Findings | Problem, place, how sure, size of the fix | 11, 12, 32, 34, 35, 38 | `Findings.tsx` |
| U7 | Change review | Changed files, old and new, test results, Keep or Throw away | 9, 10, 16, 25, 30, 31, 32, 33, 34, 35, 36, 38 | `ChangeReview.tsx` |
| U8 | Checklist | Several small jobs, each with its own result | 31, 36 | `WorkChecklist.tsx` |
| U9 | Effect card | What a change affects, and the cost, before it happens | 8, 9, 37, 39, 40, 41, 42 | `EffectCard.tsx` |
| U10 | Welcome back | What was kept, what was open, the next step | 19, 20, 21, 22, 25, 26, 27, 44, 48 | `WelcomeBack.tsx` |
| U11 | Problem card | UI-C4: what happened, what was kept, one main button | 20, 21, 23, 27, 28, 29, 46, 47, 48, 49 | `ErrorCard.tsx` of UI-C4 |
| U12 | Waiting card | What EF waits for, since when, the next try | 45, 46, 49 | `WaitingCard.tsx` |
| U13 | Result card | What works, what does not, what you can do now | 7, 23 | `ResultCard.tsx` |
| U14 | History and undo | Every piece of work, with undo | 24, 26, 37 | `WorkHistory.tsx` |
| U15 | Your documents | Which files were used, and what was taken from them | 4, 5, 6, 13, 14 | `DocumentsUsed.tsx` |
| U16 | Empty tab text | Why a tab is empty, and what to do instead | Every tab without data | `EmptyTab.tsx` |

### How it looks

The values are examples. This is the Now page from UI-C1, with other parts in it.

**Quick fix, ready for your OK (situation 30)**

```text
┌──────────────────────────────────────────────────────────────┐
│ todo2 · Quick fix · The fix is ready. Look at it.            │
│ Understand ✓ → Find ✓ → Change ✓ → Test ✓ → Your OK ●        │
├──────────────────────────────────────────────────────────────┤
│ I understood: the Save button on the task page does nothing  │
│ Cause: the button calls a function that was renamed          │
├──────────────────────────────────────────────────────────────┤
│ 2 files changed      TaskForm.tsx  +3 -1    [See the change] │
│ New test: failed before the fix, passes now                  │
│ Your other tests: 41 of 41 pass                              │
│ [Keep]   [Change something]   [Throw away]                   │
└──────────────────────────────────────────────────────────────┘
```

**Find what is broken (situation 11)**

```text
┌──────────────────────────────────────────────────────────────┐
│ shop · Looking · 3 problems found                            │
│ Understand ✓ → Read ✓ → Check ✓ → Answer ●                   │
├──────────────────────────────────────────────────────────────┤
│ 1  Total is wrong with a discount    cart.ts:88              │
│    Sure · small fix                  [Fix this] [Open file]  │
│ 2  Login page is empty on a phone    login.css:14            │
│    Likely · small fix                [Fix this] [Open file]  │
│ 3  Orders load slowly                orders.ts:40            │
│    Not sure · bigger change          [Fix this] [Open file]  │
│ Nothing was changed.                                         │
└──────────────────────────────────────────────────────────────┘
```

**Coming back after a crash (situation 48)**

```text
┌──────────────────────────────────────────────────────────────┐
│ todo2 · EF ended unexpectedly at 00:54 during architecture   │
├──────────────────────────────────────────────────────────────┤
│ Kept:  12 answers · 5 of 8 feature plans · the design        │
│ Open:  3 feature plans                                       │
│ Nothing was lost.             [Continue]  [Details]          │
└──────────────────────────────────────────────────────────────┘
```

### What each group of tabs shows per route

| Group | Talk and Look | Quick fix | Feature | Full |
|---|---|---|---|---|
| **Now** | U1, U2, U6 | U1, U2, U5, U7 | U1, U2, U3, U9, U7 | U1, U2, U3, U10, U13 |
| **Plan** | Not changed | "Not needed for a small fix" | Only the new feature, inside the whole plan | Everything |
| **Build** | Not changed | The one worker and its steps | Tasks of this feature first, the others below | Everything |
| **Result** | Not changed | Preview before and after | Preview, merge check | Preview, Ship, Combination |
| **System** | Same for all | Same for all | Same for all | Same for all |

### What belongs in chat and what in EF Center

1. **Chat** is for talking, short answers and questions. **EF Center** is for watching, comparing and choosing.
2. A question or an approval appears in **both**. Answering in one closes it in the other within 2 seconds.
3. The words are the same in both. They come from one shared text (UI-C2).
4. Long lists, changes and plans open in EF Center. Chat gets one line and a link.
5. EF Center never opens by itself. A number on its button shows that something waits for you (decision 7).

### Look at the screen along the way

Do this in **every** step of section 14, for bugs and for situations:

1. Build a throwaway copy of the app. The owner's own profile and projects are not used.
2. Start it from the terminal panel, not from the agent's own shell. Otherwise its new files land in a private place.
3. Go through the situation in the browser, with the fake model.
4. Take a picture at each step: start, in the middle, waiting for you, failed, finished.
5. Compare each picture with "EF Center must show" and with the state saved in the backend.
6. Check it at 400 and 1280 px, in light and dark.
7. Close and open the window in the middle. The screen must look the same.
8. Watch it for a full minute while work runs: no flicker, no jump back to the top, no old state, no lost selection.
9. Save the pictures in `tests/e2e/fifty-situations/<number>/`. Put the result in list B.

If the backend is right and the screen is wrong, the step is **not** done.

### Which screen work goes with which step

This follows the order inside `EF_CENTER_PLAN.md` section 12, so nothing is built before the part it needs.

| Step of section 14 | Screen work in the same step | What you see when you test it |
|---|---|---|
| 1 and 3, Build 1 | UI-A6, UI-A8, UI-B5, UI-B13 | A failed design says so. "Up to date" is gone. The real model is shown. |
| 4 and 5, Build 2 | UI-A2, UI-B4, UI-B6, UI-B10, UI-D1 | Pause and Resume work. A failed start is visible. No false green. |
| 9, Build 3 | UI-A1, UI-A3, UI-A4, UI-A5, UI-A10, UI-A11 | The Board moves live. After a lost connection the page comes back by itself. |
| 10, Build 4 | UI-A7, UI-A9, UI-C2, UI-C3 | Live planning steps, saved history, and rejected answers are marked. |
| 11, Build 5 | UI-B3, UI-C1, UI-C4, UI-D2 | The Now page, clear errors, and every button says what happened. |
| 13 | UI-A12, UI-B1, UI-B2, UI-B7, UI-B8, UI-B9, UI-B11, UI-B12 | Office, Reef and the system tabs show only real data. |
| 14b | UI-C5, UI-D3, UI-E1 to UI-E4, the work state, U1 to U16 | The new layout, all controls, and all shared parts with example data. |
| 15 to 19 | The "EF Center must show" text of each situation in that step | Each situation, live. |

### Checklist C: screen parts

| Done | Nr | Part | Step | Test | Commit |
|---|---|---|---|---|---|
| ☐ | W1 | Work state from the backend, used by chat and EF Center | 14b | | |
| ☐ | U1 | Status line | 14b | | |
| ☐ | U2 | Live steps | 14b | | |
| ☐ | U3 | Question card | 14b | | |
| ☐ | U4 | Folder card | 14b | | |
| ☐ | U5 | "I understood" card | 14b | | |
| ☐ | U6 | Findings | 14b | | |
| ☐ | U7 | Change review | 14b | | |
| ☐ | U8 | Checklist | 14b | | |
| ☐ | U9 | Effect card | 14b | | |
| ☐ | U10 | Welcome back | 14b | | |
| ☐ | U11 | Problem card | 14b | | |
| ☐ | U12 | Waiting card | 14b | | |
| ☐ | U13 | Result card | 14b | | |
| ☐ | U14 | History and undo | 14b | | |
| ☐ | U15 | Your documents | 14b | | |
| ☐ | U16 | Empty tab text | 14b | | |
