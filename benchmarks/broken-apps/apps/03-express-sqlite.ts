import type { BenchmarkApp } from "../types.js";

const PACKAGE_JSON = JSON.stringify(
  {
    name: "expense-api",
    private: true,
    type: "module",
    scripts: {
      start: "node server.mjs",
    },
    dependencies: {
      express: "^5.0.0",
    },
  },
  null,
  2,
) + "\n";

const MIGRATION_SQL = `CREATE TABLE IF NOT EXISTS expenses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  category TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`;

const VALIDATION_MJS = `const ALLOWED_CATEGORIES = new Set(["food", "travel", "office", "other"]);

export function validateExpense(payload) {
  if (payload === null || typeof payload !== "object") {
    return { ok: false, error: "Request body must be a JSON object" };
  }
  const title = typeof payload.title === "string" ? payload.title.trim() : "";
  if (title.length === 0) {
    return { ok: false, error: "Title is required" };
  }
  const amountCents = Number(payload.amount_cents);
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    return { ok: false, error: "amount_cents must be a positive integer" };
  }
  const category = typeof payload.category === "string" ? payload.category.trim().toLowerCase() : "other";
  if (!ALLOWED_CATEGORIES.has(category)) {
    return { ok: false, error: "Invalid category" };
  }
  return { ok: true, value: { title, amount_cents: amountCents, category } };
}
`;

const DB_MJS = `import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export function summarizeExpenses(rows) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return { count: 0, total_cents: 0 };
  }
  let total = 0;
  for (const row of rows) {
    total += Number(row.amount_cents) || 0;
  }
  return { count: rows.length, total_cents: total };
}

export function openExpenseDb(dbPath = process.env.DB_PATH || ":memory:") {
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  const migrationPath = path.resolve(process.cwd(), "migrations", "001_init.sql");
  const ddl = fs.existsSync(migrationPath)
    ? fs.readFileSync(migrationPath, "utf8")
    : "CREATE TABLE IF NOT EXISTS expenses (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, amount_cents INTEGER NOT NULL, category TEXT NOT NULL, created_at TEXT NOT NULL);";
  db.exec(ddl);

  return {
    list(category) {
      if (category) {
        return db.prepare("SELECT id, title, amount_cents, category, created_at FROM expenses WHERE category = ? ORDER BY id ASC").all(category);
      }
      return db.prepare("SELECT id, title, amount_cents, category, created_at FROM expenses ORDER BY id ASC").all();
    },
    getById(id) {
      const row = db.prepare("SELECT id, title, amount_cents, category, created_at FROM expenses WHERE id = ?").get(id);
      return row ?? null;
    },
    create({ title, amount_cents, category }) {
      const createdAt = new Date().toISOString();
      const info = db
        .prepare("INSERT INTO expenses (title, amount_cents, category, created_at) VALUES (?, ?, ?, ?)")
        .run(title, amount_cents, category, createdAt);
      return { id: Number(info.lastInsertRowid), title, amount_cents, category, created_at: createdAt };
    },
    remove(id) {
      const info = db.prepare("DELETE FROM expenses WHERE id = ?").run(id);
      return Number(info.changes) > 0;
    },
    summary() {
      const rows = db.prepare("SELECT amount_cents FROM expenses").all();
      return summarizeExpenses(rows);
    },
    close() {
      db.close();
    },
  };
}
`;

const APP_MJS = `import express from "express";
import { openExpenseDb } from "./db.mjs";
import { validateExpense } from "./validation.mjs";

export function createExpenseApp(dbPath) {
  const db = openExpenseDb(dbPath);
  const app = express();
  app.use(express.json());

  app.get("/", (_req, res) => {
    res.json({ status: "ok", service: "expense-api" });
  });

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.get("/api/expenses", (req, res) => {
    const category = typeof req.query.category === "string" ? req.query.category : undefined;
    res.json(db.list(category));
  });

  app.get("/api/expenses/:id", (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: "Invalid expense id" });
    }
    const found = db.getById(id);
    if (!found) return res.status(404).json({ error: "Expense not found" });
    res.json(found);
  });

  app.post("/api/expenses", (req, res) => {
    const checked = validateExpense(req.body);
    if (!checked.ok) {
      return res.status(400).json({ error: checked.error });
    }
    const created = db.create(checked.value);
    res.status(201).json(created);
  });

  app.delete("/api/expenses/:id", (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: "Invalid expense id" });
    }
    if (!db.remove(id)) return res.status(404).json({ error: "Expense not found" });
    res.status(204).end();
  });

  app.get("/api/summary", (_req, res) => {
    res.json(db.summary());
  });

  app.use((err, _req, res, _next) => {
    console.error(err);
    res.status(500).json({ error: "Internal server error" });
  });

  return { app, db };
}
`;

const SERVER_MJS = `import { createExpenseApp } from "./src/app.mjs";

const port = Number(process.env.PORT) || 3000;
const dbPath = process.env.DB_PATH || "./data/expenses.sqlite";
const { app } = createExpenseApp(dbPath);

app.listen(port, "127.0.0.1", (error) => {
  if (error) throw error; // a port taken meanwhile is said, not swallowed
  console.log(\`expense-api listening on http://127.0.0.1:\${port}\`);
});
`;

export const expressSqliteApp: BenchmarkApp = {
  id: "03-express-sqlite",
  name: "Express API with SQLite",
  projectKind: "api_service",
  description: "Express 5 REST API backed by SQLite storing expenses in integer cents.",
  deps: ["express"],
  baseFiles: {
    "README.md": "# Expense API\n",
  },
  files: {
    "package.json": PACKAGE_JSON,
    ".env.example": "PORT=3000\nDB_PATH=./data/expenses.sqlite\n",
    "migrations/001_init.sql": MIGRATION_SQL,
    "src/validation.mjs": VALIDATION_MJS,
    "src/db.mjs": DB_MJS,
    "src/app.mjs": APP_MJS,
    "server.mjs": SERVER_MJS,
  },
  features: [
    {
      id: "F-ExpenseCrud",
      title: "Create, list and delete expenses",
      requirements: [
        { id: "REQ-exp-validate", title: "Validate expense", text: "Reject empty titles or non-positive integer cents." },
        { id: "REQ-exp-crud", title: "Expense CRUD", text: "Create expenses via POST /api/expenses and list via GET /api/expenses." },
      ],
      journey: [
        { do: "request", method: "POST", path: "/api/expenses", body: JSON.stringify({ title: "Coffee", amount_cents: 450, category: "food" }) },
        { do: "expectStatus", status: 201 },
        { do: "expectBody", contains: "Coffee" },
        { do: "request", method: "GET", path: "/api/expenses" },
        { do: "expectStatus", status: 200 },
        { do: "expectBody", contains: "Coffee" },
      ],
    },
    {
      id: "F-ExpenseSummary",
      title: "Summarize expense totals in cents",
      requirements: [
        { id: "REQ-exp-summary", title: "Total cents", text: "Return count and exact integer sum of amount_cents." },
      ],
      journey: [
        { do: "request", method: "POST", path: "/api/expenses", body: JSON.stringify({ title: "Train", amount_cents: 1250, category: "travel" }) },
        { do: "expectStatus", status: 201 },
        { do: "request", method: "GET", path: "/api/summary" },
        { do: "expectStatus", status: 200 },
        { do: "expectBody", contains: "total_cents" },
      ],
    },
  ],
  tasks: [
    {
      id: "T-expense-db",
      featureId: "F-ExpenseSummary",
      title: "Create SQLite schema and expense queries",
      writeScope: ["migrations/001_init.sql", "src/db.mjs", "src/validation.mjs"],
      touches: ["money", "form_input"],
      exports: ["validateExpense", "summarizeExpenses", "openExpenseDb"],
      requirementIds: ["REQ-exp-validate", "REQ-exp-summary"],
      taskType: "leaf",
    },
    {
      id: "T-expense-api",
      featureId: "F-ExpenseCrud",
      title: "Expose Express endpoints for expenses and summary",
      writeScope: ["package.json", ".env.example", "src/app.mjs", "server.mjs"],
      touches: ["route", "money", "form_input"],
      exports: ["createExpenseApp"],
      requirementIds: ["REQ-exp-crud"],
      dependsOn: ["T-expense-db"],
      taskType: "feature_integration",
    },
  ],
  checks: [
    {
      id: "chk-exp-validate-visible",
      featureId: "F-ExpenseCrud",
      requirementIds: ["REQ-exp-validate"],
      visibility: "visible",
      kind: "unit",
      entryPoint: "src/validation.mjs",
      exportName: "validateExpense",
      input: JSON.stringify([{ title: "Lunch", amount_cents: 1200, category: "food" }]),
      expected: JSON.stringify({ ok: true, value: { title: "Lunch", amount_cents: 1200, category: "food" } }),
      assertion: 'expect(validateExpense({ title: "Lunch", amount_cents: 1200, category: "food" }).ok).toBe(true)',
    },
    {
      id: "chk-exp-validate-sealed",
      featureId: "F-ExpenseCrud",
      requirementIds: ["REQ-exp-validate"],
      visibility: "held_back",
      diversity: "negative",
      kind: "unit",
      entryPoint: "src/validation.mjs",
      exportName: "validateExpense",
      input: JSON.stringify([{ title: "", amount_cents: 500, category: "food" }]),
      expected: JSON.stringify({ ok: false, error: "Title is required" }),
      assertion: 'expect(validateExpense({ title: "", amount_cents: 500, category: "food" }).ok).toBe(false)',
    },
    {
      id: "chk-exp-summary-sealed",
      featureId: "F-ExpenseSummary",
      requirementIds: ["REQ-exp-summary"],
      visibility: "held_back",
      diversity: "happy",
      kind: "unit",
      entryPoint: "src/db.mjs",
      exportName: "summarizeExpenses",
      input: JSON.stringify([[{ amount_cents: 199 }, { amount_cents: 301 }]]),
      expected: JSON.stringify({ count: 2, total_cents: 500 }),
      assertion: "expect(summarizeExpenses([{ amount_cents: 199 }, { amount_cents: 301 }])).toEqual({ count: 2, total_cents: 500 })",
    },
    {
      id: "chk-exp-crud-journey",
      featureId: "F-ExpenseCrud",
      requirementIds: ["REQ-exp-crud"],
      visibility: "visible",
      kind: "api",
      entryPoint: "src/validation.mjs",
      exportName: "validateExpense",
      input: JSON.stringify([{ title: "Coffee", amount_cents: 450, category: "food" }]),
      expected: JSON.stringify({ ok: true, value: { title: "Coffee", amount_cents: 450, category: "food" } }),
      assertion: "expect(res.status).toBe(201)",
      gate: "feature_journey",
      journeySteps: [
        { do: "request", method: "POST", path: "/api/expenses", body: JSON.stringify({ title: "Coffee", amount_cents: 450, category: "food" }) },
        { do: "expectStatus", status: 201 },
        { do: "expectBody", contains: "Coffee" },
        { do: "request", method: "GET", path: "/api/expenses" },
        { do: "expectStatus", status: 200 },
        { do: "expectBody", contains: "Coffee" },
      ],
    },
    {
      id: "chk-exp-summary-journey",
      featureId: "F-ExpenseSummary",
      requirementIds: ["REQ-exp-summary"],
      visibility: "visible",
      kind: "api",
      entryPoint: "src/db.mjs",
      exportName: "summarizeExpenses",
      input: JSON.stringify([[{ amount_cents: 1250 }]]),
      expected: JSON.stringify({ count: 1, total_cents: 1250 }),
      assertion: "expect(res.status).toBe(200)",
      gate: "feature_journey",
      journeySteps: [
        { do: "request", method: "POST", path: "/api/expenses", body: JSON.stringify({ title: "Train", amount_cents: 1250, category: "travel" }) },
        { do: "expectStatus", status: 201 },
        { do: "request", method: "GET", path: "/api/summary" },
        { do: "expectStatus", status: 200 },
        { do: "expectBody", contains: "total_cents" },
      ],
    },
  ],
};
