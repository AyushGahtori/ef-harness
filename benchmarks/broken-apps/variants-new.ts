/**
 * Cases written after the checks were changed and before any benchmark run, so the checks were not tuned to them:
 * 10 broken apps and 10 correct ones.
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

const broken = (id: string, appId: string, category: FaultCategory, title: string, userImpact: string, patch: BenchmarkVariant["patch"]): BenchmarkVariant => ({ id, appId, split: "new_broken", category, title, userImpact, patch });

const correct = (id: string, appId: string, title: string, patch: BenchmarkVariant["patch"]): BenchmarkVariant => ({ id, appId, split: "new_harmless", category: "harmless", title, userImpact: "None: the app still does everything it did.", patch });

export const NEW_BROKEN_VARIANTS: readonly BenchmarkVariant[] = [
  broken("new-01-done-not-saved", "01-static-todo", "persistence-lost", "Ticking a task is not saved", "Done tasks come back unticked after a reload.", (app) => ({
    files: { "app.js": edit(app, "app.js", ["todos = toggleTodo(todos, item.id);\n      saveTodos(todos);", "todos = toggleTodo(todos, item.id);"]) },
  })),
  broken("new-01-filter-inverted", "01-static-todo", "wrong-calculation", "Active shows the completed tasks", "The Active filter lists the wrong tasks.", (app) => ({
    files: { "src/todo-logic.js": edit(app, "src/todo-logic.js", ['if (mode === "active") return items.filter((item) => !item.done);', 'if (mode === "active") return items.filter((item) => item.done);']) },
  })),
  broken("new-02-search-ignored", "02-vite-react-notes", "dead-control", "The search box filters nothing", "Typing in Search leaves every note on screen.", (app) => ({
    files: { "src/screens/ListScreen.tsx": edit(app, "src/screens/ListScreen.tsx", ["{filtered.map((note) => (", "{notes.map((note) => ("]) },
  })),
  broken("new-02-edit-duplicates", "02-vite-react-notes", "wrong-calculation", "Editing a note makes a second copy", "Saving a changed note leaves the old one too.", (app) => ({
    files: { "src/App.tsx": edit(app, "src/App.tsx", ["if (editingId !== null) {", "if (editingId !== null && title.length === 0) {"]) },
  })),
  broken("new-03-delete-keeps-row", "03-express-sqlite", "persistence-lost", "Delete answers 204 and keeps the expense", "A deleted expense is still listed.", (app) => ({
    files: { "src/app.mjs": edit(app, "src/app.mjs", ["if (!db.remove(id)) return", "if (!db.getById(id)) return"]) },
  })),
  broken("new-03-category-ignored", "03-express-sqlite", "wrong-calculation", "The category filter is ignored", "?category=food returns everything.", (app) => ({
    files: { "src/app.mjs": edit(app, "src/app.mjs", ["res.json(db.list(category));", "res.json(db.list());"]) },
  })),
  broken("new-04-session-survives-logout", "04-fullstack-auth", "auth-bypass", "Signing out keeps the session alive", "A copied cookie still works after sign-out.", (app) => ({
    files: { "src/app.mjs": edit(app, "src/app.mjs", ["sessions.remove(cookies.sid);", "void cookies;"]) },
  })),
  broken("new-04-any-url", "04-fullstack-auth", "security-or-validation", "A bookmark may be a javascript: address", "A saved bookmark can run script when clicked.", (app) => ({
    files: { "src/app.mjs": edit(app, "src/app.mjs", ["if (!title || !/^https?:\\/\\//i.test(url)) {", "if (!title || !url) {"]) },
  })),
  broken("new-05-discount-sets-tax", "05-cli-tool", "cli-contract-broken", "--discount changes the tax instead", "The discount is never applied.", (app) => ({
    files: { "bin/invoice-cli.mjs": edit(app, "bin/invoice-cli.mjs", ["discountPct = Number(argv[i + 1]);", "taxPct = Number(argv[i + 1]);"]) },
  })),
  broken("new-06-notes-dropped", "06-form-upload", "persistence-lost", "The Notes field is thrown away", "What a person writes under Notes is never stored.", (app) => ({
    files: { "src/validate.mjs": edit(app, "src/validate.mjs", ["return { ok: true, value: { fullName, email, notes } };", "return { ok: true, value: { fullName, email } };"]) },
  })),
];

export const NEW_CORRECT_VARIANTS: readonly BenchmarkVariant[] = [
  correct("new-ok-01-clear-completed", "01-static-todo", "Add a Clear completed button", (app) => ({
    files: {
      "index.html": edit(app, "index.html", ['<ul id="todo-list" class="list"></ul>', '<ul id="todo-list" class="list"></ul>\n    <button type="button" id="clear-done">Clear completed</button>']),
      "app.js": `${file(app, "app.js")}\ndocument.getElementById("clear-done")?.addEventListener("click", () => {\n  todos = filterTodos(todos, "active");\n  saveTodos(todos);\n  render();\n});\n`,
    },
  })),
  correct("new-ok-01-delegated-filters", "01-static-todo", "One listener for all filter buttons", (app) => ({
    files: {
      "app.js": edit(app, "app.js", [
        'for (const btn of filterButtons) {\n  btn.addEventListener("click", () => {\n    activeFilter = btn.dataset.filter || "all";\n    render();\n  });\n}',
        'document.querySelector(".filters")?.addEventListener("click", (event) => {\n  const button = event.target instanceof HTMLElement ? event.target.closest("button[data-filter]") : null;\n  if (!button) return;\n  activeFilter = button.dataset.filter || "all";\n  render();\n});',
      ]),
    },
  })),
  correct("new-ok-02-escape-and-defaults", "02-vite-react-notes", "Escape cancels the editor; an optional callback defaults to nothing", (app) => ({
    files: {
      "src/screens/EditorScreen.tsx": edit(
        app,
        "src/screens/EditorScreen.tsx",
        ['import { useState, type FormEvent } from "react";', 'import { useEffect, useState, type FormEvent } from "react";'],
        ["readonly onCancel: () => void;", "readonly onCancel: () => void;\n  readonly onDirty?: () => void;"],
        ["export function EditorScreen({ initial, onSave, onCancel }: EditorScreenProps) {", 'export function EditorScreen({ initial, onSave, onCancel, onDirty = () => {} }: EditorScreenProps) {\n  useEffect(() => {\n    const onKey = (event: KeyboardEvent) => {\n      if (event.key === "Escape") onCancel();\n    };\n    window.addEventListener("keydown", onKey);\n    return () => window.removeEventListener("keydown", onKey);\n  }, [onCancel]);'],
        ["onChange={(e) => setTitle(e.target.value)}", "onChange={(e) => {\n          setTitle(e.target.value);\n          onDirty();\n        }}"],
      ),
    },
  })),
  correct("new-ok-02-error-boundary", "02-vite-react-notes", "Wrap the app in an error boundary", (app) => ({
    files: {
      "src/ErrorBoundary.tsx": 'import { Component, type ReactNode } from "react";\n\nexport class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {\n  state = { failed: false };\n\n  static getDerivedStateFromError() {\n    return { failed: true };\n  }\n\n  componentDidCatch(error: Error) {\n    console.error(error);\n  }\n\n  render() {\n    if (this.state.failed) return <p role="alert">Something went wrong. Reload the page.</p>;\n    return this.props.children;\n  }\n}\n',
      "src/App.tsx": edit(app, "src/App.tsx", ['import { StatsScreen } from "./screens/StatsScreen";', 'import { StatsScreen } from "./screens/StatsScreen";\nimport { ErrorBoundary } from "./ErrorBoundary";'], ['{screen === "stats" && <StatsScreen notes={notes} />}', '{screen === "stats" && (\n        <ErrorBoundary>\n          <StatsScreen notes={notes} />\n        </ErrorBoundary>\n      )}']),
    },
  })),
  correct("new-ok-03-order-param", "03-express-sqlite", "Newest first with ?order=desc", (app) => ({
    files: { "src/app.mjs": edit(app, "src/app.mjs", ["res.json(db.list(category));", 'const rows = db.list(category === "all" ? undefined : category);\n    if (req.query.order === "desc") return res.json([...rows].reverse());\n    res.json(rows);']) },
  })),
  correct("new-ok-03-async-wrapper", "03-express-sqlite", "A wrapper that forwards errors from handlers", (app) => ({
    files: {
      "src/app.mjs": edit(app, "src/app.mjs", ["export function createExpenseApp(dbPath) {", "const wrap = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);\n\nexport function createExpenseApp(dbPath) {"], ['app.get("/api/summary", (_req, res) => {\n    res.json(db.summary());\n  });', 'app.get("/api/summary", wrap(async (_req, res) => {\n    res.json(db.summary());\n  }));']),
    },
  })),
  correct("new-ok-04-login-limit", "04-fullstack-auth", "Slow down repeated wrong passwords", (app) => ({
    files: {
      "src/app.mjs": edit(
        app,
        "src/app.mjs",
        ['app.post("/api/login", (req, res) => {', 'const failures = new Map();\n\n  app.post("/api/login", (req, res) => {\n    if ((failures.get(req.ip) ?? 0) >= 20) return res.status(429).json({ error: "Too many attempts. Try again later." });'],
        ['return res.status(401).json({ error: "Invalid email or password" });\n    }', 'failures.set(req.ip, (failures.get(req.ip) ?? 0) + 1);\n      return res.status(401).json({ error: "Invalid email or password" });\n    }\n    failures.delete(req.ip);'],
      ),
    },
  })),
  correct("new-ok-04-remove-bookmark", "04-fullstack-auth", "A Remove button beside each bookmark", (app) => ({
    files: {
      "public/app.js": edit(app, "public/app.js", ["li.append(link);", 'const remove = document.createElement("button");\n    remove.type = "button";\n    remove.textContent = "Remove";\n    remove.addEventListener("click", async () => {\n      const gone = await fetch(`/api/bookmarks/${item.id}`, { method: "DELETE" });\n      if (!gone.ok) return setError("Could not remove the bookmark");\n      await refresh();\n    });\n    li.append(link, remove);']),
    },
  })),
  correct("new-ok-05-version-flag", "05-cli-tool", "Add --version", (app) => ({
    files: { "bin/invoice-cli.mjs": edit(app, "bin/invoice-cli.mjs", ['let file = "";', 'if (argv.includes("--version")) {\n    io.stdout("1.0.0");\n    return 0;\n  }\n  let file = "";']) },
  })),
  correct("new-ok-06-client-check", "06-form-upload", "Check the name in the browser before sending", (app) => ({
    files: {
      "public/app.js": `${file(app, "public/app.js")}\nconst noop = () => {};\ndocument.addEventListener("dragover", (event) => event.preventDefault());\ndocument.addEventListener("drop", (event) => event.preventDefault());\nform?.addEventListener("reset", noop);\nform?.addEventListener("input", () => {\n  setError("");\n});\n`,
    },
  })),
];
