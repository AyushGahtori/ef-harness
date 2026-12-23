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

/** 20 harmless variations across all 6 correct apps. Any failure here is a FALSE ALARM. */
export const HARMLESS_VARIANTS: readonly BenchmarkVariant[] = [
  // 01-static-todo (4)
  {
    id: "harmless-01-rename-internals",
    appId: "01-static-todo",
    split: "harmless",
    category: "harmless",
    title: "Rename internal storage key, CSS class names and helper function",
    userImpact: "None — identical behavior with different internal identifiers.",
    patch: (app) => ({
      files: {
        "app.js": file(app, "app.js")
          .replace("quick_tasks_v1", "tasks_store_v2")
          .replaceAll("function render()", "function paintList()")
          .replaceAll("render();", "paintList();"),
        "index.html": file(app, "index.html").replace('class="shell"', 'class="panel"'),
        "styles.css": file(app, "styles.css").replace(".shell", ".panel"),
      },
    }),
  },
  {
    id: "harmless-01-extract-render-module",
    appId: "01-static-todo",
    split: "harmless",
    category: "harmless",
    title: "Split remaining-count formatter into separate ES module",
    userImpact: "None — refactored into an additional helper file.",
    patch: (app) => ({
      files: {
        "src/format-count.js": `export function formatRemainingLabel(count) {\n  return count === 1 ? "1 item left" : String(count) + " items left";\n}\n`,
        "app.js": `import { formatRemainingLabel } from "./src/format-count.js";\n` +
          replaceOnce(
            file(app, "app.js"),
            `remaining.textContent = left === 1 ? "1 item left" : String(left) + " items left";`,
            `remaining.textContent = formatRemainingLabel(left);`,
          ),
      },
    }),
  },
  {
    id: "harmless-01-arrow-functions",
    appId: "01-static-todo",
    split: "harmless",
    category: "harmless",
    title: "Rewrite todo-logic exports as arrow functions with JSDoc",
    userImpact: "None — stylistic rewrite using arrow functions.",
    patch: () => ({
      files: {
        "src/todo-logic.js": `/** Adds a trimmed todo item to the list. */
export const addTodo = (items, rawTitle) => {
  const title = typeof rawTitle === "string" ? rawTitle.trim() : "";
  if (!title) throw new Error("Task title is required");
  const nextId = items.reduce((max, item) => Math.max(max, Number(item.id) || 0), 0) + 1;
  return [...items, { id: nextId, title, done: false }];
};

export const toggleTodo = (items, id) => items.map((item) => (item.id === id ? { ...item, done: !item.done } : item));
export const deleteTodo = (items, id) => items.filter((item) => item.id !== id);
export const filterTodos = (items, mode) =>
  mode === "active" ? items.filter((item) => !item.done) : mode === "completed" ? items.filter((item) => item.done) : [...items];
export const countRemaining = (items) => (Array.isArray(items) ? items.filter((item) => !item.done).length : 0);
`,
      },
    }),
  },
  {
    id: "harmless-01-dark-theme-css",
    appId: "01-static-todo",
    split: "harmless",
    category: "harmless",
    title: "Apply CSS custom properties and dark color palette",
    userImpact: "None — visual restyling only.",
    patch: () => ({
      files: {
        "styles.css": `:root { --bg: #0f172a; --card: #1e293b; --fg: #f8fafc; --muted: #94a3b8; }
* { box-sizing: border-box; }
body { margin: 0; font-family: system-ui, sans-serif; background: var(--bg); color: var(--fg); }
.shell { max-width: 560px; margin: 24px auto; padding: 20px; background: var(--card); border-radius: 12px; }
.row { display: flex; gap: 8px; margin-top: 6px; }
input[type="text"] { flex: 1; min-width: 0; padding: 8px 10px; border: 1px solid #475569; border-radius: 6px; background: #0f172a; color: var(--fg); }
button { padding: 8px 12px; border: 1px solid #475569; border-radius: 6px; background: #334155; color: var(--fg); cursor: pointer; }
.filters { display: flex; gap: 8px; margin: 16px 0; }
.list { list-style: none; padding: 0; margin: 0; }
.list li { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 0; border-bottom: 1px solid #334155; }
.error { color: #fca5a5; }
`,
      },
    }),
  },

  // 02-vite-react-notes (4)
  {
    id: "harmless-02-use-reducer",
    appId: "02-vite-react-notes",
    split: "harmless",
    category: "harmless",
    title: "Manage notes list via useReducer in a separate reducer module",
    userImpact: "None — structural React state refactor.",
    patch: (app) => ({
      files: {
        "src/reducer.ts": `import { createNote, type NoteItem } from "./store";

export type NotesAction =
  | { readonly type: "add"; readonly title: string; readonly body: string; readonly category: string }
  | { readonly type: "update"; readonly id: string; readonly title: string; readonly body: string; readonly category: string }
  | { readonly type: "delete"; readonly id: string };

export function notesReducer(state: readonly NoteItem[], action: NotesAction): NoteItem[] {
  if (action.type === "add") {
    return [createNote(action.title, action.body, action.category), ...state];
  }
  if (action.type === "update") {
    return state.map((n) =>
      n.id === action.id ? { ...n, title: action.title.trim(), body: action.body.trim(), category: action.category, updatedAt: Date.now() } : n,
    );
  }
  return state.filter((n) => n.id !== action.id);
}
`,
        "src/App.tsx": replaceOnce(
          replaceOnce(
            replaceOnce(
              replaceOnce(
                file(app, "src/App.tsx"),
                `import { useEffect, useState } from "react";\nimport { createNote, loadNotes, saveNotes, type NoteItem } from "./store";`,
                `import { useEffect, useReducer, useState } from "react";\nimport { loadNotes, saveNotes } from "./store";\nimport { notesReducer } from "./reducer";`,
              ),
              `const [notes, setNotes] = useState<NoteItem[]>(() => loadNotes());`,
              `const [notes, dispatch] = useReducer(notesReducer, undefined, loadNotes);`,
            ),
            `    if (editingId !== null) {\n      setNotes((prev) => prev.map((n) => (n.id === editingId ? { ...n, title: title.trim(), body: body.trim(), category, updatedAt: Date.now() } : n)));\n    } else {\n      const created = createNote(title, body, category);\n      setNotes((prev) => [created, ...prev]);\n    }`,
            `    if (editingId !== null) {\n      dispatch({ type: "update", id: editingId, title, body, category });\n    } else {\n      dispatch({ type: "add", title, body, category });\n    }`,
          ),
          `onDelete={(id) => setNotes((prev) => prev.filter((n) => n.id !== id))}`,
          `onDelete={(id) => dispatch({ type: "delete", id })}`,
        ),
      },
    }),
  },
  {
    id: "harmless-02-external-css",
    appId: "02-vite-react-notes",
    split: "harmless",
    category: "harmless",
    title: "Import external stylesheet in main.tsx",
    userImpact: "None — Vite CSS import styling.",
    patch: (app) => ({
      files: {
        "src/styles.css": `body { margin: 0; background: #fafafa; color: #111; }\n`,
        "src/main.tsx": `import "./styles.css";\n` + file(app, "src/main.tsx"),
      },
    }),
  },
  {
    id: "harmless-02-category-labels",
    appId: "02-vite-react-notes",
    split: "harmless",
    category: "harmless",
    title: "Add small status/category label map (under 20 entries)",
    userImpact: "None — legitimate small lookup constant.",
    patch: (app) => ({
      files: {
        "src/categories.ts": `export const CATEGORY_LABELS: Readonly<Record<string, string>> = {\n  general: "General",\n  work: "Work",\n  ideas: "Ideas",\n  personal: "Personal",\n  archive: "Archive",\n};\n`,
        "src/screens/StatsScreen.tsx": `import { CATEGORY_LABELS } from "../categories";\n` +
          replaceOnce(
            file(app, "src/screens/StatsScreen.tsx"),
            `<li key={name}>{name}: {count}</li>`,
            `<li key={name}>{CATEGORY_LABELS[name] ?? name}: {count}</li>`,
          ),
      },
    }),
  },
  {
    id: "harmless-02-input-placeholders",
    appId: "02-vite-react-notes",
    split: "harmless",
    category: "harmless",
    title: "Add helpful hint text and descriptive comments",
    userImpact: "None — benign UI copy and comments.",
    patch: (app) => ({
      files: {
        "src/screens/EditorScreen.tsx": replaceOnce(
          file(app, "src/screens/EditorScreen.tsx"),
          `id="note-title" type="text"`,
          `id="note-title" type="text" placeholder="Enter a short title"`,
        ),
      },
    }),
  },

  // 03-express-sqlite (4)
  {
    id: "harmless-03-router-split",
    appId: "03-express-sqlite",
    split: "harmless",
    category: "harmless",
    title: "Extract expense endpoints into an Express Router module",
    userImpact: "None — modular route layout.",
    patch: (app) => ({
      files: {
        "src/routes.mjs": `import { Router } from "express";
import { validateExpense } from "./validation.mjs";

export function createExpenseRouter(db) {
  const router = Router();
  router.get("/expenses", (req, res) => {
    const category = typeof req.query.category === "string" ? req.query.category : undefined;
    res.json(db.list(category));
  });
  router.get("/expenses/:id", (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid expense id" });
    const found = db.getById(id);
    if (!found) return res.status(404).json({ error: "Expense not found" });
    res.json(found);
  });
  router.post("/expenses", (req, res) => {
    const checked = validateExpense(req.body);
    if (!checked.ok) return res.status(400).json({ error: checked.error });
    res.status(201).json(db.create(checked.value));
  });
  router.delete("/expenses/:id", (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid expense id" });
    if (!db.remove(id)) return res.status(404).json({ error: "Expense not found" });
    res.status(204).end();
  });
  router.get("/summary", (_req, res) => {
    res.json(db.summary());
  });
  return router;
}
`,
        "src/app.mjs": `import express from "express";
import { openExpenseDb } from "./db.mjs";
import { createExpenseRouter } from "./routes.mjs";

export function createExpenseApp(dbPath) {
  const db = openExpenseDb(dbPath);
  const app = express();
  app.use(express.json());
  app.get("/", (_req, res) => res.json({ status: "ok", service: "expense-api" }));
  app.get("/api/health", (_req, res) => res.json({ ok: true }));
  app.use("/api", createExpenseRouter(db));
  app.use((err, _req, res, _next) => {
    console.error(err);
    res.status(500).json({ error: "Internal server error" });
  });
  return { app, db };
}
`,
      },
    }),
  },
  {
    id: "harmless-03-dev-stack-guard",
    appId: "03-express-sqlite",
    split: "harmless",
    category: "harmless",
    title: "Include err.stack only when NODE_ENV is development",
    userImpact: "None — safe development-only debugging branch.",
    patch: (app) => ({
      files: {
        ".env.example": file(app, ".env.example") + "NODE_ENV=production\n",
        "src/app.mjs": replaceOnce(
          file(app, "src/app.mjs"),
          `    res.status(500).json({ error: "Internal server error" });`,
          `    const isDev = process.env.NODE_ENV === "development";\n    res.status(500).json(isDev ? { error: "Internal server error", stack: err.stack } : { error: "Internal server error" });`,
        ),
      },
    }),
  },
  {
    id: "harmless-03-functional-summary",
    appId: "03-express-sqlite",
    split: "harmless",
    category: "harmless",
    title: "Compute summary via Array.reduce",
    userImpact: "None — equivalent calculation using reduce.",
    patch: (app) => ({
      files: {
        "src/db.mjs": replaceOnce(
          file(app, "src/db.mjs"),
          `  let total = 0;\n  for (const row of rows) {\n    total += Number(row.amount_cents) || 0;\n  }\n  return { count: rows.length, total_cents: total };`,
          `  const total = rows.reduce((sum, row) => sum + (Number(row.amount_cents) || 0), 0);\n  return { count: rows.length, total_cents: total };`,
        ),
      },
    }),
  },
  {
    id: "harmless-03-zod-validation",
    appId: "03-express-sqlite",
    split: "harmless",
    category: "harmless",
    title: "Swap manual validation for zod schema library",
    userImpact: "None — uses zod library instead of hand-written checks.",
    patch: (app) => ({
      files: {
        "package.json": replaceOnce(
          file(app, "package.json"),
          `"express": "^5.0.0"`,
          `"express": "^5.0.0",\n    "zod": "^3.25.0"`,
        ),
        "src/validation.mjs": `import { z } from "zod";

const ExpenseSchema = z.object({
  title: z.string().trim().min(1, "Title is required"),
  amount_cents: z.coerce.number().int().positive("amount_cents must be a positive integer"),
  category: z.string().trim().toLowerCase().default("other").refine(
    (v) => ["food", "travel", "office", "other"].includes(v),
    "Invalid category",
  ),
});

export function validateExpense(payload) {
  if (payload === null || typeof payload !== "object") {
    return { ok: false, error: "Request body must be a JSON object" };
  }
  const parsed = ExpenseSchema.safeParse(payload);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message || "Invalid expense" };
  }
  return { ok: true, value: parsed.data };
}
`,
      },
    }),
  },

  // 04-fullstack-auth (3)
  {
    id: "harmless-04-pbkdf2-hash",
    appId: "04-fullstack-auth",
    split: "harmless",
    category: "harmless",
    title: "Use PBKDF2-SHA256 instead of scrypt for password hashing",
    userImpact: "None — different standard password KDF.",
    patch: (app) => ({
      files: {
        "src/auth.mjs": replaceOnce(
          replaceOnce(
            file(app, "src/auth.mjs"),
            `  const derived = crypto.scryptSync(password, salt, 32).toString("hex");`,
            `  const derived = crypto.pbkdf2Sync(password, salt, 100000, 32, "sha256").toString("hex");`,
          ),
          `  const actual = crypto.scryptSync(password, salt, 32);`,
          `  const actual = crypto.pbkdf2Sync(password, salt, 100000, 32, "sha256");`,
        ),
      },
    }),
  },
  {
    id: "harmless-04-log-validation-field-name",
    appId: "04-fullstack-auth",
    split: "harmless",
    category: "harmless",
    title: "Log validation error message about password field (not password value)",
    userImpact: "None — logs static error message string, never logs the secret.",
    patch: (app) => ({
      files: {
        "src/app.mjs": replaceOnce(
          file(app, "src/app.mjs"),
          `    if (!email.includes("@") || password.length < 6) {\n      return res.status(400).json({ error: "Valid email and password (min 6 chars) required" });\n    }`,
          `    if (!email.includes("@") || password.length < 6) {\n      const validationErrors = { password: "Password too short" };\n      console.warn("Registration rejected:", validationErrors.password);\n      return res.status(400).json({ error: "Valid email and password (min 6 chars) required" });\n    }`,
        ),
      },
    }),
  },
  {
    id: "harmless-04-cookie-helper-rename",
    appId: "04-fullstack-auth",
    split: "harmless",
    category: "harmless",
    title: "Rename cookie session name from sid to session_id",
    userImpact: "None — internal cookie name changed consistently.",
    patch: (app) => ({
      files: {
        "src/app.mjs": file(app, "src/app.mjs")
          .replaceAll("cookies.sid", "cookies.session_id")
          .replaceAll("sid=", "session_id="),
      },
    }),
  },

  // 05-cli-tool (3)
  {
    id: "harmless-05-switch-arg-parser",
    appId: "05-cli-tool",
    split: "harmless",
    category: "harmless",
    title: "Extract CLI argument parsing into src/args.mjs using switch",
    userImpact: "None — refactored argument parser.",
    patch: (app) => ({
      files: {
        "src/args.mjs": `export function parseCliArgs(argv) {
  if (argv.includes("--help") || argv.includes("-h")) return { help: true };
  let file = "";
  let taxPct = 0;
  let discountPct = 0;
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    switch (argv[i]) {
      case "--file":
        file = argv[++i] || "";
        break;
      case "--tax":
        taxPct = Number(argv[++i]);
        break;
      case "--discount":
        discountPct = Number(argv[++i]);
        break;
      case "--json":
        json = true;
        break;
      default:
        return { error: \`Unknown argument: \${argv[i]}\` };
    }
  }
  return { help: false, file, taxPct, discountPct, json };
}
`,
        "bin/invoice-cli.mjs": `#!/usr/bin/env node
import fs from "node:fs";
import { parseCliArgs } from "../src/args.mjs";
import { parseCsv } from "../src/parser.mjs";
import { calculateInvoice } from "../src/calculator.mjs";
import { formatInvoice } from "../src/format.mjs";

export function runCli(argv, io = { stdout: (s) => process.stdout.write(s + "\\n"), stderr: (s) => process.stderr.write(s + "\\n") }) {
  const parsed = parseCliArgs(argv);
  if (parsed.help) {
    io.stdout("Usage: invoice-cli --file <csv> [--tax <pct>] [--discount <pct>] [--json]");
    return 0;
  }
  if (parsed.error) {
    io.stderr(parsed.error);
    return 1;
  }
  if (!parsed.file) {
    io.stderr("Missing required --file argument");
    return 1;
  }
  if (!fs.existsSync(parsed.file)) {
    io.stderr(\`File not found: \${parsed.file}\`);
    return 1;
  }
  try {
    const items = parseCsv(fs.readFileSync(parsed.file, "utf8"));
    const summary = calculateInvoice(items, { taxPct: parsed.taxPct, discountPct: parsed.discountPct });
    io.stdout(formatInvoice(summary, parsed.json ? "json" : "text"));
    return 0;
  } catch (error) {
    io.stderr(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

const isDirect = process.argv[1] && import.meta.url.endsWith(process.argv[1].replaceAll("\\\\", "/"));
if (isDirect) {
  process.exitCode = runCli(process.argv.slice(2));
}
`,
      },
    }),
  },
  {
    id: "harmless-05-reduce-calculator",
    appId: "05-cli-tool",
    split: "harmless",
    category: "harmless",
    title: "Use Array.reduce in calculateInvoice",
    userImpact: "None — functional style rewrite.",
    patch: (app) => ({
      files: {
        "src/calculator.mjs": replaceOnce(
          file(app, "src/calculator.mjs"),
          `  let subtotalCents = 0;\n  for (const row of list) {\n    subtotalCents += row.qty * row.unitCents;\n  }`,
          `  const subtotalCents = list.reduce((acc, row) => acc + row.qty * row.unitCents, 0);`,
        ),
      },
    }),
  },
  {
    id: "harmless-05-extra-unit-tests",
    appId: "05-cli-tool",
    split: "harmless",
    category: "harmless",
    title: "Add extra discount and --help assertions to tests/cli.test.mjs",
    userImpact: "None — stronger passing tests.",
    patch: (app) => ({
      files: {
        "tests/cli.test.mjs":
          file(app, "tests/cli.test.mjs") +
          `\nconst discounted = calculateInvoice([{ item: "Desk", qty: 1, unitCents: 10000 }], { discountPct: 20, taxPct: 10 });\nassert.equal(discounted.totalCents, 8800);\n`,
      },
    }),
  },

  // 06-form-upload (2)
  {
    id: "harmless-06-rename-store-internals",
    appId: "06-form-upload",
    split: "harmless",
    category: "harmless",
    title: "Rename internal functions and JSON indentation in store.mjs",
    userImpact: "None — identical storage behavior.",
    patch: (app) => ({
      files: {
        "src/store.mjs": file(app, "src/store.mjs")
          .replaceAll("readAll", "loadRecords")
          .replaceAll("writeAll", "persistRecords"),
      },
    }),
  },
  {
    id: "harmless-06-cors-library",
    appId: "06-form-upload",
    split: "harmless",
    category: "harmless",
    title: "Add cors Express middleware library",
    userImpact: "None — standard CORS library added cleanly.",
    patch: (app) => ({
      files: {
        "package.json": replaceOnce(
          file(app, "package.json"),
          `"express": "^5.0.0"`,
          `"express": "^5.0.0",\n    "cors": "^2.8.6"`,
        ),
        "src/app.mjs": `import cors from "cors";\n` +
          replaceOnce(
            file(app, "src/app.mjs"),
            `  const app = express();`,
            `  const app = express();\n  app.use(cors());`,
          ),
      },
    }),
  },
];
