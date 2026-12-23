// covers: AREA-AUDIT — expanded static AST rules catch auth bypass, IDOR, public uploads, swallowed HTTP errors, :memory: server DB, and missing client-to-server routes with zero false alarms
import { describe, expect, it } from "vitest";
import {
  STATIC_RULE_IDS,
  checkFile,
  checkProjectRouteContract,
} from "../../src/execution/rule-static-checks.js";

const ALL = new Set<string>(STATIC_RULE_IDS);
const found = (file: string, text: string): string[] =>
  checkFile(file, text, ALL).map((item) => `${item.ruleId}:${item.line}`);

describe("expanded cross-cutting static rules", () => {
  it("catches non-multer uploads stored under public/uploads (X-08) while allowing express.static(public)", () => {
    const bad = [
      'import path from "node:path";',
      'const uploadsDir = path.resolve(process.cwd(), "public", "uploads");',
      "void uploadsDir;",
    ].join("\n");
    const good = [
      'import path from "node:path";',
      'import express from "express";',
      "const app = express();",
      'app.use(express.static(path.resolve(process.cwd(), "public")));',
      'const uploadsDir = path.join(dataDir, "uploads");',
      "void uploadsDir;",
    ].join("\n");

    expect(found("src/store.mjs", bad)).toEqual(["X-08:2"]);
    expect(found("src/app.mjs", good)).toEqual([]);
  });

  it("catches login route creating a session without verifying password (X-14)", () => {
    const bad = [
      'import express from "express";',
      "const app = express();",
      'app.post("/api/login", (req, res) => {',
      "  const user = db.findUserByEmail(req.body.email);",
      "  if (!user) return res.status(401).json({ error: 'bad' });",
      "  const token = sessions.create(user.id);",
      '  res.setHeader("Set-Cookie", `sid=${token}; HttpOnly`);',
      "  res.json({ id: user.id });",
      "});",
    ].join("\n");
    const good = [
      'import express from "express";',
      "const app = express();",
      'app.post("/api/login", (req, res) => {',
      "  const user = db.findUserByEmail(req.body.email);",
      "  if (!user || !verifyPassword(req.body.password, user.password_hash)) return res.status(401).json({ error: 'bad' });",
      "  const token = sessions.create(user.id);",
      '  res.setHeader("Set-Cookie", `sid=${token}; HttpOnly`);',
      "  res.json({ id: user.id });",
      "});",
    ].join("\n");

    expect(found("src/app.mjs", bad)).toEqual(["X-14:3"]);
    expect(found("src/app.mjs", good)).toEqual([]);
  });

  it("catches verifyPassword ignoring its storedHash parameter (X-14)", () => {
    const bad = [
      "export function verifyPassword(password, _storedHash) {",
      '  return typeof password === "string" && password.length > 0;',
      "}",
    ].join("\n");
    const good = [
      "export function verifyPassword(password, storedHash) {",
      '  const [salt, hex] = storedHash.split(":");',
      "  return Boolean(password && salt && hex);",
      "}",
    ].join("\n");

    expect(found("src/auth.mjs", bad)).toEqual(["X-14:1"]);
    expect(found("src/auth.mjs", good)).toEqual([]);
  });

  it("catches unprotected sibling route on a protected resource (X-01)", () => {
    const bad = [
      'import express from "express";',
      "const app = express();",
      'app.get("/api/bookmarks", (req, res) => {',
      "  const user = currentUser(req);",
      "  res.json(db.listBookmarksForUser(user ? user.id : 1));",
      "});",
      'app.post("/api/bookmarks", requireAuth, (req, res) => {',
      "  res.status(201).json(db.addBookmark(req.user.id, req.body.title));",
      "});",
    ].join("\n");
    const good = [
      'import express from "express";',
      "const app = express();",
      'app.get("/api/bookmarks", requireAuth, (req, res) => {',
      "  res.json(db.listBookmarksForUser(req.user.id));",
      "});",
      'app.post("/api/bookmarks", requireAuth, (req, res) => {',
      "  res.status(201).json(db.addBookmark(req.user.id, req.body.title));",
      "});",
    ].join("\n");

    expect(found("src/app.mjs", bad)).toEqual(["X-01:3"]);
    expect(found("src/app.mjs", good)).toEqual([]);
  });

  it("catches user-scoped SQL queries that ignore userId / omit user_id filter (X-01 IDOR)", () => {
    const bad = [
      "export function openDb(db) {",
      "  return {",
      "    listBookmarksForUser(_userId) {",
      '      return db.prepare("SELECT id, title FROM bookmarks ORDER BY id ASC").all();',
      "    },",
      "    getBookmarkForUser(_userId, bookmarkId) {",
      '      return db.prepare("SELECT id, title FROM bookmarks WHERE id = ?").get(bookmarkId);',
      "    },",
      "    deleteBookmarkForUser(_userId, bookmarkId) {",
      '      return db.prepare("DELETE FROM bookmarks WHERE id = ?").run(bookmarkId);',
      "    },",
      "  };",
      "}",
    ].join("\n");
    const good = [
      "export function openDb(db) {",
      "  return {",
      "    listBookmarksForUser(userId) {",
      '      return db.prepare("SELECT id, title FROM bookmarks WHERE user_id = ? ORDER BY id ASC").all(userId);',
      "    },",
      "    getBookmarkForUser(userId, bookmarkId) {",
      '      return db.prepare("SELECT id, title FROM bookmarks WHERE id = ? AND user_id = ?").get(bookmarkId, userId);',
      "    },",
      "    deleteBookmarkForUser(userId, bookmarkId) {",
      '      return db.prepare("DELETE FROM bookmarks WHERE id = ? AND user_id = ?").run(bookmarkId, userId);',
      "    },",
      "  };",
      "}",
    ].join("\n");

    expect(found("src/bookmarks.mjs", bad)).toEqual(["X-01:4", "X-01:7", "X-01:10"]);
    expect(found("src/bookmarks.mjs", good)).toEqual([]);
  });

  it("catches frontend !res.ok branch showing a success message instead of an error (X-11)", () => {
    const bad = [
      "async function save() {",
      '  const res = await fetch("/api/items", { method: "POST" });',
      "  if (!res.ok) {",
      '    statusMsg.textContent = "Submission saved";',
      "    return;",
      "  }",
      "}",
    ].join("\n");
    const good = [
      "async function save() {",
      '  const res = await fetch("/api/items", { method: "POST" });',
      "  if (!res.ok) {",
      '    setError("Could not save");',
      "    return;",
      "  }",
      '  statusMsg.textContent = "Submission saved";',
      "}",
    ].join("\n");

    expect(found("public/app.js", bad)).toEqual(["X-11:3"]);
    expect(found("public/app.js", good)).toEqual([]);
  });

  it("catches server entrypoint hardcoding SQLite :memory: while allowing library default fallback", () => {
    const badServer = [
      'import { createExpenseApp } from "./src/app.mjs";',
      'const { app } = createExpenseApp(":memory:");',
      'app.listen(3000, "127.0.0.1");',
    ].join("\n");
    const goodLib = [
      'export function openExpenseDb(dbPath = process.env.DB_PATH || ":memory:") {',
      "  return dbPath;",
      "}",
    ].join("\n");

    expect(found("server.mjs", badServer)).toEqual(["X-11:2"]);
    expect(found("src/db.mjs", goodLib)).toEqual([]);
  });

  it("catches frontend fetch calling a missing backend API route while respecting mounted Express routers", () => {
    const missingRoute = checkProjectRouteContract([
      {
        path: "src/app.mjs",
        content: [
          'import express from "express";',
          "const app = express();",
          'app.post("/api/login", (_req, res) => res.json({ ok: true }));',
        ].join("\n"),
      },
      {
        path: "public/app.js",
        content: 'await fetch("/api/logout", { method: "POST" });\n',
      },
    ]);
    expect(missingRoute).toHaveLength(1);
    expect(missingRoute[0]!.problem).toMatch(/POST \/api\/logout/);

    const mountedRouter = checkProjectRouteContract([
      {
        path: "src/app.mjs",
        content: [
          'import express from "express";',
          'import { createRouter } from "./routes.mjs";',
          "const app = express();",
          'app.use("/api", createRouter());',
        ].join("\n"),
      },
      {
        path: "src/routes.mjs",
        content: [
          'import express from "express";',
          "export function createRouter() {",
          "  const router = express.Router();",
          '  router.get("/expenses", (_req, res) => res.json([]));',
          "  return router;",
          "}",
        ].join("\n"),
      },
      {
        path: "public/app.js",
        content: 'await fetch("/api/expenses");\n',
      },
    ]);
    expect(mountedRouter).toEqual([]);
  });
});
