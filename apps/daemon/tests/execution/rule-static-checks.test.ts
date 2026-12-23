// covers: AREA-AUDIT — the cross-cutting rules read off the code: each check finds the wrong shape and leaves the right one
import { describe, expect, it } from "vitest";
import { STATIC_RULE_IDS, addedLines, checkFile } from "../../src/execution/rule-static-checks.js";

const ALL = new Set<string>(STATIC_RULE_IDS);
const found = (file: string, text: string): string[] => checkFile(file, text, ALL).map((item) => `${item.ruleId}:${item.line}`);

const EXPRESS = 'import express from "express";\nconst app = express();\n';
// Assembled here, so no scanner reads this file as holding a key.
const LIVE_KEY = ["sk", "_live_", "4eC39HqLyjWZpBf7Kd2Qm9aT"].join("");

describe("cross-cutting rules read off the code", () => {
  it.each<[string, string, string, string]>([
    ["SQL built from the request", "server.js", "db.query(`SELECT * FROM users WHERE id = ${req.params.id}`);", "X-02:1"],
    ["SQL joined with +", "server.js", 'db.prepare("DELETE FROM notes WHERE id = " + req.body.id).run();', "X-02:1"],
    ["money as a fraction in SQL", "db/001.sql", "-- shop\nCREATE TABLE item (id INTEGER, price REAL);", "X-04:2"],
    ["money as a fraction in a schema", "prisma/schema.prisma", "model Item {\n  totalPrice Float\n}", "X-04:2"],
    ["money as a fraction in a string", "src/db.ts", "db.exec(`CREATE TABLE a (\n  amount_cents FLOAT\n)`);", "X-04:2"],
    ["a secret logged", "src/a.ts", 'console.log("key", process.env.API_KEY);', "X-05:1"],
    ["a secret in a template", "src/a.ts", "logger.info(`t=${process.env.SESSION_SECRET}`);", "X-05:1"],
    ["a key in the code", "src/pay.ts", `const key = "${LIVE_KEY}";`, "X-05:1"],
    ["a password logged", "src/a.ts", 'console.log("login", user.password);', "X-07:1"],
    ["the sign-in body logged", "server.js", "const { email, password } = req.body;\nconsole.log(req.body);", "X-07:2"],
    ["a password in a logged object", "server.js", "const { password } = req.body;\nconsole.log({ password });", "X-07:2"],
    ["uploads with no limit", "server.js", 'import multer from "multer";\nconst upload = multer({ dest: "uploads/" });', "X-08:2"],
    ["uploads into a public folder", "server.js", 'const multer = require("multer");\nmulter({ dest: "public/u", limits: { fileSize: 1 } });', "X-08:2"],
    ["a server fetch with no timeout", "server.js", `${EXPRESS}await fetch("https://api.example.com/x");`, "X-10:3"],
    ["a stack sent to the browser", "server.js", "res.status(500).json({ error: err.stack });", "X-11:1"],
    ["an image with no alt", "src/A.tsx", "export const A = () => <img src={logo} />;", "X-13:1"],
    ["a button with no name", "src/A.tsx", "export const A = () => <button onClick={go}></button>;", "X-13:1"],
    ["an image with no alt in a page", "index.html", '<h1>x</h1>\n<img src="a.png">', "X-13:2"],
  ])("finds %s", (_name, file, text, expected) => {
    expect(found(file, text)).toEqual([expected]);
  });

  it.each<[string, string, string]>([
    ["a query with parameters", "server.js", 'db.query("SELECT * FROM users WHERE id = ?", [req.params.id]);'],
    ["a tagged SQL template", "server.js", "await sql`SELECT * FROM users WHERE id = ${req.params.id}`;"],
    ["a request value converted first", "server.js", "db.query(`SELECT * FROM a WHERE id = ${Number(req.params.id)}`);"],
    ["a request value tested first", "server.js", "if (!/^\\d+$/.test(req.params.id)) return;\ndb.query(`SELECT * FROM a WHERE id = ${req.params.id}`);"],
    ["a sentence that is not SQL", "server.js", "run(`Select a file from the list, ${req.query.name}`);"],
    ["money in minor units", "db/001.sql", "CREATE TABLE item (price INTEGER, price_cents INTEGER, weight REAL); -- price REAL"],
    ["a length that is not money", "db/001.sql", "CREATE TABLE r (amount REAL, total_hours REAL, rating FLOAT);"],
    ["saying whether a key is set", "src/a.ts", 'console.log("key set:", !!process.env.API_KEY, process.env.API_KEY ? "yes" : "no");'],
    ["a public or unsecret setting", "src/a.ts", "console.log(process.env.NEXT_PUBLIC_TOKEN, process.env.TOKEN_TTL, process.env.PORT);"],
    ["a made-up key", "src/a.ts", `const k = "${["sk", "_live_"].join("")}xxxxxxxxxxxxxxxxxxxxxxxx";`],
    ["a message about a password", "src/a.ts", "console.log(errors.password, form.errors.password, password.length);"],
    ["a password generator printing its result", "cli.js", "const password = make();\nconsole.log(password);"],
    ["another route's body logged beside a sign-in", "server.js", 'app.post("/in", (req) => check(req.body.password));\napp.post("/todo", (req) => console.log(req.body));'],
    ["a fetch in a browser's api folder", "src/api/weather.ts", 'await fetch("https://api.example.com/x");'],
    ["percentages, not cents", "db/001.sql", "CREATE TABLE s (percents REAL, version_minor REAL);"],
    ["a browser's public setting", "src/a.ts", "console.log(import.meta.env.VITE_MAP_TOKEN, FIELD_NAMES.PASSWORD.password);"],
    ["a development branch that returns first", "server.js", "function h(err, res) {\n  if (!isDev) return res.send('x');\n  res.send(err.stack);\n}"],
    ["a comment", "server.js", "// console.log(user.password); res.send(err.stack)\nconst a = 1;"],
    ["a text-only multipart form", "server.js", 'import multer from "multer";\nconst upload = multer();\napp.post("/a", upload.none(), go);'],
    ["limited uploads", "server.js", 'import multer from "multer";\nmulter({ dest: "uploads/", limits: { fileSize: 1000 } });\nmulter(options);'],
    ["a server fetch with a timeout", "server.js", `${EXPRESS}await fetch("https://api.example.com/x", { signal: AbortSignal.timeout(5000) });`],
    ["a fetch with a timeout wrapper", "server.js", `${EXPRESS}await withTimeout(fetch("https://api.example.com/x"));`],
    ["a browser fetch", "src/client.ts", 'await fetch("https://api.example.com/x");'],
    ["a server calling itself", "server.js", `${EXPRESS}await fetch("http://localhost:3000/x"); await fetch("/x");`],
    ["a stack logged, a message sent", "server.js", "console.error(err.stack);\nres.status(500).json({ error: err.message });"],
    ["a stack sent only in development", "server.js", 'if (process.env.NODE_ENV !== "production") res.send(err.stack);\nres.json({ s: isDev ? err.stack : undefined });'],
    ["a stack hidden by a module-level isProd", "server.js", "const isProd = process.env.NODE_ENV === 'production';\nfunction h(err, res) { res.status(500).json({ stack: isProd ? undefined : err.stack }); }"],
    ["a form's message about a password", "src/a.ts", "console.log(newErrors.password, formErrors.password, validationErrors.password);"],
    ["a cached Next.js read", "app/api/x/route.ts", 'export async function GET() { return Response.json(await (await fetch("https://api.example.com/x", { next: { revalidate: 60 } })).json()); }'],
    ["images and buttons with names", "src/A.tsx", 'export const A = () => (<><img alt="" src={a} /><img {...p} /><button aria-label="Close" /><button><Icon /></button><button>Save</button></>);'],
    ["a picture a script fills in", "index.html", '<img id="preview"><img src="" alt="x"><!-- <img src="a.png"> -->'],
  ])("leaves %s alone", (_name, file, text) => {
    expect(found(file, text)).toEqual([]);
  });

  it("runs only the rules in scope", () => {
    expect(checkFile("src/a.ts", "console.log(user.password);", new Set(["X-04"]))).toEqual([]);
  });

  it("reads which lines a change added", () => {
    const diff = ["diff --git a/x.ts b/x.ts", "--- a/x.ts", "+++ b/x.ts", "@@ -1,0 +2,2 @@", "+a", "+++ b/not-a-file", "@@ -5 +7 @@", "-b", "+c", "diff --git a/y b/y", "--- a/y", "+++ /dev/null", "@@ -1 +0,0 @@", "-z"].join("\n");
    expect([...addedLines(diff)].map(([file, lines]) => [file, [...lines]])).toEqual([["x.ts", [2, 3, 7]]]);
  });
});
