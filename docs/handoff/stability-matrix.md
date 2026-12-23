# Stability matrix

Real backend bundle (`apps/daemon/dist-bundle/harnessd.mjs`), temporary profile and pipe, stand-in AI, real EF Center
page in a browser. "works" means it was run and behaved; "not run" means nothing is claimed. `FIXED:` says what was
wrong. Columns: normal use | pressed twice or out of order | stopped or killed in the middle | after a restart | result.
`n/a` = does not apply (a read-only call cannot be stopped in the middle).

| feature | normal use | pressed twice or out of order | stopped or killed in the middle | after a restart | result |
|---|---|---|---|---|---|
| backend start, hello, ping, status | works | n/a | works | works | works |
| EF Center with no project open | FIXED: said "not connected" for ever | n/a | n/a | works | fixed |
| project.create | works (ASCII, Cyrillic, Japanese, huge title refused) | works (same folder returns same project) | not run | works | FIXED: a path over 260 characters killed the backend |
| project.open | works (empty, missing drive refused) | works | works | works | works |
| projects.summary, All projects tab | works | works | works | works | FIXED: deleted folder looked normal; lower-case paths |
| projects.setForeground, project picker | works | works | n/a | works | FIXED: page kept showing the old project |
| two projects at once (questions, planning) | works | n/a | not run | works | works |
| project.delete (type name, confirm) | works (UI) | not run | FIXED: a building project could be removed under its own build | works | FIXED: page kept the removed project; preview left running |
| project.archive / unarchive | works | not run | FIXED: could archive a working project | not run | FIXED: closing said "The build stopped" |
| project.openFolder | works (missing folder says so) | not run | n/a | n/a | works |
| project folder deleted while open | FIXED: folder came back empty, no message | n/a | n/a | works | fixed |
| project.writeState / useHere | works | works | n/a | not run | works |
| project.resetSession ("Clear session") / continuationAudit / continue | works (cleared, then brought back from Earlier versions; files unchanged) | works (twice) | not run | works | FIXED: one press deleted the project's plan, history and every saved copy; continue on a finished project starts the architecture stage again (not judged) |
| workspace.scan / inspect / setupGit | works (huge path refused) | works | not run | not run | FIXED: network folder accepted |
| brownfield.rescan / cancel, X-Ray "Scan now" | works | works (double press, cancel unknown) | not run | not run | partly run |
| chat.send (idea, empty, repeat, very long) | works | works (same op replays) | not run | works | FIXED: a long pasted word froze the backend for minutes; a "which part?" question showed internal task ids |
| chat with the AI failing (error, silent, garbage, empty) | works: keeps the description, asks on | works (send again) | n/a | not run | works; a silent model answers only after about a minute |
| discovery answer / acceptRecommended / qa / setStage / rephrase / skip | works | works | not run | not run | FIXED: an accept from an old card answered the new one |
| planning, plan.approveStart, plan.retry | works | works (delete and archive refused while it runs) | works (killed mid planning, it carries on) | works | works |
| plan.approveStart / build.start with no plan | FIXED: said approved and started a build with no tasks | works | n/a | n/a | fixed |
| plan.acceptWarnings / leaveOutFeature / changeModel, failed planning | works (planning failed on a broken AI: says so, Retry finishes it) | works (retry twice; unknown feature refused; no other model: says add one) | not run | not run | leaving out a real feature and accepting real warnings not reached |
| resume.status / resume.run, "Restart from a stage" | works | works | not run | works | FIXED: "Continue" sent a finished project back to "Plan ready" |
| build.start, live Now page | works | works (same and new operation id) | works (backend killed mid build) | works (resume finishes it) | FIXED: a reused process id after a restart blocked the build |
| build pause / resume / stop | works | FIXED: Resume during a pause that was winding down did nothing; Resume did not answer until the build ended | works | works | fixed |
| build pause / stop before any build or after it | FIXED: showed "Paused"; an idle pause was remembered | works | n/a | works | fixed |
| build.waiting / retryTask / leaveOutTask / permissionAnswer | works (failed task listed; leave out with preview; bring back) | works (leave out twice; unknown task refused) | not run | FIXED: after a restart the buttons failed with an internal message | FIXED: "Bring back" asked for a stronger model name |
| task.detail / task.log / diff.get | works (detail; unknown ids answered plainly) | n/a | n/a | works | works; diff.get answers with built-in sample data (old viewer only) |
| budget.status / setCap / setDailyCap / raiseAndResume, Models & Budget tab | works (build stops at the cap; raising it carries on; negative, zero, text, huge refused) | works (a second raise says it did not start while the build is already going) | n/a | works | FIXED: tab could stay "Not loaded" |
| crew.get / set, planning.effort, models.roles | works (bad values dropped or refused) | not run | n/a | works | works |
| Spec & Plan tab | works | works | n/a | works | FIXED: finished project said "Ready to build" |
| Board tab | works | n/a | n/a | works | FIXED: setup tasks stayed "Queued" after the build |
| Team tab (Office, Reef) | renders, no page errors | not run | n/a | works | looked at only |
| Canvas tab | renders, no page errors | not run | n/a | not run | looked at only |
| Preview tab, preview.start / url / pointToFix | no web app to run: says why | works | not run | works | FIXED: offered "Start Build" on a built project; unclear reason |
| Ship tab: check, put into branch, undo | works | works (double press merges once) | not run | works | FIXED: publish checks stayed stale; second undo gave a wrong reason; a changed build could be merged unchecked |
| ship.readiness | works | works | n/a | works | works |
| backups.list / restore / newer, "Earlier versions" | works (restore oldest and forward again; data from a newer EF restored; folder files and git unchanged) | works (bad id, no id, two at once) | works (killed 8 times mid restore: the project opens with its data) | works | FIXED: a kill between two renames could leave no database; repeated restores pushed out the copies saved before builds; half-made copies were never removed |
| undo.list / preview / execute, /undo | FIXED: undo never offered any built feature | FIXED: second press showed a git error | works (backend killed 3 times mid undo: folder, branches and records unchanged) | works | FIXED: the feature's own test made every undo fail; the reply now says /land updates the folder |
| Combination tab: audit, handoff, launch gate | works | works (double press) | not run | works | FIXED: stayed "auditing"; launch gate button showed nothing |
| quick.state / answer / undo, small fixes | works (change, keep, undo; files compared) | works (keep twice, undo twice, second message, undo while working) | works (/stop changes nothing; after a kill it is redone) | FIXED: a killed fix left a branch and a copy in the project | works |
| inbox.list / resolve, questions from the build | works (the builder's question is listed and answered) | works (answer twice, bad id refused) | n/a | works | works; an empty answer from another caller closes the question (the screen and /answer do not send one) |
| humanFix, "Check my edits", /fix-myself | FIXED: could never work (no task is registered, no checker is connected); now says it is not ready and touches nothing | works | n/a | n/a | NOT BUILT: says so |
| diagnostics.selfCheck / logTail / bundle, Diagnostics tab | works (bad line count tolerated) | not run | not run | works | works |
| connections list / catalog / status, Connections tab | renders | not run | not run | works | sign-in and CLI buttons not pressed (they open a real browser or terminal) |
| sandbox.status / reprobe, every screen read | works | works | n/a | works | FIXED: each screen read froze the backend for half a second |
| portability.export / import | works (export; import over the same project; refusals) | works | not run | not run | import into a new folder is refused ("No persisted project state found") and chat history is not imported; no screen or command uses import |
| links.get / put / delete | works (create, repeat, conflict, delete twice, non-English, too long) | works | n/a | not run | works; a link to an unknown project id is accepted (internal call only) |
| activity.since / events.subscribe | works | works | n/a | works | works |
| run.pause / lifecycle.power / daemon.shutdown | works | not run | n/a | works | works |
| two windows | works (pause in one shows in the other) | works | works (both say "Reconnecting" and come back) | works | a background window reconnects only once it is looked at |
| project database read-only | FIXED: blamed another window only | works (other projects keep working) | n/a | works | fixed; a read-only source folder itself was not tried |
| no internet | only as "AI unreachable" above | n/a | n/a | n/a | partly run |
| slash commands in the chat plugin (handlers run against the real backend) | works | FIXED: /stop and /pause claimed success with nothing running; /resume hung until the build ended; /land said the folder was up to date with nothing built | partly (stop, pause) | works | fixed |
| many repeats (750 calls) | works: memory after cleanup stays about 65 MB, no new child processes | n/a | n/a | n/a | works |
