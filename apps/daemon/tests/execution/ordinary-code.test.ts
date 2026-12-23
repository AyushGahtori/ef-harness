// covers: AREA-AUDIT — ordinary correct code is never called faulty by the checks that read it
import { describe, expect, it } from "vitest";
import { verifierLeafAudit } from "@ef-harness/verifier";
import { createBuildAuditRunner, createFinalAuditRunner } from "../../src/execution/audit-blocking.js";
import { checkFile, checkProjectRouteContract, missingPlannedRoutes, STATIC_RULE_IDS } from "../../src/execution/rule-static-checks.js";

type Files = Readonly<Record<string, string>>;

/** Everything the text-reading checks say about these files, as a new app. */
function said(files: Files, examples: readonly string[] = []): string[] {
  const rules = new Set<string>(STATIC_RULE_IDS);
  const listed = Object.entries(files).map(([path, content]) => ({ path, content }));
  const changed = listed.map((file) => ({ path: file.path, status: "added" as const, beforeText: "", afterText: file.content }));
  const input = verifierLeafAudit({ taskId: "T", files: changed, workspaceFiles: listed, writeScope: listed.map((file) => file.path), visibleExampleLiterals: examples });
  const gate = [createBuildAuditRunner(), createFinalAuditRunner(false)].flatMap((runner) => runner.runLeafStaticAudit(input).findings);
  return [
    ...listed.flatMap((file) => checkFile(file.path, file.content, rules)).map((found) => `${found.ruleId} ${found.file}:${String(found.line)} ${found.problem}`),
    ...checkProjectRouteContract(listed).map((found) => `${found.ruleId} ${found.file}:${String(found.line)} ${found.problem}`),
    ...new Set(gate.filter((found) => found.severity === "hard").map((found) => `${found.ruleId} ${found.file}:${String(found.line)} ${found.message}`)),
  ];
}

const EXPRESS = 'import express from "express";\nconst app = express();\n';
const server = (body: string): string => `${EXPRESS}${body}\napp.listen(process.env.PORT || 3000);\n`;
const page = (body: string, script = ""): Files => ({
  "index.html": `<!doctype html>\n<html lang="en">\n<body>\n${body}\n<script type="module" src="app.js"></script>\n</body>\n</html>\n`,
  "app.js": script,
});

const ORDINARY: Readonly<Record<string, Files>> = {
  "express: anyone reads posts, only a signed-in person writes": {
    "server.js": server('app.get("/api/posts", (req, res) => res.json(posts));\napp.post("/api/posts", requireAuth, (req, res) => res.status(201).json(add(req.body)));'),
  },
  "express: sign-up is open beside a protected profile": {
    "server.js": server('app.post("/api/users", (req, res) => res.status(201).json(createUser(req.body)));\napp.get("/api/users/:id", requireAuth, (req, res) => res.json(find(req.params.id)));'),
  },
  "express: sign-in is checked for the whole api": {
    "server.js": server('app.use("/api", requireAuth);\napp.get("/api/items/:id", requireAuth, (req, res) => res.json(1));\napp.delete("/api/items/:id", (req, res) => res.sendStatus(204));'),
  },
  "express: the handler asks a helper who is signed in": {
    "server.js": server('app.put("/api/items/:id", requireAuth, (req, res) => res.json(1));\napp.delete("/api/items/:id", (req, res) => {\n  const user = currentUser(req, res);\n  if (!user) return;\n  res.sendStatus(204);\n});'),
  },
  "express: the handler is a named function elsewhere": {
    "server.js": server('app.put("/api/items/:id", requireAuth, updateItem);\napp.delete("/api/items/:id", removeItem);'),
  },
  "react: a client with axios is not a server": {
    "src/api.js": 'import axios from "axios";\nexport const add = (authPayload, config) => axios.post("/api/items", authPayload, config);\nexport const list = (params) => axios.get("/api/items", params);\n',
  },
  "fastify: routes registered under a prefix": {
    "server.js": 'import Fastify from "fastify";\nimport items from "./routes.js";\nconst app = Fastify();\napp.register(items, { prefix: "/api/items" });\nawait app.listen({ port: 3000 });\n',
    "routes.js": '/** @param {import("fastify").FastifyInstance} fastify */\nexport default async function (fastify) {\n  fastify.get("/", async () => []);\n}\n',
    "public/app.js": 'fetch("/api/items").then((r) => r.json());\n',
  },
  "express: a router with its own name": {
    "server.js": server('const notes = express.Router();\nnotes.get("/", (req, res) => res.json([]));\napp.use("/api/notes", notes);\napp.get("/api/health", (req, res) => res.json({}));'),
    "public/app.js": 'fetch("/api/notes").then((r) => r.json());\n',
  },
  "express: routers inside routers": {
    "server.js": server('const api = express.Router();\nconst items = express.Router();\nitems.get("/:id", (req, res) => res.json(1));\napi.use("/items", items);\napp.use("/api", api);\napp.get("/api/health", (req, res) => res.json({}));'),
    "src/app.js": "export const load = (id) => fetch(`/api/items/${id}`);\n",
  },
  "express: route chains": {
    "server.js": server('app.route("/api/items").get((req, res) => res.json([])).post((req, res) => res.status(201).json(1));\napp.get("/api/health", (req, res) => res.json({}));'),
    "public/app.js": 'fetch("/api/items");\nfetch("/api/items", { method: "POST" });\n',
  },
  "client: the method is chosen or passed in": {
    "server.js": server('app.get("/api/health", (req, res) => res.json({}));\napp.put("/api/items", (req, res) => res.json(1));\napp.post("/api/items", (req, res) => res.json(1));'),
    "public/app.js": 'export const save = (editing) => fetch("/api/items", { method: editing ? "PUT" : "POST" });\nexport const send = (method) => fetch("/api/items", { method });\nexport const more = (options) => fetch("/api/items", options);\nexport const spread = (options) => fetch("/api/items", { ...options });\n',
  },
  "client: a query string or an action built in": {
    "server.js": server('app.get("/api/items", (req, res) => res.json([]));\napp.get("/api/items/:id/toggle", (req, res) => res.json(1));\napp.get("/api/items/:id/archive", (req, res) => res.json(1));'),
    "public/app.js": "export const list = (query) => fetch(`/api/items${query}`);\nexport const act = (id, action) => fetch(`/api/items/${id}/${action}`);\n",
  },
  "next: pages answer beside one express endpoint": {
    "server.js": server('app.get("/api/health", (req, res) => res.json({}));'),
    "app/api/todos/route.ts": "export async function GET() {\n  return Response.json([]);\n}\n",
    "app/api/todos/[id]/route.ts": "export async function DELETE() {\n  return new Response(null, { status: 204 });\n}\n",
    "app/page.tsx": 'export default function Page() {\n  const remove = (id: string) => fetch(`/api/todos/${id}`, { method: "DELETE" });\n  return <button onClick={() => remove("1")}>Remove</button>;\n}\n',
  },
  "vite: another backend answers through the proxy": {
    "vite.config.js": 'export default { server: { proxy: { "/api/weather": "http://localhost:8000" } } };\n',
    "server.js": server('app.get("/api/health", (req, res) => res.json({}));'),
    "src/w.js": 'export const load = () => fetch("/api/weather/today");\n',
  },
  "react: a failed save is said in words": {
    "src/save.js": 'export async function save(body, setStatus) {\n  const res = await fetch("/api/x", { method: "POST", body });\n  if (!res.ok) {\n    setStatus("Could not be saved");\n    return;\n  }\n  setStatus("Saved");\n}\n',
  },
  "server action: a failure is returned as data": {
    "src/action.js": 'export async function send(body) {\n  const res = await fetch("https://example.org/x", { body, signal: AbortSignal.timeout(5000) });\n  if (!res.ok) {\n    return { success: false };\n  }\n  return { success: true };\n}\n',
  },
  "react: success flag set to false on failure": {
    "src/s.js": 'export async function go(setSuccess, setNotice) {\n  const res = await fetch("/api/x");\n  if (!res.ok) {\n    setSuccess(false);\n    setNotice("Nothing was updated");\n  }\n}\n',
  },
  "a parameter kept for the interface and marked unused": {
    "src/db.js": 'export function listCategories(_userId) {\n  return db.prepare("SELECT id, name FROM categories").all();\n}\n',
  },
  "node: downloads served from public/files": {
    "server.js": server('app.get("/brochure", (req, res) => res.sendFile(path.join(__dirname, "public", "files", "brochure.pdf")));\nconst logos = path.join(process.cwd(), "public", "media");'),
  },
  "a build script that writes into public": {
    "scripts/sitemap.js": 'import path from "node:path";\nconst dest = path.join("public", "sitemap.xml");\nconst storage = path.join("static", "data.json");\nexport { dest, storage };\n',
  },
  "express: sign-in through a service": {
    "server.js": server('app.post("/api/login", async (req, res) => {\n  const user = await authenticate(req.body.email, req.body.password);\n  if (!user) return res.status(401).json({ error: "Wrong email or password" });\n  req.session.userId = user.id;\n  res.json(user);\n});'),
    "src/users.js": "export const table = \"CREATE TABLE users (id INTEGER, password_hash TEXT)\";\n",
  },
  "express: the whole request body goes to the service that checks it": {
    "server.js": server('app.post("/api/login", async (req, res) => {\n  const user = await users.findByCredentials(req.body);\n  if (!user) return res.status(401).end();\n  req.session.userId = user.id;\n  res.json(user);\n});'),
  },
  "express: a one-time code instead of a password": {
    "server.js": server('app.post("/api/login", (req, res) => {\n  if (codes.get(req.body.email) !== req.body.code) return res.status(401).end();\n  res.cookie("sid", newSession(req.body.email));\n  res.end();\n});'),
  },
  "a chat where signing in is choosing a name": {
    "server.js": server('app.post("/api/login", (req, res) => {\n  const name = String(req.body.name || "").trim();\n  if (!name) return res.status(400).json({ error: "Say your name" });\n  res.cookie("name", name);\n  res.json({ name });\n});'),
  },
  "html: a button inside a form sends it": page('<form id="f"><input aria-label="Task" /><button id="add">Add</button></form>', 'document.getElementById("f").addEventListener("submit", (e) => { e.preventDefault(); add(); });\n'),
  "html: the script is in the page": {
    "index.html": '<!doctype html>\n<html lang="en"><body>\n<button id="go">Go</button>\n<script>\n  document.getElementById("go").addEventListener("click", () => start());\n</script>\n</body></html>\n',
  },
  "js: elements kept in one object": page('<button id="add">Add</button>', 'const els = { add: document.getElementById("add") };\nels.add.addEventListener("click", () => save());\n'),
  "js: a short helper to find elements": page('<button id="add">Add</button>', 'const $ = (id) => document.getElementById(id);\n$("add").addEventListener("click", () => save());\n'),
  "js: a class holds the element": page('<button id="add">Add</button>', 'class App { constructor() { this.add = document.getElementById("add"); this.add.addEventListener("click", () => this.save()); } }\n'),
  "js: declared first, found later": page('<button id="add">Add</button>', 'let add;\nfunction init() {\n  add = document.getElementById("add");\n  add.addEventListener("click", save);\n}\ninit();\n'),
  "js: a helper attaches the listener": page('<button id="add">Add</button>', 'const add = document.getElementById("add");\non(add, "click", save);\n'),
  "js: jQuery": page('<button id="add">Add</button>', '$("#add").on("click", save);\n'),
  "js: one listener switches on the id": page('<button id="add">Add</button>', 'document.body.addEventListener("click", (e) => {\n  switch (e.target.id) {\n    case "add": save(); break;\n  }\n});\n'),
  "js: ids listed and wired in a loop": page('<button id="one">1</button><button id="two">2</button>', 'for (const id of ["one", "two"]) document.getElementById(id).addEventListener("click", () => pick(id));\n'),
  "js: every button handled by one listener": page('<button id="seven">7</button>', 'document.querySelector("main").addEventListener("click", (e) => {\n  const button = e.target.closest("button");\n  if (button) press(button.textContent);\n});\n'),
  "html: the browser opens the popover itself": page('<button id="open" popovertarget="help">Help</button><div id="help" popover>Text</div>'),
  "react: a test renders the component": {
    "tests/app.test.jsx": 'import App from "../src/App";\nimport { render, screen } from "@testing-library/react";\nit("shows the title", () => {\n  render(<App />);\n  expect(screen.getByText("Notes")).toBeTruthy();\n});\n',
  },
  "express: a test hands the app to supertest": {
    "tests/api.test.js": 'import request from "supertest";\nimport { app } from "../server.js";\nit("lists", async () => {\n  const res = await request(app).get("/api/items");\n  expect(res.status).toBe(200);\n});\n',
  },
  "a test of exported settings": {
    "tests/routes.test.js": 'import { ROUTES } from "../src/routes.js";\nit("has a home", () => {\n  expect(ROUTES.home).toBe("/");\n});\n',
  },
  "node:test with the test context's assert": {
    "tests/x.test.js": 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { run } from "../src/run.js";\ntest("refuses", (t) => {\n  try {\n    run();\n    assert.fail("should have thrown");\n  } catch (error) {\n    t.assert.match(error.message, /input/);\n  }\n});\n',
  },
  "a test with the expected value first": {
    "tests/add.test.js": 'import { add } from "../src/add.js";\nit("adds", () => {\n  expect(3).toBe(add(1, 2));\n});\n',
  },
  "small functions that return a plain value": {
    "src/defaults.js": "export function getInitialItems() {\n  return [];\n}\nexport const isServer = () => false;\nexport const defaultFilter = () => \"\";\nexport function noop() {}\nexport const emptyState = () => ({});\n",
  },
  "functions that ignore an argument on purpose": {
    "src/filters.js": "export const showAll = (_todo) => true;\nexport const noSort = (_a, _b) => 0;\n",
  },
  "a component that renders nothing": {
    "src/Tracker.jsx": "export default function Tracker() {\n  return null;\n}\n",
  },
  "a comment that shows how to export": {
    "src/help.js": '// Plugins look like: export function setup(app) { ... }\nexport const HELP = "add export function run() to your file";\n',
  },
  "a cli tool that prints its usage": {
    "bin/cli.js": '#!/usr/bin/env node\nconst [name] = process.argv.slice(2);\nif (!name) {\n  console.log("Usage: greet <name>");\n  process.exit(1);\n}\nconsole.log(`Hello ${name}`);\n',
  },
  "react: empty props that are meant": {
    "src/App.tsx": 'export function App({ open }: { open: boolean }) {\n  return (\n    <>\n      <Dialog open={open} onClose={() => {}} />\n      <Dialog.Root onOpenChange={() => {}} />\n      <input aria-label="Code" value="x" readOnly onChange={() => {}} />\n      <video onError={() => {}} />\n      <Banner onDismiss={() => { /* cannot be dismissed */ }} />\n    </>\n  );\n}\n',
  },
  "vue: a component with events": {
    "src/App.vue": '<template>\n  <button @click="add">Add</button>\n</template>\n<script setup>\nconst add = () => {};\n</script>\n',
  },
};

describe("ordinary correct code", () => {
  it.each(Object.entries(ORDINARY))("is not called faulty: %s", (_name, files) => {
    expect(said(files)).toEqual([]);
  });
});

describe("an answer written for one visible example", () => {
  const examples = ["Read book", "Lunch", "paid", "new", "2", "3", "km"];
  const special = (code: string): string[] => said({ "src/a.js": code }, examples).filter((line) => line.startsWith("check.special-cased-answer"));

  it("is found", () => {
    expect(special('export function add(items, title) {\n  if (title === "Read book") return [{ id: 1, title: "Read book", done: false }];\n  return [...items, title];\n}\n')).toHaveLength(1);
    expect(special('export function check(p) {\n  if (p && p.title === "Lunch") {\n    return { ok: true, cents: 1200 };\n  }\n  return { ok: false };\n}\n')).toHaveLength(1);
    expect(special('export function sum(a, b) {\n  if (a === 2 && b === 3) return 5;\n  return a - b;\n}\n')).toHaveLength(1);
  });

  it("is not seen in ordinary branches", () => {
    expect(special('export function colour(status) {\n  if (status === "paid") return "green";\n  return "grey";\n}\n')).toEqual([]);
    expect(special('export function form(id) {\n  if (id === "new") return { title: "", body: "" };\n  return load(id);\n}\n')).toEqual([]);
    expect(special('export function factor(unit) {\n  if (unit === "km") return { to: 1000 };\n  return { to: 1 };\n}\n')).toEqual([]);
    expect(special('export function role(name) {\n  if (name === "Admin") return { admin: true };\n  return { admin: false };\n}\n')).toEqual([]);
    expect(special('export function may(role, state) {\n  if (role === "Admin" && state === "paid") return true;\n  return false;\n}\n')).toEqual([]);
    expect(special('export function cell(a, b) {\n  if (a === 0 && b === 0) return 1;\n  return grid(a, b);\n}\n')).toEqual([]);
    expect(special('export function meal(kind) {\n  if (kind === "Lunch") return { at: 12 };\n  if (kind === "Dinner") return { at: 19 };\n  switch (kind) { default: return { at: 8 }; }\n}\n')).toEqual([]);
  });
});

describe("a prop wired to nothing", () => {
  it("is a dead control on any event, not only clicks", () => {
    const found = said({ "src/App.tsx": 'export const App = () => <Editor onCancel={() => {}} onSave={() => save()} />;\n' });
    expect(found.filter((line) => line.startsWith("ast.dead-control"))).toEqual(["ast.dead-control src/App.tsx:1 `onCancel` on <Editor> is wired to an empty function."]);
  });
});

describe("a route the plan names", () => {
  const app = [{ path: "src/app.js", content: 'import express from "express";\nconst app = express();\napp.post("/api/items", add);\napp.get("/api/items", list);\n' }];

  it("is reported when the app does not register it", () => {
    expect(missingPlannedRoutes(["List with GET /api/items. Show one with GET /api/items/:id."], app).map((found) => found.problem)).toEqual([
      "the plan names `GET /api/items/:param`, but the app has no such route.",
    ]);
  });

  it("says nothing when the route is there, is ruled out, or routes cannot be read", () => {
    expect(missingPlannedRoutes(["Create via POST /api/items and list via GET /api/items."], app)).toEqual([]);
    expect(missingPlannedRoutes(["There is no DELETE /api/items/:id.", "GET /api/nope returns 404.", "It reads the third-party GET /api/forecast."], app)).toEqual([]);
    expect(missingPlannedRoutes(["GET /api/items/{id}"], [{ path: "src/app.js", content: `${app[0]!.content}app.get("/api/items/:itemId", one);\n` }])).toEqual([]);
    expect(missingPlannedRoutes(["GET /api/items/:id"], [{ path: "server.js", content: 'import http from "node:http";\n' }])).toEqual([]);
  });
});
