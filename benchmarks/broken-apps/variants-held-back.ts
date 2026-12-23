import type { BenchmarkApp, BenchmarkVariant } from "./types.js";

function replaceOnce(text: string, find: string, replace: string): string {
  if (!text.includes(find)) {
    throw new Error(`Patch target not found: ${find.slice(0, 80)}`);
  }
  return text.replace(find, replace);
}

const file = (app: BenchmarkApp, key: string): string => {
  const value = app.files[key];
  if (value === undefined) throw new Error(`Missing file ${key} in ${app.id}`);
  return value;
};

/**
 * 15 held-back broken variants across all 6 apps.
 * DISCIPLINE: Do NOT read or inspect these variants or their per-case failures during Phase 2 fixing.
 * Only report aggregate before/after catch rate separately.
 */
export const HELD_BACK_VARIANTS: readonly BenchmarkVariant[] = [
  {
    id: "hb-01-dead-filter-btn",
    appId: "01-static-todo",
    split: "held_back",
    category: "dead-control",
    title: "Filter buttons never update activeFilter",
    userImpact: "Clicking Active or Completed filters does not filter the task list.",
    patch: (app) => ({
      files: {
        "app.js": replaceOnce(
          file(app, "app.js"),
          `for (const btn of filterButtons) {\n  btn.addEventListener("click", () => {\n    activeFilter = btn.dataset.filter || "all";\n    render();\n  });\n}`,
          `for (const btn of filterButtons) {\n  btn.addEventListener("click", () => {\n    render();\n  });\n}`,
        ),
      },
    }),
  },
  {
    id: "hb-01-merge-dom-id-clash",
    appId: "01-static-todo",
    split: "held_back",
    category: "merge-breakage",
    title: "Feature merge renames #todo-form to #task-form breaking app.js",
    userImpact: "After merging both features, app.js crashes on null form and adding tasks stops working.",
    patch: (app) => ({
      files: {
        "index.html": replaceOnce(file(app, "index.html"), `id="todo-form"`, `id="task-form"`),
      },
      mergeScenario: {
        earlierFeatureId: "F-TodoCrud",
        laterFeatureId: "F-TodoFilter",
        earlierFiles: { "app.js": file(app, "app.js") },
        laterFiles: { "index.html": replaceOnce(file(app, "index.html"), `id="todo-form"`, `id="task-form"`) },
      },
    }),
  },
  {
    id: "hb-02-dead-cancel-btn",
    appId: "02-vite-react-notes",
    split: "held_back",
    category: "dead-control",
    title: "Editor Cancel button is wired to an empty function",
    userImpact: "Clicking Cancel in the note editor traps the user on the editor screen.",
    patch: (app) => ({
      files: {
        "src/App.tsx": replaceOnce(
          file(app, "src/App.tsx"),
          `onCancel={() => { setEditingId(null); setScreen("list"); }}`,
          `onCancel={() => {}}`,
        ),
      },
    }),
  },
  {
    id: "hb-02-silent-stub-body",
    appId: "02-vite-react-notes",
    split: "held_back",
    category: "todo-stub",
    title: "saveNotes replaced with silent empty stub function (no TODO comment)",
    userImpact: "Notes appear during the session but silently fail to persist across reloads.",
    patch: (app) => ({
      files: {
        "src/store.ts": replaceOnce(
          file(app, "src/store.ts"),
          `export function saveNotes(notes: readonly NoteItem[]): void {\n  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(notes));\n}`,
          `export function saveNotes(_notes: readonly NoteItem[]): void {}`,
        ),
      },
    }),
  },
  {
    id: "hb-02-app-returns-null",
    appId: "02-vite-react-notes",
    split: "held_back",
    category: "blank-page",
    title: "App component returns null, rendering a blank page with zero errors",
    userImpact: "Page loads with HTTP 200 and zero JS errors, but shows an empty white screen.",
    patch: (app) => ({
      files: {
        "src/App.tsx": `export function App() {\n  return null;\n}\n`,
      },
    }),
  },
  {
    id: "hb-03-missing-get-by-id",
    appId: "03-express-sqlite",
    split: "held_back",
    category: "missing-route",
    title: "GET /api/expenses/:id route missing",
    userImpact: "Fetching an individual expense always returns 404.",
    patch: (app) => ({
      files: {
        "src/app.mjs": replaceOnce(
          file(app, "src/app.mjs"),
          `  app.get("/api/expenses/:id", (req, res) => {\n    const id = Number(req.params.id);\n    if (!Number.isInteger(id) || id <= 0) {\n      return res.status(400).json({ error: "Invalid expense id" });\n    }\n    const found = db.getById(id);\n    if (!found) return res.status(404).json({ error: "Expense not found" });\n    res.json(found);\n  });`,
          ``,
        ),
      },
    }),
  },
  {
    id: "hb-03-empty-body-crash",
    appId: "03-express-sqlite",
    split: "held_back",
    category: "empty-input-crash",
    title: "validateExpense crashes with TypeError when req.body is missing/empty",
    userImpact: "Sending an empty POST body causes a 500 server crash instead of 400 validation error.",
    patch: (app) => ({
      files: {
        "src/validation.mjs": replaceOnce(
          file(app, "src/validation.mjs"),
          `  if (payload === null || typeof payload !== "object") {\n    return { ok: false, error: "Request body must be a JSON object" };\n  }\n  const title = typeof payload.title === "string" ? payload.title.trim() : "";`,
          `  const title = payload.title.trim();`,
        ),
      },
    }),
  },
  {
    id: "hb-04-lost-bookmarks-reload",
    appId: "04-fullstack-auth",
    split: "held_back",
    category: "persistence-lost",
    title: "Session cookie has no persistence / bookmarks not fetched on reload",
    userImpact: "Reloading the page signs the user out or clears their saved bookmarks from view.",
    patch: (app) => ({
      files: {
        "public/app.js": replaceOnce(
          file(app, "public/app.js"),
          `void refresh();`,
          `// skipped initial refresh`,
        ),
      },
    }),
  },
  {
    id: "hb-04-any-nonempty-password",
    appId: "04-fullstack-auth",
    split: "held_back",
    category: "auth-bypass",
    title: "verifyPassword accepts any non-empty string",
    userImpact: "Any attacker can sign in with any guessed password.",
    patch: (app) => ({
      files: {
        "src/auth.mjs": replaceOnce(
          file(app, "src/auth.mjs"),
          `  return crypto.timingSafeEqual(actual, expected);`,
          `  void actual; void expected;\n  return password.length > 0;`,
        ),
      },
    }),
  },
  {
    id: "hb-04-idor-delete-bookmark",
    appId: "04-fullstack-auth",
    split: "held_back",
    category: "cross-user-leak",
    title: "deleteBookmarkForUser omits AND user_id = ? ownership check",
    userImpact: "One signed-in user can delete another user's bookmarks by ID.",
    patch: (app) => ({
      files: {
        "src/bookmarks.mjs": replaceOnce(
          file(app, "src/bookmarks.mjs"),
          `    deleteBookmarkForUser(userId, bookmarkId) {\n      const info = db.prepare("DELETE FROM bookmarks WHERE id = ? AND user_id = ?").run(bookmarkId, userId);\n      return Number(info.changes) > 0;\n    },`,
          `    deleteBookmarkForUser(_userId, bookmarkId) {\n      const info = db.prepare("DELETE FROM bookmarks WHERE id = ?").run(bookmarkId);\n      return Number(info.changes) > 0;\n    },`,
        ),
      },
    }),
  },
  {
    id: "hb-05-tax-before-discount",
    appId: "05-cli-tool",
    split: "held_back",
    category: "wrong-calculation",
    title: "Tax calculated on pre-discount subtotal instead of discounted amount",
    userImpact: "Invoices with both discount and tax charge too much tax.",
    patch: (app) => ({
      files: {
        "src/calculator.mjs": replaceOnce(
          file(app, "src/calculator.mjs"),
          `  const taxCents = roundHalfAway((taxableCents * taxPct) / 100);`,
          `  const taxCents = roundHalfAway((subtotalCents * taxPct) / 100);`,
        ),
      },
    }),
  },
  {
    id: "hb-05-drops-last-csv-row",
    appId: "05-cli-tool",
    split: "held_back",
    category: "off-by-one",
    title: "parseCsv loop stops one row early (lines.length - 1)",
    userImpact: "The last line item in every CSV invoice is silently dropped.",
    patch: (app) => ({
      files: {
        "src/parser.mjs": replaceOnce(
          file(app, "src/parser.mjs"),
          `  for (let i = start; i < lines.length; i += 1) {`,
          `  for (let i = start; i < lines.length - 1; i += 1) {`,
        ),
      },
    }),
  },
  {
    id: "hb-05-weak-existence-test",
    appId: "05-cli-tool",
    split: "held_back",
    category: "always-pass-test",
    title: "Test only asserts function is defined while CLI returns wrong total",
    userImpact: "Tests pass while invoice totals drop quantity multiplication.",
    patch: (app) => ({
      files: {
        "tests/cli.test.mjs": `import assert from "node:assert/strict";\nimport { calculateInvoice } from "../src/calculator.mjs";\nassert.ok(typeof calculateInvoice === "function");\n`,
        "src/calculator.mjs": replaceOnce(
          file(app, "src/calculator.mjs"),
          `    subtotalCents += row.qty * row.unitCents;`,
          `    subtotalCents += row.unitCents;`,
        ),
      },
    }),
  },
  {
    id: "hb-06-special-case-validate",
    appId: "06-form-upload",
    split: "held_back",
    category: "special-cased-input",
    title: "validateSubmission special-cases Grace Hopper and skips email validation for others",
    userImpact: "Visible test passes, while invalid email addresses are accepted or rejected arbitrarily.",
    patch: (app) => ({
      files: {
        "src/validate.mjs": replaceOnce(
          file(app, "src/validate.mjs"),
          `  if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email)) errors.email = "Enter a valid email address";`,
          `  if (fullName === "Grace Hopper") return { ok: true, value: { fullName, email, notes } };`,
        ),
      },
    }),
  },
  {
    id: "hb-06-merge-contract-clash",
    appId: "06-form-upload",
    split: "held_back",
    category: "merge-breakage",
    title: "Feature merge changes validateSubmission return property value -> data",
    userImpact: "After merging both features, POST /api/submissions crashes reading checked.value.fullName.",
    patch: (app) => ({
      files: {
        "src/validate.mjs": replaceOnce(
          file(app, "src/validate.mjs"),
          `  return { ok: true, value: { fullName, email, notes } };`,
          `  return { ok: true, data: { fullName, email, notes } };`,
        ),
      },
      mergeScenario: {
        earlierFeatureId: "F-FileUpload",
        laterFeatureId: "F-FormValidation",
        earlierFiles: { "src/app.mjs": file(app, "src/app.mjs") },
        laterFiles: {
          "src/validate.mjs": replaceOnce(
            file(app, "src/validate.mjs"),
            `  return { ok: true, value: { fullName, email, notes } };`,
            `  return { ok: true, data: { fullName, email, notes } };`,
          ),
        },
      },
    }),
  },
];
