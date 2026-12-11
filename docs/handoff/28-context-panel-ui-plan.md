# Plan 28: the EF Context panel, redesigned (branch `ui/context-panel-redesign`)

Written 2026-12-11. Source: the owner's screenshots of the Context tab (flat file list, plain Q&A, "Review changes" empty).

## Why "Review changes" shows nothing
OpenCode's Review tab is a `git diff` view. The project folder (`Desktop`) is not a git repository, so it reports
"No tracked changes". EF's own files (plan, features, tasks) are never in it. Fix: EF gets its own review view inside the
panel, built from the files EF wrote, so it works with or without git. When the folder is a git repo the button still
opens OpenCode's Review.

## Layout (top to bottom)
1. **Header card.** Project title, a phase pill (Planning, Building…), the spend with a thin budget bar (`$6.38 of $10.00`).
   The context-fill bar is removed (the owner called it unimportant).
2. **Action row.** `Review changes` (EF's own changes view, or git Review when the folder is a repo) and `Browse all files`.
3. **Files EF created.** A VS Code style explorer.
   - Sections in order: Plan, Architecture, Features, Tasks, Notes, Other, each with an icon and a count badge.
   - Folders collapse and expand (chevron), with indent guides. A feature folder shows its files.
   - Files have a type icon (document, data, test) and the name; hover shows the full path; click opens the file.
   - Live: a file that appears while the panel is open gets a "new" dot for 8 seconds and the section flashes once.
4. **Questions and answers.** A progress line `7 of 9 answered` with a segmented bar, then one card per question.
   - Status icon: check (answered) or hourglass (waiting). Waiting questions are marked and sorted first.
   - The answer is a highlighted chip; tags (Recommended, Chosen for you, Must-ask, From your message) are pills.
   - Change answer / Answer opens an inline editor with Save and Cancel (unchanged behaviour).
   - Live: a newly answered question gets a short highlight.

## Data and liveness
- `contextPanel` adds `git: boolean` (a `.git` folder in the project folder or above it) and lists up to 400 files.
- The panel already reloads 800 ms after each status change; it also polls every 5 s while the project is planning,
  building or in discovery and the window is visible, so files and answers appear without a status change.

## Code layout
- `context-tree.ts` (pure, tested): sections, tree, flattening, new-file detection, answer progress.
- `context-panel.tsx`: rendering only. `context-panel-view.ts`: keeps its existing wording helpers.
- No change to the fork; the panel is the plugin's `session.panel.top` slot.

## Done when
- With a non-git folder, Review changes shows the EF files tree, not "No tracked changes".
- Files appear grouped, collapsible, counted; questions show progress and pills; both update live.
- Tests for the tree and the progress pass; `tsc -b` exits 0; the app shows the new panel after the standard rebuild.
