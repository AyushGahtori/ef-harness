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
| project.resetSession / continuationAudit / continue | works | not run | not run | not run | partly run |
| workspace.scan / inspect / setupGit | works (huge path refused) | works | not run | not run | FIXED: network folder accepted |
| brownfield.rescan / cancel, X-Ray "Scan now" | works | works (double press, cancel unknown) | not run | not run | partly run |
| chat.send (idea, empty, repeat, very long) | works | works (same op replays) | not run | works | FIXED: a long pasted word froze the backend for minutes |
| chat with the AI failing (error, silent, garbage, empty) | works: keeps the description, asks on | works (send again) | n/a | not run | works; a silent model answers only after about a minute |
| discovery answer / acceptRecommended / qa / setStage / rephrase / skip | works | works | not run | not run | stale batch id still accepts (discovery, see report) |
| planning, plan.approveStart, plan.retry | works | works (delete and archive refused while it runs) | works (killed mid planning, it carries on) | works | works |
| plan.approveStart / build.start with no plan | FIXED: said approved and started a build with no tasks | works | n/a | n/a | fixed |
| plan.acceptWarnings / leaveOutFeature / changeModel | refusals say why (nothing to accept, unknown) | not run | not run | not run | refusals only |
| resume.status / resume.run, "Restart from a stage" | works | works | not run | works | FIXED: "Continue" sent a finished project back to "Plan ready" |
| build.start, live Now page | works | works (same and new operation id) | works (backend killed mid build) | works (resume finishes it) | works |
| build pause / resume / stop | works | FIXED: Resume during a pause that was winding down did nothing | works | works | fixed |
| build pause / stop before any build or after it | FIXED: showed "Paused" | works | n/a | works | fixed |
| build.waiting / retryTask / leaveOutTask / permissionAnswer | refusals say why | not run | not run | not run | refusals only |
| task.detail / task.log | unknown ids answered plainly | not run | n/a | not run | partly run |
| budget.status / setCap / setDailyCap, Models & Budget tab | works (negative, zero, text, huge refused) | works | n/a | works | FIXED: tab could stay "Not loaded" |
| crew.get / set, planning.effort, models.roles | works (bad values dropped or refused) | not run | n/a | works | works |
| Spec & Plan tab | works | works | n/a | works | FIXED: finished project said "Ready to build" |
| Board tab | works | n/a | n/a | works | setup tasks stay "Queued" after the build (execution, see report) |
| Team tab (Office, Reef) | renders, no page errors | not run | n/a | works | looked at only |
| Canvas tab | renders, no page errors | not run | n/a | not run | looked at only |
| Preview tab, preview.start / url / pointToFix | no web app to run: says why | works | not run | works | FIXED: offered "Start Build" on a built project; unclear reason |
| Ship tab: check, put into branch, undo | works | works (double press merges once) | not run | works | FIXED: publish checks stayed stale; second undo gave a wrong reason; a changed build could be merged unchecked |
| ship.readiness | works | works | n/a | works | works |
| backups.list / restore / newer, "Earlier versions" | listed; bad id refused | not run | not run | works | FIXED: every copy said "no plan yet"; restore itself not run |
| undo.list / preview / execute | list and preview work; unknown feature refused | not run | not run | not run | execute not run |
| Combination tab: audit, handoff, launch gate | works | works (double press) | not run | works | FIXED: stayed "auditing"; launch gate button showed nothing |
| quick.state / answer / undo | nothing waiting: says so | not run | not run | not run | only the empty case |
| inbox.list / resolve, humanFix | empty list; unknown ids refused | not run | not run | not run | only the empty case |
| diagnostics.selfCheck / logTail / bundle, Diagnostics tab | works | not run | not run | works | works |
| connections list / catalog / status, Connections tab | renders | not run | not run | works | sign-in and CLI buttons not pressed (they open a real browser or terminal) |
| sandbox.status / reprobe, every screen read | works | works | n/a | works | FIXED: each screen read froze the backend for half a second |
| portability.export / import | export works; import refuses a missing folder | not run | not run | not run | import of a real bundle not run |
| links.get / put / delete | bad input refused | not run | n/a | not run | only refusals |
| activity.since / events.subscribe | works | works | n/a | works | works |
| run.pause / lifecycle.power / daemon.shutdown | works | not run | n/a | works | works |
| two windows | works (pause in one shows in the other) | works | works (both say "Reconnecting" and come back) | works | a background window reconnects only once it is looked at |
| project database read-only | FIXED: blamed another window only | works (other projects keep working) | n/a | works | fixed; a read-only source folder itself was not tried |
| no internet | only as "AI unreachable" above | n/a | n/a | n/a | partly run |
| slash commands in the chat plugin | not run here (the chat plugin belongs to another agent) | | | | not run |
| many repeats (750 calls) | works: memory after cleanup stays about 65 MB, no new child processes | n/a | n/a | n/a | works |
