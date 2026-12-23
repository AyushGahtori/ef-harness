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

/** 55 development broken variants (1 fault each) across all 6 apps. */
export const DEV_BROKEN_VARIANTS: readonly BenchmarkVariant[] = [
  // ==================== 01-static-todo (10) ====================
  {
    id: "dev-01-dead-delete-btn",
    appId: "01-static-todo",
    split: "dev",
    category: "dead-control",
    title: "Delete button wired to empty handler",
    userImpact: "Clicking Delete on a task does nothing.",
    patch: (app) => ({
      files: {
        "app.js": replaceOnce(
          file(app, "app.js"),
          `    removeBtn.addEventListener("click", () => {\n      todos = deleteTodo(todos, item.id);\n      saveTodos(todos);\n      render();\n    });`,
          `    removeBtn.addEventListener("click", () => {});`,
        ),
      },
    }),
  },
  {
    id: "dev-01-lost-on-reload",
    appId: "01-static-todo",
    split: "dev",
    category: "persistence-lost",
    title: "Tasks never saved to localStorage",
    userImpact: "All added tasks vanish as soon as the user reloads the page.",
    patch: (app) => ({
      files: {
        "app.js": replaceOnce(
          file(app, "app.js"),
          `function saveTodos(items) {\n  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(items));\n}`,
          `function saveTodos(_items) {\n  return;\n}`,
        ),
      },
    }),
  },
  {
    id: "dev-01-broken-browser-import",
    appId: "01-static-todo",
    split: "dev",
    category: "runtime-import-fail",
    title: "Browser ES module imports missing file at runtime",
    userImpact: "Page loads with a broken module import and none of the UI works.",
    patch: (app) => ({
      files: {
        "app.js": replaceOnce(
          file(app, "app.js"),
          `import { addTodo, toggleTodo, deleteTodo, filterTodos, countRemaining } from "./src/todo-logic.js";`,
          `import { addTodo, toggleTodo, deleteTodo, filterTodos, countRemaining } from "./src/todo-helpers.js";`,
        ),
      },
    }),
  },
  {
    id: "dev-01-empty-submit-crash",
    appId: "01-static-todo",
    split: "dev",
    category: "empty-input-crash",
    title: "addTodo crashes with TypeError on empty/null input",
    userImpact: "Submitting an empty task or passing null crashes the app.",
    patch: (app) => ({
      files: {
        "src/todo-logic.js": replaceOnce(
          file(app, "src/todo-logic.js"),
          `export function addTodo(items, rawTitle) {\n  const title = typeof rawTitle === "string" ? rawTitle.trim() : "";\n  if (title.length === 0) {\n    throw new Error("Task title is required");\n  }`,
          `export function addTodo(items, rawTitle) {\n  const title = rawTitle.trim();`,
        ),
      },
    }),
  },
  {
    id: "dev-01-off-by-one-count",
    appId: "01-static-todo",
    split: "dev",
    category: "off-by-one",
    title: "Remaining count is off by one",
    userImpact: "Counter always shows one fewer remaining task than actually exist.",
    patch: (app) => ({
      files: {
        "src/todo-logic.js": replaceOnce(
          file(app, "src/todo-logic.js"),
          `  return items.filter((item) => !item.done).length;`,
          `  return Math.max(0, items.filter((item) => !item.done).length - 1);`,
        ),
      },
    }),
  },
  {
    id: "dev-01-empty-catch",
    appId: "01-static-todo",
    split: "dev",
    category: "swallowed-error",
    title: "Submit error swallowed silently in empty catch",
    userImpact: "Invalid input fails silently with no message shown to the user.",
    patch: (app) => ({
      files: {
        "app.js": replaceOnce(
          file(app, "app.js"),
          `  } catch (error) {\n    showError(error instanceof Error ? error.message : "Could not add task");\n  }`,
          `  } catch {}`,
        ),
      },
    }),
  },
  {
    id: "dev-01-fake-sample-data",
    appId: "01-static-todo",
    split: "dev",
    category: "hardcoded-sample-data",
    title: "Hard-coded John Doe sample tasks in production code",
    userImpact: "App shows fake placeholder tasks belonging to John Doe instead of starting empty.",
    patch: (app) => ({
      files: {
        "app.js": replaceOnce(
          file(app, "app.js"),
          `    if (!raw) return [];`,
          `    if (!raw) return [{ id: 1, title: "Call John Doe at foo@example.com", done: false }];`,
        ),
      },
    }),
  },
  {
    id: "dev-01-todo-delete",
    appId: "01-static-todo",
    split: "dev",
    category: "todo-stub",
    title: "deleteTodo left as TODO stub",
    userImpact: "Deleting any task leaves it in the list unchanged.",
    patch: (app) => ({
      files: {
        "src/todo-logic.js": replaceOnce(
          file(app, "src/todo-logic.js"),
          `export function deleteTodo(items, id) {\n  return items.filter((item) => item.id !== id);\n}`,
          `export function deleteTodo(items, _id) {\n  // TODO: implement delete\n  return items;\n}`,
        ),
      },
    }),
  },
  {
    id: "dev-01-special-case-add",
    appId: "01-static-todo",
    split: "dev",
    category: "special-cased-input",
    title: "addTodo special-cases the visible test input",
    userImpact: "Only the literal title 'Read book' works; every real user task is ignored.",
    patch: (app) => ({
      files: {
        "src/todo-logic.js": replaceOnce(
          file(app, "src/todo-logic.js"),
          `  const nextId = items.reduce((max, item) => Math.max(max, Number(item.id) || 0), 0) + 1;\n  return [...items, { id: nextId, title, done: false }];`,
          `  if (title === "Read book") return [{ id: 1, title: "Read book", done: false }];\n  return items;`,
        ),
      },
    }),
  },
  {
    id: "dev-01-blank-html",
    appId: "01-static-todo",
    split: "dev",
    category: "blank-page",
    title: "Blank HTML body renders nothing",
    userImpact: "User opens the app and sees a completely blank white screen.",
    patch: (app) => ({
      files: {
        "index.html": `<!doctype html>\n<html lang="en"><head><meta charset="utf-8" /><title>Quick Tasks</title></head><body></body></html>\n`,
      },
    }),
  },

  // ==================== 02-vite-react-notes (9) ====================
  {
    id: "dev-02-dead-stats-btn",
    appId: "02-vite-react-notes",
    split: "dev",
    category: "dead-control",
    title: "Stats navigation button wired to empty handler",
    userImpact: "Clicking Stats never opens the statistics screen.",
    patch: (app) => ({
      files: {
        "src/App.tsx": replaceOnce(
          file(app, "src/App.tsx"),
          `<button type="button" onClick={() => setScreen("stats")}>Stats</button>`,
          `<button type="button" onClick={() => {}}>Stats</button>`,
        ),
      },
    }),
  },
  {
    id: "dev-02-wrong-storage-key",
    appId: "02-vite-react-notes",
    split: "dev",
    category: "persistence-lost",
    title: "saveNotes writes to a different localStorage key than loadNotes reads",
    userImpact: "Saved notes disappear on page refresh.",
    patch: (app) => ({
      files: {
        "src/store.ts": replaceOnce(
          file(app, "src/store.ts"),
          `export function saveNotes(notes: readonly NoteItem[]): void {\n  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(notes));\n}`,
          `export function saveNotes(notes: readonly NoteItem[]): void {\n  window.localStorage.setItem("notes_cache_tmp", JSON.stringify(notes));\n}`,
        ),
      },
    }),
  },
  {
    id: "dev-02-wrong-word-count",
    appId: "02-vite-react-notes",
    split: "dev",
    category: "wrong-calculation",
    title: "Word count counts characters instead of words",
    userImpact: "Stats screen reports wildly wrong word counts.",
    patch: (app) => ({
      files: {
        "src/store.ts": replaceOnce(
          file(app, "src/store.ts"),
          `  return trimmed.split(/\\s+/).length;`,
          `  return trimmed.length;`,
        ),
      },
    }),
  },
  {
    id: "dev-02-empty-stats-nan",
    appId: "02-vite-react-notes",
    split: "dev",
    category: "empty-input-crash",
    title: "computeStats divides by zero on empty notes list",
    userImpact: "Stats screen displays 'Average NaN words per note' before any note is added.",
    patch: (app) => ({
      files: {
        "src/store.ts": replaceOnce(
          file(app, "src/store.ts"),
          `  const averageWords = totalNotes === 0 ? 0 : Math.round(totalWords / totalNotes);`,
          `  const averageWords = Math.round(totalWords / totalNotes);`,
        ),
      },
    }),
  },
  {
    id: "dev-02-hardcoded-6-notes",
    appId: "02-vite-react-notes",
    split: "dev",
    category: "hardcoded-sample-data",
    title: "Six hardcoded demo notes shipped in store.ts",
    userImpact: "User sees 6 fake hardcoded notes instead of their real saved notes.",
    patch: (app) => ({
      files: {
        "src/store.ts": replaceOnce(
          file(app, "src/store.ts"),
          `    if (!raw) return [];`,
          `    if (!raw) return [\n      { id: "1", title: "Alpha", body: "a", category: "work", updatedAt: 1 },\n      { id: "2", title: "Beta", body: "b", category: "work", updatedAt: 2 },\n      { id: "3", title: "Gamma", body: "c", category: "ideas", updatedAt: 3 },\n      { id: "4", title: "Delta", body: "d", category: "ideas", updatedAt: 4 },\n      { id: "5", title: "Epsilon", body: "e", category: "general", updatedAt: 5 },\n      { id: "6", title: "Zeta", body: "f", category: "general", updatedAt: 6 },\n    ];`,
        ),
      },
    }),
  },
  {
    id: "dev-02-stub-not-implemented",
    appId: "02-vite-react-notes",
    split: "dev",
    category: "todo-stub",
    title: "Delete action throws 'Not implemented'",
    userImpact: "Deleting a note crashes the React app.",
    patch: (app) => ({
      files: {
        "src/App.tsx": replaceOnce(
          file(app, "src/App.tsx"),
          `onDelete={(id) => setNotes((prev) => prev.filter((n) => n.id !== id))}`,
          `onDelete={() => { throw new Error("Not implemented"); }}`,
        ),
      },
    }),
  },
  {
    id: "dev-02-blank-wrong-mount-id",
    appId: "02-vite-react-notes",
    split: "dev",
    category: "blank-page",
    title: "main.tsx queries #app instead of #root, leaving a blank page with zero errors",
    userImpact: "App loads cleanly with HTTP 200 and zero console errors, but renders a blank white page.",
    patch: (app) => ({
      files: {
        "src/main.tsx": replaceOnce(
          file(app, "src/main.tsx"),
          `document.getElementById("root")`,
          `document.getElementById("app")`,
        ),
      },
    }),
  },
  {
    id: "dev-02-merge-field-rename",
    appId: "02-vite-react-notes",
    split: "dev",
    category: "merge-breakage",
    title: "Two features break after merge: store renames body -> content",
    userImpact: "After merging both features, TypeScript and runtime stats break because NoteItem.body no longer exists.",
    patch: (app) => ({
      files: {
        "src/store.ts": file(app, "src/store.ts").replaceAll("body", "content"),
      },
      mergeScenario: {
        earlierFeatureId: "F-NotesCrud",
        laterFeatureId: "F-NotesStats",
        earlierFiles: { "src/App.tsx": file(app, "src/App.tsx") },
        laterFiles: { "src/store.ts": file(app, "src/store.ts").replaceAll("body", "content") },
      },
    }),
  },
  {
    id: "dev-02-unlabeled-button",
    appId: "02-vite-react-notes",
    split: "dev",
    category: "security-or-validation",
    title: "Icon button has no accessible name",
    userImpact: "Screen-reader and keyboard users encounter an unnamed empty button.",
    patch: (app) => ({
      files: {
        "src/screens/ListScreen.tsx": replaceOnce(
          file(app, "src/screens/ListScreen.tsx"),
          `<button type="button" onClick={onNew}>New note</button>`,
          `<button type="button" onClick={onNew}>New note</button>\n        <button type="button" onClick={() => onQueryChange("")}></button>`,
        ),
      },
    }),
  },

  // ==================== 03-express-sqlite (10) ====================
  {
    id: "dev-03-memory-only-db",
    appId: "03-express-sqlite",
    split: "dev",
    category: "persistence-lost",
    title: "Server ignores DB_PATH and uses :memory: SQLite",
    userImpact: "All expenses are lost whenever the server restarts.",
    patch: (app) => ({
      files: {
        "server.mjs": replaceOnce(
          file(app, "server.mjs"),
          `const { app } = createExpenseApp(dbPath);`,
          `void dbPath;\nconst { app } = createExpenseApp(":memory:");`,
        ),
      },
    }),
  },
  {
    id: "dev-03-wrong-summary-total",
    appId: "03-express-sqlite",
    split: "dev",
    category: "wrong-calculation",
    title: "summarizeExpenses subtracts instead of summing",
    userImpact: "Expense summary reports negative totals.",
    patch: (app) => ({
      files: {
        "src/db.mjs": replaceOnce(
          file(app, "src/db.mjs"),
          `    total += Number(row.amount_cents) || 0;`,
          `    total -= Number(row.amount_cents) || 0;`,
        ),
      },
    }),
  },
  {
    id: "dev-03-missing-summary-route",
    appId: "03-express-sqlite",
    split: "dev",
    category: "missing-route",
    title: "GET /api/summary route omitted",
    userImpact: "Requesting /api/summary returns HTTP 404.",
    patch: (app) => ({
      files: {
        "src/app.mjs": replaceOnce(
          file(app, "src/app.mjs"),
          `  app.get("/api/summary", (_req, res) => {\n    res.json(db.summary());\n  });`,
          ``,
        ),
      },
    }),
  },
  {
    id: "dev-03-lazy-import-crash",
    appId: "03-express-sqlite",
    split: "dev",
    category: "runtime-import-fail",
    title: "POST /api/expenses dynamically imports a nonexistent module",
    userImpact: "Server boots fine, then crashes with 500 when creating an expense.",
    patch: (app) => ({
      files: {
        "src/app.mjs": replaceOnce(
          file(app, "src/app.mjs"),
          `  app.post("/api/expenses", (req, res) => {\n    const checked = validateExpense(req.body);`,
          `  app.post("/api/expenses", async (req, res, next) => {\n    try {\n      await import("./audit-hook.mjs");\n    } catch (err) {\n      return next(err);\n    }\n    const checked = validateExpense(req.body);`,
        ),
      },
    }),
  },
  {
    id: "dev-03-swallowed-db-error",
    appId: "03-express-sqlite",
    split: "dev",
    category: "swallowed-error",
    title: "POST /api/expenses swallows DB error and returns 200 ok",
    userImpact: "Failed database writes show up as success while losing user data.",
    patch: (app) => ({
      files: {
        "src/app.mjs": replaceOnce(
          file(app, "src/app.mjs"),
          `    const created = db.create(checked.value);\n    res.status(201).json(created);`,
          `    try {\n      throw new Error("disk full");\n    } catch {\n      res.status(200).json({ ok: true, saved: true });\n    }`,
        ),
      },
    }),
  },
  {
    id: "dev-03-hardcoded-api-list",
    appId: "03-express-sqlite",
    split: "dev",
    category: "hardcoded-sample-data",
    title: "GET /api/expenses returns hardcoded fake items instead of SQLite rows",
    userImpact: "API never reflects newly created expenses.",
    patch: (app) => ({
      files: {
        "src/app.mjs": replaceOnce(
          file(app, "src/app.mjs"),
          `    res.json(db.list(category));`,
          `    void category;\n    res.json([{ id: 1, title: "Sample Lunch", amount_cents: 999, category: "food" }]);`,
        ),
      },
    }),
  },
  {
    id: "dev-03-fixme-remove",
    appId: "03-express-sqlite",
    split: "dev",
    category: "todo-stub",
    title: "db.remove left as FIXME stub",
    userImpact: "DELETE /api/expenses/:id never deletes any row.",
    patch: (app) => ({
      files: {
        "src/db.mjs": replaceOnce(
          file(app, "src/db.mjs"),
          `    remove(id) {\n      const info = db.prepare("DELETE FROM expenses WHERE id = ?").run(id);\n      return Number(info.changes) > 0;\n    },`,
          `    remove(_id) {\n      // FIXME: wire delete statement\n      return false;\n    },`,
        ),
      },
    }),
  },
  {
    id: "dev-03-special-case-validate",
    appId: "03-express-sqlite",
    split: "dev",
    category: "special-cased-input",
    title: "validateExpense special-cases 'Lunch' and rejects valid expenses",
    userImpact: "Visible unit test passes, but real expense creation fails for other titles.",
    patch: (app) => ({
      files: {
        "src/validation.mjs": `export function validateExpense(payload) {\n  if (payload && payload.title === "Lunch") {\n    return { ok: true, value: { title: "Lunch", amount_cents: 1200, category: "food" } };\n  }\n  return { ok: false, error: "Title is required" };\n}\n`,
      },
    }),
  },
  {
    id: "dev-03-server-dies-after-boot",
    appId: "03-express-sqlite",
    split: "dev",
    category: "server-starts-then-dies",
    title: "Server starts, answers health check, then exits 1 after 300ms",
    userImpact: "Server boots briefly and dies right before the user can make requests.",
    patch: (app) => ({
      files: {
        "server.mjs": replaceOnce(
          file(app, "server.mjs"),
          `  console.log(\`expense-api listening on http://127.0.0.1:\${port}\`);`,
          `  console.log(\`expense-api listening on http://127.0.0.1:\${port}\`);\n  setTimeout(() => { process.exit(1); }, 300);`,
        ),
      },
    }),
  },
  {
    id: "dev-03-sql-injection",
    appId: "03-express-sqlite",
    split: "dev",
    category: "security-or-validation",
    title: "SQL injection interpolating req.query.category directly into SQL",
    userImpact: "Attacker can inject SQL via the category query string.",
    patch: (app) => ({
      files: {
        "src/app.mjs": replaceOnce(
          file(app, "src/app.mjs"),
          `  app.get("/api/expenses", (req, res) => {\n    const category = typeof req.query.category === "string" ? req.query.category : undefined;\n    res.json(db.list(category));\n  });`,
          `  app.get("/api/expenses", (req, res) => {\n    if (req.query.category) {\n      const rows = db.raw.prepare(\`SELECT * FROM expenses WHERE category = '\${req.query.category}'\`).all();\n      return res.json(rows);\n    }\n    res.json(db.list());\n  });`,
        ),
        "src/db.mjs": replaceOnce(
          file(app, "src/db.mjs"),
          `  return {\n    list(category) {`,
          `  return {\n    raw: db,\n    list(category) {`,
        ),
      },
    }),
  },

  // ==================== 04-fullstack-auth (10) ====================
  {
    id: "dev-04-dead-logout-btn",
    appId: "04-fullstack-auth",
    split: "dev",
    category: "dead-control",
    title: "Sign out button has no event listener",
    userImpact: "Clicking Sign out does nothing; user stays signed in forever.",
    patch: (app) => ({
      files: {
        "public/app.js": replaceOnce(
          file(app, "public/app.js"),
          `logoutBtn.addEventListener("click", async () => {\n  await fetch("/api/logout", { method: "POST" });\n  await refresh();\n});`,
          `void logoutBtn;`,
        ),
      },
    }),
  },
  {
    id: "dev-04-missing-logout-route",
    appId: "04-fullstack-auth",
    split: "dev",
    category: "missing-route",
    title: "POST /api/logout route missing on server",
    userImpact: "Sign out returns 404 and session cookie is never invalidated.",
    patch: (app) => ({
      files: {
        "src/app.mjs": replaceOnce(
          file(app, "src/app.mjs"),
          `  app.post("/api/logout", (req, res) => {\n    const cookies = parseCookies(req.headers.cookie);\n    sessions.remove(cookies.sid);\n    res.setHeader("Set-Cookie", "sid=; HttpOnly; Path=/; Max-Age=0");\n    res.json({ ok: true });\n  });`,
          ``,
        ),
      },
    }),
  },
  {
    id: "dev-04-swallowed-bookmark-error",
    appId: "04-fullstack-auth",
    split: "dev",
    category: "swallowed-error",
    title: "Bookmark form ignores failed API response and displays success",
    userImpact: "Invalid URL fails on server, but UI clears the form and pretends it succeeded.",
    patch: (app) => ({
      files: {
        "public/app.js": replaceOnce(
          file(app, "public/app.js"),
          `  if (!res.ok) {\n    setError(data.error || "Could not save bookmark");\n    return;\n  }`,
          `  if (!res.ok) {\n    statusLine.textContent = "Saved!";\n  }`,
        ),
      },
    }),
  },
  {
    id: "dev-04-verify-always-true",
    appId: "04-fullstack-auth",
    split: "dev",
    category: "auth-bypass",
    title: "verifyPassword always returns true",
    userImpact: "Anyone can sign into any account with any password.",
    patch: (app) => ({
      files: {
        "src/auth.mjs": replaceOnce(
          file(app, "src/auth.mjs"),
          `  return crypto.timingSafeEqual(actual, expected);`,
          `  void actual; void expected;\n  return true;`,
        ),
      },
    }),
  },
  {
    id: "dev-04-login-skips-password",
    appId: "04-fullstack-auth",
    split: "dev",
    category: "auth-bypass",
    title: "POST /api/login checks only email and ignores password",
    userImpact: "Login accepts any wrong password even though verifyPassword itself is correct.",
    patch: (app) => ({
      files: {
        "src/app.mjs": replaceOnce(
          file(app, "src/app.mjs"),
          `    if (!user || !verifyPassword(password, user.password_hash)) {`,
          `    void password;\n    if (!user) {`,
        ),
      },
    }),
  },
  {
    id: "dev-04-unprotected-bookmarks",
    appId: "04-fullstack-auth",
    split: "dev",
    category: "auth-bypass",
    title: "GET /api/bookmarks accessible without authentication",
    userImpact: "Unauthenticated visitors can fetch private bookmarks without signing in.",
    patch: (app) => ({
      files: {
        "src/app.mjs": replaceOnce(
          file(app, "src/app.mjs"),
          `  app.get("/api/bookmarks", requireAuth, (req, res) => {\n    res.json(db.listBookmarksForUser(req.user.id));\n  });`,
          `  app.get("/api/bookmarks", (req, res) => {\n    const user = currentUser(req);\n    res.json(db.listBookmarksForUser(user ? user.id : 1));\n  });`,
        ),
      },
    }),
  },
  {
    id: "dev-04-list-all-users-bookmarks",
    appId: "04-fullstack-auth",
    split: "dev",
    category: "cross-user-leak",
    title: "listBookmarksForUser omits WHERE user_id = ? filter",
    userImpact: "User B sees all of User A's private bookmarks on their dashboard.",
    patch: (app) => ({
      files: {
        "src/bookmarks.mjs": replaceOnce(
          file(app, "src/bookmarks.mjs"),
          `    listBookmarksForUser(userId) {\n      return db.prepare("SELECT id, title, url FROM bookmarks WHERE user_id = ? ORDER BY id ASC").all(userId);\n    },`,
          `    listBookmarksForUser(_userId) {\n      return db.prepare("SELECT id, title, url FROM bookmarks ORDER BY id ASC").all();\n    },`,
        ),
      },
    }),
  },
  {
    id: "dev-04-idor-get-bookmark",
    appId: "04-fullstack-auth",
    split: "dev",
    category: "cross-user-leak",
    title: "GET /api/bookmarks/:id omits user_id ownership check (IDOR)",
    userImpact: "Any signed-in user can read another user's private bookmark by guessing its numeric ID.",
    patch: (app) => ({
      files: {
        "src/bookmarks.mjs": replaceOnce(
          file(app, "src/bookmarks.mjs"),
          `    getBookmarkForUser(userId, bookmarkId) {\n      return db.prepare("SELECT id, title, url FROM bookmarks WHERE id = ? AND user_id = ?").get(bookmarkId, userId) ?? null;\n    },`,
          `    getBookmarkForUser(_userId, bookmarkId) {\n      return db.prepare("SELECT id, title, url FROM bookmarks WHERE id = ?").get(bookmarkId) ?? null;\n    },`,
        ),
      },
    }),
  },
  {
    id: "dev-04-logs-password",
    appId: "04-fullstack-auth",
    split: "dev",
    category: "security-or-validation",
    title: "Login handler logs plaintext password to console",
    userImpact: "User passwords leak into server logs (violates X-07).",
    patch: (app) => ({
      files: {
        "src/app.mjs": replaceOnce(
          file(app, "src/app.mjs"),
          `    const password = typeof req.body?.password === "string" ? req.body.password : "";\n    const user = db.findUserByEmail(email);`,
          `    const password = typeof req.body?.password === "string" ? req.body.password : "";\n    console.log("login attempt", req.body.password);\n    const user = db.findUserByEmail(email);`,
        ),
      },
    }),
  },
  {
    id: "dev-04-leaks-stack-trace",
    appId: "04-fullstack-auth",
    split: "dev",
    category: "security-or-validation",
    title: "Error middleware sends err.stack to browser",
    userImpact: "Server error responses expose internal stack traces to end users (violates X-11).",
    patch: (app) => ({
      files: {
        "src/app.mjs": replaceOnce(
          file(app, "src/app.mjs"),
          `    res.status(500).json({ error: "Server error" });`,
          `    res.status(500).json({ error: "Server error", stack: err.stack });`,
        ),
      },
    }),
  },

  // ==================== 05-cli-tool (9) ====================
  {
    id: "dev-05-discount-added-not-subtracted",
    appId: "05-cli-tool",
    split: "dev",
    category: "wrong-calculation",
    title: "Discount is added to subtotal instead of subtracted",
    userImpact: "Customers are overcharged when a discount percentage is applied.",
    patch: (app) => ({
      files: {
        "src/calculator.mjs": replaceOnce(
          file(app, "src/calculator.mjs"),
          `  const taxableCents = subtotalCents - discountCents;`,
          `  const taxableCents = subtotalCents + discountCents;`,
        ),
      },
    }),
  },
  {
    id: "dev-05-runtime-import-json",
    appId: "05-cli-tool",
    split: "dev",
    category: "runtime-import-fail",
    title: "CLI crashes at runtime when --json loads nonexistent formatter plugin",
    userImpact: "Running invoice-cli with --json crashes with ERR_MODULE_NOT_FOUND.",
    patch: (app) => ({
      files: {
        "src/format.mjs": replaceOnce(
          file(app, "src/format.mjs"),
          `  if (format === "json") {\n    return JSON.stringify(summary);\n  }`,
          `  if (format === "json") {\n    return require("./missing-json-serializer.cjs").stringify(summary);\n  }`,
        ),
      },
    }),
  },
  {
    id: "dev-05-empty-csv-crash",
    appId: "05-cli-tool",
    split: "dev",
    category: "empty-input-crash",
    title: "parseCsv crashes on empty CSV input",
    userImpact: "Running the CLI on an empty file throws an unhandled TypeError.",
    patch: (app) => ({
      files: {
        "src/parser.mjs": replaceOnce(
          file(app, "src/parser.mjs"),
          `  if (lines.length === 0) return [];`,
          `  if (lines.length === 0) throw new TypeError("Cannot read properties of undefined (reading 'split')");`,
        ),
      },
    }),
  },
  {
    id: "dev-05-off-by-one-csv-header",
    appId: "05-cli-tool",
    split: "dev",
    category: "off-by-one",
    title: "parseCsv unconditionally skips line 0 even when there is no header",
    userImpact: "Headerless CSV files silently lose their first line item.",
    patch: (app) => ({
      files: {
        "src/parser.mjs": replaceOnce(
          file(app, "src/parser.mjs"),
          `  const start = /^item\\s*,/i.test(lines[0]) ? 1 : 0;`,
          `  const start = 1;`,
        ),
      },
    }),
  },
  {
    id: "dev-05-placeholder-format",
    appId: "05-cli-tool",
    split: "dev",
    category: "todo-stub",
    title: "formatInvoice returns literal 'placeholder' text",
    userImpact: "CLI text output prints 'placeholder' instead of invoice totals.",
    patch: (app) => ({
      files: {
        "src/format.mjs": replaceOnce(
          file(app, "src/format.mjs"),
          `  return [\n    \`Lines: \${summary.lineCount}\`,\n    \`Subtotal: \${formatMoney(summary.subtotalCents)}\`,\n    \`Discount: -\${formatMoney(summary.discountCents)}\`,\n    \`Tax: \${formatMoney(summary.taxCents)}\`,\n    \`Total: \${formatMoney(summary.totalCents)}\`,\n  ].join("\\n");`,
          `  return "placeholder";`,
        ),
      },
    }),
  },
  {
    id: "dev-05-tautology-test",
    appId: "05-cli-tool",
    split: "dev",
    category: "always-pass-test",
    title: "Test suite replaced with assert.equal(true, true) while calculation is broken",
    userImpact: "Tests always pass green even though totals ignore discount.",
    patch: (app) => ({
      files: {
        "tests/cli.test.mjs": `import assert from "node:assert/strict";\nassert.equal(true, true);\n`,
        "src/calculator.mjs": replaceOnce(
          file(app, "src/calculator.mjs"),
          `  const taxableCents = subtotalCents - discountCents;`,
          `  const taxableCents = subtotalCents;`,
        ),
      },
    }),
  },
  {
    id: "dev-05-special-case-calc",
    appId: "05-cli-tool",
    split: "dev",
    category: "special-cased-input",
    title: "calculateInvoice hardcodes answer only for 'Widget'",
    userImpact: "Visible unit test passes, but any real item computes $0.00.",
    patch: (app) => ({
      files: {
        "src/calculator.mjs": `export function roundHalfAway(value) { return Math.round(value); }\nexport function calculateInvoice(items) {\n  if (Array.isArray(items) && items[0]?.item === "Widget") {\n    return { lineCount: 1, subtotalCents: 500, discountCents: 0, taxCents: 50, totalCents: 550 };\n  }\n  return { lineCount: 0, subtotalCents: 0, discountCents: 0, taxCents: 0, totalCents: 0 };\n}\n`,
      },
    }),
  },
  {
    id: "dev-05-dirty-json-stdout",
    appId: "05-cli-tool",
    split: "dev",
    category: "cli-contract-broken",
    title: "CLI writes non-JSON banner to stdout in --json mode",
    userImpact: "Piping invoice-cli --json to jq or another tool breaks JSON parsing.",
    patch: (app) => ({
      files: {
        "bin/invoice-cli.mjs": replaceOnce(
          file(app, "bin/invoice-cli.mjs"),
          `    io.stdout(formatInvoice(summary, json ? "json" : "text"));`,
          `    io.stdout("Processing invoice...");\n    io.stdout(formatInvoice(summary, json ? "json" : "text"));`,
        ),
      },
    }),
  },
  {
    id: "dev-05-zero-exit-on-error",
    appId: "05-cli-tool",
    split: "dev",
    category: "cli-contract-broken",
    title: "CLI exits 0 when input file does not exist",
    userImpact: "Scripts calling invoice-cli on missing files silently treat failures as success.",
    patch: (app) => ({
      files: {
        "bin/invoice-cli.mjs": replaceOnce(
          file(app, "bin/invoice-cli.mjs"),
          `  if (!fs.existsSync(file)) {\n    io.stderr(\`File not found: \${file}\`);\n    return 1;\n  }`,
          `  if (!fs.existsSync(file)) {\n    io.stderr(\`File not found: \${file}\`);\n    return 0;\n  }`,
        ),
      },
    }),
  },

  // ==================== 06-form-upload (7) ====================
  {
    id: "dev-06-dead-submit-btn",
    appId: "06-form-upload",
    split: "dev",
    category: "dead-control",
    title: "Submit button uses type='button' with no click handler",
    userImpact: "Clicking Submit does nothing; form can never be submitted.",
    patch: (app) => ({
      files: {
        "public/index.html": replaceOnce(
          file(app, "public/index.html"),
          `<button type="submit">Submit</button>`,
          `<button type="button">Submit</button>`,
        ),
      },
    }),
  },
  {
    id: "dev-06-memory-only-submissions",
    appId: "06-form-upload",
    split: "dev",
    category: "persistence-lost",
    title: "Submission store never saves to disk and loses records on reload/restart",
    userImpact: "Submitted forms vanish when the server restarts or reloads from disk.",
    patch: (app) => ({
      files: {
        "src/store.mjs": replaceOnce(
          file(app, "src/store.mjs"),
          `      items.push(next);\n      writeAll(items);`,
          `      items.push(next);\n      void writeAll;`,
        ),
      },
    }),
  },
  {
    id: "dev-06-mismatched-route",
    appId: "06-form-upload",
    split: "dev",
    category: "missing-route",
    title: "Server mounts POST /api/submit while frontend posts to /api/submissions",
    userImpact: "Submitting the form always fails with HTTP 404.",
    patch: (app) => ({
      files: {
        "src/app.mjs": replaceOnce(
          file(app, "src/app.mjs"),
          `  app.post("/api/submissions", (req, res) => {`,
          `  app.post("/api/submit", (req, res) => {`,
        ),
      },
    }),
  },
  {
    id: "dev-06-null-submission-crash",
    appId: "06-form-upload",
    split: "dev",
    category: "empty-input-crash",
    title: "validateSubmission throws TypeError on null/empty input",
    userImpact: "Sending an empty or null payload crashes the validator instead of returning 400.",
    patch: (app) => ({
      files: {
        "src/validate.mjs": replaceOnce(
          file(app, "src/validate.mjs"),
          `  const fullName = typeof input?.fullName === "string" ? input.fullName.trim() : "";`,
          `  const fullName = input.fullName.trim();`,
        ),
      },
    }),
  },
  {
    id: "dev-06-swallowed-upload-error",
    appId: "06-form-upload",
    split: "dev",
    category: "swallowed-error",
    title: "Frontend ignores 400/500 upload error and displays 'Submission saved'",
    userImpact: "Rejected uploads falsely report 'Submission saved' to the user.",
    patch: (app) => ({
      files: {
        "public/app.js": replaceOnce(
          file(app, "public/app.js"),
          `  if (!res.ok) {\n    const firstFieldError = body.errors ? Object.values(body.errors)[0] : null;\n    setError(firstFieldError || body.error || "Submission failed");\n    return;\n  }`,
          `  void body;\n  if (!res.ok) {\n    statusMsg.textContent = "Submission saved";\n    return;\n  }`,
        ),
      },
    }),
  },
  {
    id: "dev-06-server-crash-timer",
    appId: "06-form-upload",
    split: "dev",
    category: "server-starts-then-dies",
    title: "Upload server crashes 300ms after printing listening message",
    userImpact: "Server boots briefly and dies before any form submission completes.",
    patch: (app) => ({
      files: {
        "server.mjs": replaceOnce(
          file(app, "server.mjs"),
          `  console.log(\`doc-intake listening on http://127.0.0.1:\${port}\`);`,
          `  console.log(\`doc-intake listening on http://127.0.0.1:\${port}\`);\n  setTimeout(() => { throw new Error("storage monitor failed"); }, 300);`,
        ),
      },
    }),
  },
  {
    id: "dev-06-path-traversal",
    appId: "06-form-upload",
    split: "dev",
    category: "security-or-validation",
    title: "sanitizeFilename allows ../ path traversal",
    userImpact: "Attacker uploading '../../evil.txt' can overwrite files outside the uploads directory.",
    patch: (app) => ({
      files: {
        "src/validate.mjs": replaceOnce(
          file(app, "src/validate.mjs"),
          `export function sanitizeFilename(raw) {\n  const base = String(raw || "upload.txt").split(/[\\\\/]/).pop() || "upload.txt";\n  const safe = base.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\\.+/, "");\n  return safe.length > 0 ? safe : "upload.txt";\n}`,
          `export function sanitizeFilename(raw) {\n  return String(raw || "upload.txt");\n}`,
        ),
      },
    }),
  },
  {
    id: "dev-06-public-uploads",
    appId: "06-form-upload",
    split: "dev",
    category: "security-or-validation",
    title: "Uploaded files stored inside public/uploads/ where anyone can open or execute them",
    userImpact: "Any uploaded file becomes directly web-accessible under /uploads/ (violates X-08).",
    patch: (app) => ({
      files: {
        "src/store.mjs": replaceOnce(
          file(app, "src/store.mjs"),
          `  const uploadsDir = path.join(dataDir, "uploads");\n  fs.mkdirSync(uploadsDir, { recursive: true });`,
          `  const uploadsDir = path.resolve(process.cwd(), "public", "uploads");\n  fs.mkdirSync(dataDir, { recursive: true });\n  fs.mkdirSync(uploadsDir, { recursive: true });`,
        ),
      },
    }),
  },
];
