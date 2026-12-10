# Owner test checklist: fix wave 2026-12-10

Everything is built (dist, renderer bundle, daemon bundle, plugin). Nothing is committed.
The backup of the tree before this wave is at `C:\Users\Ayush\Desktop\ef harness\wip-backup-2026-12-10\`.

## Before you start
1. Close every EF window. In Task Manager, make sure no `harnessd`, `electron` or `ef-cli-dev` from EF is left.
2. Start EF the way you normally do (`ef`).
3. Use a **new, empty folder** for the planning test, so the old Swipe Shop data doesn't mix in.

## A. Start and connect (BUG-001..006)
- [ ] The app connects within about 20 s. It doesn't hang on "Starting EF Harness…".
- [ ] Close the app and reopen it quickly. It connects again, with no "pipe in use" error, and Task Manager shows exactly **one** harnessd.
- [ ] Leave it idle for 5 min. It doesn't fall back to "Starting EF Harness…".

## B. Discovery (BUG-030/034, WP2)
- [ ] Type your app idea as the **first** message. You get a real answer (not "couldn't check…").
- [ ] The questions match your idea, and no question from another chat appears.
- [ ] Open a second chat in the same folder. It doesn't show the first chat's answers.
- [ ] The Q&A panel shows each answer under the right question, and no answer reads "Choice 1".
- [ ] A message like "read docs/x.md and do it" is **not** taken as the product idea.

## C. Visibility during architecture and planning (your main complaint)
- [ ] In the Reasoning block, during **architecture**, you see live thinking text plus step lines (for example "Designing the data model…").
- [ ] During **planning**, you see lines like "Planning feature 3 of 9", "Writing task 12 of 70", "Wrote ARCHITECTURE.md".
- [ ] Long silent stretches show "drafting… ~N tokens" instead of nothing.
- [ ] No raw JSON (`{"...":`) shows up in the Thinking text.
- [ ] When the architecture is done, the **Canvas opens by itself once** and shows the diagram as pictures with labels on the boxes.

## D. Stalls and Retry (BUG-012/014, C3)
- [ ] If something stalls or fails, the header says **"Planning stopped · Retry"** (never jumps back to "Discovering"), and a **Retry** card appears in the chat, exactly once.
- [ ] Press Retry: it resumes and doesn't start discovery again.
- [ ] Restart the app while it's stopped: it still says "Planning stopped · Retry".
- [ ] If the plan is incomplete, the message lists what's missing in plain words (for example "Missing: the onboarding profile contract. Press Retry…").

## E. Plan files and score (spec 16)
After planning finishes, open the project folder:
- [ ] `ARCHITECTURE.md` starts with the overview, users, journeys and "Not in scope", and contains no internal ids.
- [ ] `schema.sql` exists; `docs/api.md` and `docs/data-model.md` exist; there's one file per task in `tasks/NNN-*.md`; `DECISIONS.md` is grouped by topic; no file is over 500 lines.
- [ ] Run the scorecard on it (replace the path):

```powershell
node --import tsx scripts/plan-score.mjs "<plans folder>" "<folder that holds state.db>"
```

Give it the project's plan folder (the folder with `ARCHITECTURE.md`) and the folder holding that project's `state.db`. Copy that db folder somewhere else first; never point the scorecard inside `EFHarness-dev`. **The target is 8/10 or higher.** Send me the output; any FAIL line names exactly what to fix.

## F. Cost note
- [ ] Note the $ shown at the end of the run. The audit prompt in `docs/handoff/18-token-cost-audit-prompt.md` uses these logs.
- The second-model review is **off** (no extra cost). To try it, set `EF_HARNESS_LIMITS_JSON={"planning":{"secondModelReview":true}}` before starting.

## Start time
- The backend starts from the normal build (about 5.5 s to answer). The single-file bundle is now opt-in (`EF_DAEMON_BUNDLED=1`), because it measured 10.4 s on warm starts against 5.6 s for the normal build.

## Known, not fixed in this wave
- The vault release tests fail with Windows error `win32=8`. This was already failing before, and the test-migration prompt (`20-…`) covers it.
- BUG-044 (memo in the fork) is blocked: the named code isn't in the fork source.
- Mermaid is proven for flowchart and state diagrams. Other diagram types show the diagram text instead of a picture.
- The renderer type-check had old errors (analytics/members). The full `tsc -b` is now clean.

## If something fails
Tell me which checkbox failed and paste the last ~50 lines of `%LOCALAPPDATA%\EFHarness-dev\logs\harnessd.jsonl`.
