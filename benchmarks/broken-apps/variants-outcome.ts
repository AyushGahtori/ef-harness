/**
 * "It works, but wrongly." Written before the journey steps and the coverage rule of the same change, and not changed
 * to fit them: 12 broken apps and 6 correct ones.
 */
import type { BenchmarkApp, BenchmarkVariant, FaultCategory } from "./types.js";

const file = (app: BenchmarkApp, key: string): string => {
  const value = app.files[key];
  if (value === undefined) throw new Error(`Missing file ${key} in ${app.id}`);
  return value;
};

/** The file with each `[find, replace]` applied once; a target that is not there stops the run. */
function edit(app: BenchmarkApp, key: string, ...changes: readonly (readonly [string, string])[]): string {
  return changes.reduce((text, [find, replace]) => {
    if (!text.includes(find)) throw new Error(`Patch target not found in ${app.id} ${key}: ${find.slice(0, 80)}`);
    return text.replace(find, () => replace);
  }, file(app, key));
}

const change = (app: BenchmarkApp, key: string, ...changes: readonly (readonly [string, string])[]) => ({ files: { [key]: edit(app, key, ...changes) } });

const broken = (id: string, appId: string, category: FaultCategory, title: string, userImpact: string, patch: BenchmarkVariant["patch"]): BenchmarkVariant => ({ id, appId, split: "outcome_broken", category, title, userImpact, patch });

const correct = (id: string, appId: string, title: string, patch: BenchmarkVariant["patch"]): BenchmarkVariant => ({ id, appId, split: "outcome_harmless", category: "harmless", title, userImpact: "None: the app still does everything it did.", patch });

export const OUTCOME_BROKEN_VARIANTS: readonly BenchmarkVariant[] = [
  broken("out-01-delete-comes-back", "01-static-todo", "persistence-lost", "A deleted task comes back", "Delete hides the task until the next reload.", (app) =>
    change(app, "app.js", ["todos = deleteTodo(todos, item.id);\n      saveTodos(todos);", "todos = deleteTodo(todos, item.id);"])),
  broken("out-01-completed-shows-all", "01-static-todo", "wrong-calculation", "Completed shows every task", "The Completed filter filters nothing.", (app) =>
    change(app, "src/todo-logic.js", ['if (mode === "completed") return items.filter((item) => item.done);', 'if (mode === "completed") return [...items];'])),
  broken("out-02-category-lost", "02-vite-react-notes", "wrong-calculation", "The chosen category is thrown away", "Every new note is filed under general.", (app) =>
    change(app, "src/App.tsx", ["createNote(title, body, category)", "createNote(title, body)"])),
  broken("out-02-delete-removes-others", "02-vite-react-notes", "wrong-calculation", "Delete removes every other note", "Deleting one note keeps that one and loses the rest.", (app) =>
    change(app, "src/App.tsx", ["prev.filter((n) => n.id !== id)", "prev.filter((n) => n.id === id)"])),
  broken("out-02-edit-keeps-body", "02-vite-react-notes", "persistence-lost", "Editing keeps the old body", "A changed body is silently dropped.", (app) =>
    change(app, "src/App.tsx", ["title: title.trim(), body: body.trim(), category,", "title: title.trim(), category,"])),
  broken("out-03-summary-stale", "03-express-sqlite", "wrong-calculation", "The summary never changes after the first read", "Totals are out of date.", (app) =>
    change(app, "src/app.mjs", ['app.get("/api/summary", (_req, res) => {\n    res.json(db.summary());', 'let totals;\n  app.get("/api/summary", (_req, res) => {\n    res.json((totals ??= db.summary()));'])),
  broken("out-03-delete-takes-later-rows", "03-express-sqlite", "persistence-lost", "Deleting one expense deletes the later ones too", "Other expenses disappear.", (app) =>
    change(app, "src/db.mjs", ["DELETE FROM expenses WHERE id = ?", "DELETE FROM expenses WHERE id >= ?"])),
  broken("out-04-sign-out-only-hides", "04-fullstack-auth", "auth-bypass", "Sign out only hides the page", "After a reload the person is signed in again.", (app) =>
    change(app, "public/app.js", ['await fetch("/api/logout", { method: "POST" });\n  await refresh();', 'statusLine.textContent = "Not signed in";\n  authSection.hidden = false;\n  bookmarksSection.hidden = true;'])),
  broken("out-04-only-first-bookmark", "04-fullstack-auth", "wrong-calculation", "Only the first bookmark is listed", "Later bookmarks seem to be lost.", (app) =>
    change(app, "public/app.js", ["for (const item of items) {", "for (const item of items.slice(0, 1)) {"])),
  broken("out-05-discount-line-shows-tax", "05-cli-tool", "cli-contract-broken", "The Discount line shows the tax", "The printed discount is wrong.", (app) =>
    change(app, "src/format.mjs", ["`Discount: -${formatMoney(summary.discountCents)}`", "`Discount: -${formatMoney(summary.taxCents)}`"])),
  broken("out-06-new-replaces-old", "06-form-upload", "persistence-lost", "A new submission replaces the earlier ones", "Only the last submission is kept.", (app) =>
    change(app, "src/store.mjs", ["items.push(next);\n      writeAll(items);", "writeAll([next]);"])),
  broken("out-06-attachment-forgotten", "06-form-upload", "persistence-lost", "The attachment is not recorded", "The list does not show the file that was sent.", (app) =>
    change(app, "src/store.mjs", ["storedFile = { name: file.filename, size: file.size };", "storedFile = null;"])),
];

export const OUTCOME_CORRECT_VARIANTS: readonly BenchmarkVariant[] = [
  correct("out-ok-01-confirm-delete", "01-static-todo", "Delete asks before it deletes", (app) =>
    change(app, "app.js", ["todos = deleteTodo(todos, item.id);", 'if (!window.confirm("Delete this task?")) return;\n      todos = deleteTodo(todos, item.id);'])),
  correct("out-ok-02-no-match-message", "02-vite-react-notes", "An own message when a search finds nothing", (app) =>
    change(app, "src/screens/ListScreen.tsx", ["<p>No notes saved yet.</p>", '<p>{lowered ? "Nothing matches your search." : "No notes saved yet."}</p>'])),
  correct("out-ok-03-summary-average", "03-express-sqlite", "The summary also reports an average", (app) =>
    change(app, "src/app.mjs", ["res.json(db.summary());", "const totals = db.summary();\n    res.json({ ...totals, average_cents: totals.count === 0 ? 0 : Math.round(totals.total_cents / totals.count) });"])),
  correct("out-ok-04-logout-204", "04-fullstack-auth", "Sign out answers with no body", (app) =>
    change(app, "src/app.mjs", ['res.json({ ok: true });\n  });\n\n  app.get("/api/me"', 'res.status(204).end();\n  });\n\n  app.get("/api/me"'])),
  correct("out-ok-05-text-heading", "05-cli-tool", "The text output has a heading", (app) =>
    change(app, "src/format.mjs", ["`Lines: ${summary.lineCount}`,", '"Invoice",\n    `Lines: ${summary.lineCount}`,'])),
  correct("out-ok-06-newest-first", "06-form-upload", "Submissions listed newest first", (app) =>
    change(app, "public/app.js", ["for (const row of rows) {", "for (const row of [...rows].reverse()) {"])),
];
