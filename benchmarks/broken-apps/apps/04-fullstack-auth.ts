import type { BenchmarkApp } from "../types.js";

const PACKAGE_JSON = JSON.stringify(
  {
    name: "private-bookmarks",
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

const AUTH_MJS = `import crypto from "node:crypto";

export function hashPassword(password) {
  if (typeof password !== "string" || password.length < 6) {
    throw new Error("Password must be at least 6 characters");
  }
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 32).toString("hex");
  return \`\${salt}:\${derived}\`;
}

export function verifyPassword(password, storedHash) {
  if (typeof password !== "string" || password.length === 0) return false;
  if (typeof storedHash !== "string" || !storedHash.includes(":")) return false;
  const [salt, hex] = storedHash.split(":");
  if (!salt || !hex) return false;
  const actual = crypto.scryptSync(password, salt, 32);
  const expected = Buffer.from(hex, "hex");
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

export function parseCookies(header) {
  const result = {};
  if (typeof header !== "string") return result;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) result[key] = decodeURIComponent(val);
  }
  return result;
}

export function createSessionStore() {
  const sessions = new Map();
  return {
    create(userId) {
      const token = crypto.randomBytes(24).toString("hex");
      sessions.set(token, userId);
      return token;
    },
    getUserId(token) {
      if (!token) return null;
      return sessions.get(token) ?? null;
    },
    remove(token) {
      if (token) sessions.delete(token);
    },
  };
}
`;

const BOOKMARKS_MJS = `import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export function openAuthDb(dbPath = process.env.DB_PATH || ":memory:") {
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec(\`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS bookmarks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      url TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );
  \`);
  return {
    createUser(email, passwordHash) {
      const info = db.prepare("INSERT INTO users (email, password_hash) VALUES (?, ?)").run(email, passwordHash);
      return { id: Number(info.lastInsertRowid), email };
    },
    findUserByEmail(email) {
      return db.prepare("SELECT id, email, password_hash FROM users WHERE email = ?").get(email) ?? null;
    },
    findUserById(id) {
      return db.prepare("SELECT id, email FROM users WHERE id = ?").get(id) ?? null;
    },
    listBookmarksForUser(userId) {
      return db.prepare("SELECT id, title, url FROM bookmarks WHERE user_id = ? ORDER BY id ASC").all(userId);
    },
    getBookmarkForUser(userId, bookmarkId) {
      return db.prepare("SELECT id, title, url FROM bookmarks WHERE id = ? AND user_id = ?").get(bookmarkId, userId) ?? null;
    },
    addBookmark(userId, title, url) {
      const info = db.prepare("INSERT INTO bookmarks (user_id, title, url) VALUES (?, ?, ?)").run(userId, title, url);
      return { id: Number(info.lastInsertRowid), title, url };
    },
    deleteBookmarkForUser(userId, bookmarkId) {
      const info = db.prepare("DELETE FROM bookmarks WHERE id = ? AND user_id = ?").run(bookmarkId, userId);
      return Number(info.changes) > 0;
    },
    close() {
      db.close();
    },
  };
}
`;

const APP_MJS = `import path from "node:path";
import express from "express";
import { createSessionStore, hashPassword, parseCookies, verifyPassword } from "./auth.mjs";
import { openAuthDb } from "./bookmarks.mjs";

export function createAuthApp(dbPath) {
  const db = openAuthDb(dbPath);
  const sessions = createSessionStore();
  const app = express();
  app.use(express.json());
  app.use(express.static(path.resolve(process.cwd(), "public")));

  function currentUser(req) {
    const cookies = parseCookies(req.headers.cookie);
    const userId = sessions.getUserId(cookies.sid);
    return userId === null ? null : db.findUserById(userId);
  }

  function requireAuth(req, res, next) {
    const user = currentUser(req);
    if (!user) return res.status(401).json({ error: "Sign in required" });
    req.user = user;
    next();
  }

  app.post("/api/register", (req, res) => {
    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!email.includes("@") || password.length < 6) {
      return res.status(400).json({ error: "Valid email and password (min 6 chars) required" });
    }
    if (db.findUserByEmail(email)) {
      return res.status(409).json({ error: "Account already exists" });
    }
    const user = db.createUser(email, hashPassword(password));
    const token = sessions.create(user.id);
    res.setHeader("Set-Cookie", \`sid=\${token}; HttpOnly; Path=/; SameSite=Lax\`);
    res.status(201).json({ id: user.id, email: user.email });
  });

  app.post("/api/login", (req, res) => {
    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    const user = db.findUserByEmail(email);
    if (!user || !verifyPassword(password, user.password_hash)) {
      return res.status(401).json({ error: "Invalid email or password" });
    }
    const token = sessions.create(user.id);
    res.setHeader("Set-Cookie", \`sid=\${token}; HttpOnly; Path=/; SameSite=Lax\`);
    res.json({ id: user.id, email: user.email });
  });

  app.post("/api/logout", (req, res) => {
    const cookies = parseCookies(req.headers.cookie);
    sessions.remove(cookies.sid);
    res.setHeader("Set-Cookie", "sid=; HttpOnly; Path=/; Max-Age=0");
    res.json({ ok: true });
  });

  app.get("/api/me", (req, res) => {
    const user = currentUser(req);
    if (!user) return res.status(401).json({ error: "Not signed in" });
    res.json(user);
  });

  app.get("/api/bookmarks", requireAuth, (req, res) => {
    res.json(db.listBookmarksForUser(req.user.id));
  });

  app.get("/api/bookmarks/:id", requireAuth, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });
    const item = db.getBookmarkForUser(req.user.id, id);
    if (!item) return res.status(404).json({ error: "Not found" });
    res.json(item);
  });

  app.post("/api/bookmarks", requireAuth, (req, res) => {
    const title = typeof req.body?.title === "string" ? req.body.title.trim() : "";
    const url = typeof req.body?.url === "string" ? req.body.url.trim() : "";
    if (!title || !/^https?:\\/\\//i.test(url)) {
      return res.status(400).json({ error: "Title and http(s) URL required" });
    }
    const created = db.addBookmark(req.user.id, title, url);
    res.status(201).json(created);
  });

  app.delete("/api/bookmarks/:id", requireAuth, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });
    if (!db.deleteBookmarkForUser(req.user.id, id)) return res.status(404).json({ error: "Not found" });
    res.status(204).end();
  });

  app.use((err, _req, res, _next) => {
    console.error(err);
    res.status(500).json({ error: "Server error" });
  });

  return { app, db };
}
`;

const INDEX_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Private Bookmarks</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, sans-serif; background: #f4f6f9; color: #18202c; }
    main { max-width: 600px; margin: 24px auto; padding: 20px; background: #fff; border-radius: 10px; }
    label { display: block; margin-top: 10px; font-weight: 600; }
    input { width: 100%; padding: 8px; margin-top: 4px; border: 1px solid #cbd5e1; border-radius: 6px; }
    button { margin-top: 10px; margin-right: 8px; padding: 8px 14px; border-radius: 6px; border: 1px solid #94a3b8; background: #fff; cursor: pointer; }
    .err { color: #b91c1c; }
  </style>
</head>
<body>
  <main>
    <h1>Private Bookmarks</h1>
    <p id="status-line">Not signed in</p>
    <p id="error-line" role="alert" class="err" hidden></p>

    <section id="auth-section">
      <form id="auth-form">
        <label for="email-input">Email</label>
        <input id="email-input" type="email" autocomplete="email" />
        <label for="password-input">Password</label>
        <input id="password-input" type="password" autocomplete="current-password" />
        <div>
          <button type="submit" id="signin-btn">Sign in</button>
          <button type="button" id="register-btn">Register</button>
        </div>
      </form>
    </section>

    <section id="bookmarks-section" hidden>
      <button type="button" id="logout-btn">Sign out</button>
      <form id="bookmark-form">
        <label for="bm-title">Bookmark title</label>
        <input id="bm-title" type="text" />
        <label for="bm-url">Bookmark URL</label>
        <input id="bm-url" type="url" />
        <button type="submit">Save bookmark</button>
      </form>
      <ul id="bookmark-list"></ul>
    </section>
  </main>
  <script type="module" src="/app.js"></script>
</body>
</html>
`;

const PUBLIC_APP_JS = `const statusLine = document.getElementById("status-line");
const errorLine = document.getElementById("error-line");
const authSection = document.getElementById("auth-section");
const bookmarksSection = document.getElementById("bookmarks-section");
const authForm = document.getElementById("auth-form");
const registerBtn = document.getElementById("register-btn");
const logoutBtn = document.getElementById("logout-btn");
const emailInput = document.getElementById("email-input");
const passwordInput = document.getElementById("password-input");
const bookmarkForm = document.getElementById("bookmark-form");
const bmTitle = document.getElementById("bm-title");
const bmUrl = document.getElementById("bm-url");
const bookmarkList = document.getElementById("bookmark-list");

function setError(msg) {
  errorLine.hidden = !msg;
  errorLine.textContent = msg || "";
}

async function refresh() {
  const meRes = await fetch("/api/me");
  if (!meRes.ok) {
    statusLine.textContent = "Not signed in";
    authSection.hidden = false;
    bookmarksSection.hidden = true;
    bookmarkList.replaceChildren();
    return;
  }
  const user = await meRes.json();
  statusLine.textContent = "Signed in as " + user.email;
  authSection.hidden = true;
  bookmarksSection.hidden = false;
  const listRes = await fetch("/api/bookmarks");
  const items = listRes.ok ? await listRes.json() : [];
  bookmarkList.replaceChildren();
  for (const item of items) {
    const li = document.createElement("li");
    const link = document.createElement("a");
    link.href = item.url;
    link.textContent = item.title;
    li.append(link);
    bookmarkList.append(li);
  }
}

async function submitAuth(endpoint) {
  setError("");
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: emailInput.value, password: passwordInput.value }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    setError(data.error || "Authentication failed");
    return;
  }
  emailInput.value = "";
  passwordInput.value = "";
  await refresh();
}

authForm.addEventListener("submit", (event) => {
  event.preventDefault();
  void submitAuth("/api/login");
});

registerBtn.addEventListener("click", () => {
  void submitAuth("/api/register");
});

logoutBtn.addEventListener("click", async () => {
  await fetch("/api/logout", { method: "POST" });
  await refresh();
});

bookmarkForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  setError("");
  const res = await fetch("/api/bookmarks", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: bmTitle.value, url: bmUrl.value }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    setError(data.error || "Could not save bookmark");
    return;
  }
  bmTitle.value = "";
  bmUrl.value = "";
  await refresh();
});

void refresh();
`;

const SERVER_MJS = `import { createAuthApp } from "./src/app.mjs";

const port = Number(process.env.PORT) || 3000;
const dbPath = process.env.DB_PATH || "./data/bookmarks.sqlite";
const { app } = createAuthApp(dbPath);

app.listen(port, "127.0.0.1", (error) => {
  if (error) throw error; // a port taken meanwhile is said, not swallowed
  console.log(\`private-bookmarks listening on http://127.0.0.1:\${port}\`);
});
`;

export const fullstackAuthApp: BenchmarkApp = {
  id: "04-fullstack-auth",
  name: "Full-Stack App with Sign-In",
  projectKind: "web_saas",
  description: "Express + SQLite + browser UI with registration, scrypt login, HttpOnly cookies, and private per-user bookmarks.",
  deps: ["express"],
  baseFiles: {
    "README.md": "# Private Bookmarks\n",
  },
  files: {
    "package.json": PACKAGE_JSON,
    ".env.example": "PORT=3000\nDB_PATH=./data/bookmarks.sqlite\n",
    "src/auth.mjs": AUTH_MJS,
    "src/bookmarks.mjs": BOOKMARKS_MJS,
    "src/app.mjs": APP_MJS,
    "public/index.html": INDEX_HTML,
    "public/app.js": PUBLIC_APP_JS,
    "server.mjs": SERVER_MJS,
  },
  features: [
    {
      id: "F-Auth",
      title: "Register and sign in with password verification",
      requirements: [
        { id: "REQ-auth-login", title: "Verify credentials", text: "Reject invalid passwords and sign in valid accounts.", ruleId: "X-14" },
      ],
      journey: [
        { do: "goto", path: "/" },
        { do: "fill", target: "label=Email", value: "alice@local.test" },
        { do: "fill", target: "label=Password", value: "secret123" },
        { do: "click", target: "role=button[name=Register]" },
        { do: "expectText", text: "Signed in as alice@local.test" },
      ],
    },
    {
      id: "F-PrivateBookmarks",
      title: "Save and isolate per-user bookmarks",
      requirements: [
        { id: "REQ-bm-private", title: "Private bookmarks", text: "Each user sees only their own saved bookmarks.", ruleId: "X-01" },
      ],
      journey: [
        { do: "goto", path: "/" },
        { do: "fill", target: "label=Email", value: "bob@local.test" },
        { do: "fill", target: "label=Password", value: "bobpass123" },
        { do: "click", target: "role=button[name=Register]" },
        { do: "fill", target: "label=Bookmark title", value: "MDN Docs" },
        { do: "fill", target: "label=Bookmark URL", value: "https://developer.mozilla.org" },
        { do: "click", target: "role=button[name=Save bookmark]" },
        { do: "expectText", text: "MDN Docs" },
        { do: "reload" },
        { do: "expectText", text: "MDN Docs" },
      ],
    },
  ],
  tasks: [
    {
      id: "T-auth-core",
      featureId: "F-Auth",
      title: "Implement password hashing, verification and session cookies",
      writeScope: ["src/auth.mjs"],
      touches: ["authn", "authz", "credentials", "personal_data", "logging"],
      exports: ["hashPassword", "verifyPassword", "parseCookies", "createSessionStore"],
      requirementIds: ["REQ-auth-login"],
      taskType: "leaf",
    },
    {
      id: "T-auth-app",
      featureId: "F-PrivateBookmarks",
      title: "Build Express routes, SQLite store and browser UI for private bookmarks",
      writeScope: ["package.json", ".env.example", "src/bookmarks.mjs", "src/app.mjs", "public/index.html", "public/app.js", "server.mjs"],
      touches: ["route", "authz", "interactive_ui", "form_input"],
      exports: ["openAuthDb", "createAuthApp"],
      requirementIds: ["REQ-bm-private"],
      dependsOn: ["T-auth-core"],
      taskType: "feature_integration",
    },
  ],
  checks: [
    {
      id: "chk-auth-cookie-visible",
      featureId: "F-Auth",
      requirementIds: ["REQ-auth-login"],
      visibility: "visible",
      kind: "unit",
      entryPoint: "src/auth.mjs",
      exportName: "parseCookies",
      input: JSON.stringify(["sid=abc123; theme=light"]),
      expected: JSON.stringify({ sid: "abc123", theme: "light" }),
      assertion: 'expect(parseCookies("sid=abc123; theme=light")).toEqual({ sid: "abc123", theme: "light" })',
    },
    {
      id: "chk-auth-reject-sealed",
      featureId: "F-Auth",
      requirementIds: ["REQ-auth-login"],
      visibility: "held_back",
      diversity: "negative",
      kind: "unit",
      entryPoint: "src/auth.mjs",
      exportName: "verifyPassword",
      input: JSON.stringify(["wrong", "00112233445566778899aabbccddeeff:0000000000000000000000000000000000000000000000000000000000000000"]),
      expected: "false",
      assertion: "expect(verifyPassword('wrong', hash)).toBe(false)",
    },
    {
      id: "chk-auth-ui",
      featureId: "F-Auth",
      requirementIds: ["REQ-auth-login"],
      visibility: "visible",
      kind: "ui",
      entryPoint: "/ role=button[name=Sign in]",
      input: "",
      expected: "Private Bookmarks",
      assertion: 'expect(screen.getByRole("button", { name: "Sign in" })).toBeVisible()',
      gate: "feature_journey",
      journeySteps: [
        { do: "goto", path: "/" },
        { do: "fill", target: "label=Email", value: "alice@local.test" },
        { do: "fill", target: "label=Password", value: "secret123" },
        { do: "click", target: "role=button[name=Register]" },
        { do: "expectText", text: "Signed in as alice@local.test" },
      ],
    },
    {
      id: "chk-bookmarks-journey",
      featureId: "F-PrivateBookmarks",
      requirementIds: ["REQ-bm-private"],
      visibility: "visible",
      kind: "ui",
      entryPoint: "/ role=button[name=Register]",
      input: "",
      expected: "Private Bookmarks",
      assertion: 'expect(screen.getByRole("button", { name: "Register" })).toBeVisible()',
      gate: "feature_journey",
      journeySteps: [
        { do: "goto", path: "/" },
        { do: "fill", target: "label=Email", value: "bob@local.test" },
        { do: "fill", target: "label=Password", value: "bobpass123" },
        { do: "click", target: "role=button[name=Register]" },
        { do: "fill", target: "label=Bookmark title", value: "MDN Docs" },
        { do: "fill", target: "label=Bookmark URL", value: "https://developer.mozilla.org" },
        { do: "click", target: "role=button[name=Save bookmark]" },
        { do: "expectText", text: "MDN Docs" },
        { do: "reload" },
        { do: "expectText", text: "MDN Docs" },
      ],
    },
  ],
};
