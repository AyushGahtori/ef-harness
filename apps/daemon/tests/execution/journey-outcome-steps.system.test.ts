// covers: AREA-AUDIT — journeys see "works, but wrongly": absent text, ticks, counts, order, an old cookie, a command's options
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit";
import type { JourneyStep } from "@ef-harness/planner";
import { runJourneys, type JourneyResult } from "../../src/execution/journey-check.js";

function project(files: Readonly<Record<string, string>>): string {
  const checkout = tempDir("ef-outcome");
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(checkout, ...rel.split("/"));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }
  return checkout;
}

const run = async (checkout: string, ...journeys: (readonly JourneyStep[])[]): Promise<JourneyResult[]> =>
  runJourneys({
    journeys: journeys.map((steps, index) => ({ featureId: `F-${String(index)}`, title: `Feature ${String(index)}`, steps })),
    checkoutPath: checkout,
    stateDir: tempDir("ef-outcome-state"),
  });

const PAGE = `<!doctype html><html><body>
<label>Box <input type="checkbox" aria-label="Done"></label>
<label>Name <input id="name" value="Dune"></label>
<label>Kind <select id="kind"><option value="a">a</option><option value="b">b</option></select></label>
<label>File <input id="file" type="file"></label>
<p id="seen"></p>
<ul><li>Apple</li><li>Pear</li><li hidden>Plum</li></ul>
<button type="button" id="drop">Delete</button>
<script>
  document.getElementById("kind").addEventListener("change", (event) => { document.getElementById("seen").textContent = "picked " + event.target.value; });
  document.getElementById("file").addEventListener("change", (event) => { document.getElementById("seen").textContent = "got " + event.target.files[0].name; });
  document.getElementById("drop").addEventListener("click", () => { if (confirm("Sure?")) document.querySelector("li").remove(); });
</script></body></html>`;

const SERVER = `import http from "node:http";
const open = new Set();
let next = 1;
http.createServer((req, res) => {
  const sid = /sid=(\\w+)/.exec(req.headers.cookie ?? "")?.[1];
  if (req.url === "/api/login") { open.add("k1"); res.setHeader("set-cookie", "sid=k1; Path=/"); return res.end("{}"); }
  if (req.url === "/api/logout") { if (process.env.KEEP !== "1") {} res.setHeader("set-cookie", "sid=; Path=/; Max-Age=0"); return res.end("{}"); }
  if (req.url === "/api/things" && req.method === "POST") return res.end(JSON.stringify({ id: next++ }));
  if (req.url.startsWith("/api/things/")) return res.end("thing " + req.url.split("/").pop());
  if (req.url === "/api/echo") { let sent = ""; req.on("data", (part) => { sent += part; }); return req.on("end", () => res.end(sent)); }
  if (req.url === "/api/me") { res.statusCode = open.has(sid) ? 200 : 401; return res.end("me"); }
  res.end("<p>up</p>");
}).listen(Number(process.env.PORT), "127.0.0.1");
`;

/** A form that saves over the API, and one page for each thing. */
const SHOP = `import http from "node:http";
http.createServer((request, response) => {
  if (request.method === "POST") return void response.writeHead(201, { "content-type": "application/json" }).end('{"ok":true,"data":{"part":{"id":"p-7"}}}');
  const part = /^\\/parts\\/(.+)$/.exec(request.url);
  response.writeHead(200, { "content-type": "text/html" }).end(part ? "<h1>Part " + part[1] + "</h1>" : "<h1>Parts</h1><button onclick=\\"fetch('/api/parts', { method: 'POST' })\\">Add</button>");
}).listen(process.env.PORT);`;

describe("outcome steps", () => {
  it("passes what holds and fails what does not, on a page", async () => {
    const good: JourneyStep[] = [
      { do: "goto", path: "/" },
      { do: "expectChecked", target: "role=checkbox[name=Done]", checked: false },
      { do: "click", target: "role=checkbox[name=Done]" },
      { do: "expectChecked", target: "role=checkbox[name=Done]", checked: true },
      { do: "expectValue", target: "label=Name", value: "Dune" },
      { do: "expectCount", target: "li", count: 2 },
      { do: "expectNoText", text: "Plum" },
      { do: "expectGone", target: "testid=nothing" },
      { do: "expectOrder", texts: ["Apple", "Pear"] },
      { do: "fill", target: "label=Kind", value: "b" },
      { do: "expectText", text: "picked b" },
      { do: "fill", target: "label=File", value: "report.txt" },
      { do: "expectText", text: "got report.txt" },
      { do: "click", target: "role=button[name=Delete]" },
      { do: "expectNoText", text: "Apple" },
    ];
    const bad = (step: JourneyStep): JourneyStep[] => [{ do: "goto", path: "/" }, step];
    const results = await run(
      project({ "index.html": PAGE }),
      good,
      bad({ do: "expectNoText", text: "Apple" }),
      bad({ do: "expectCount", target: "li", count: 3 }),
      bad({ do: "expectOrder", texts: ["Pear", "Apple"] }),
      bad({ do: "expectChecked", target: "role=checkbox[name=Done]", checked: true }),
    );
    expect(results.map((result) => [result.status, result.detail])).toEqual([
      ["passed", ""],
      ["failed", expect.stringContaining("still there")],
      ["failed", expect.stringContaining("there are 2")],
      ["failed", expect.stringContaining("does not come after")],
      ["failed", expect.stringContaining("not ticked")],
    ]);
  }, 180_000);

  it("uses the id of the last answer and sends the cookie from before a sign-out", async () => {
    const checkout = project({ "package.json": JSON.stringify({ type: "module", scripts: { start: "node server.mjs" } }), "server.mjs": SERVER });
    const [result] = await run(checkout, [
      { do: "request", method: "POST", path: "/api/things" },
      { do: "request", method: "GET", path: "/api/things/{id}" },
      { do: "expectBody", contains: "thing 1" },
      { do: "expectNoBody", contains: "thing 2" },
      { do: "request", method: "POST", path: "/api/echo", body: '{"thingId":"{id}"}' },
      { do: "expectBody", contains: '"thingId":"1"' },
      { do: "request", method: "POST", path: "/api/login" },
      { do: "request", method: "POST", path: "/api/logout" },
      { do: "request", method: "GET", path: "/api/me" },
      { do: "expectStatus", status: 401 },
      // This server forgets to end the session: the old cookie still works.
      { do: "request", method: "GET", path: "/api/me", cookie: "before" },
      { do: "expectStatus", status: 401 },
    ]);
    expect(result).toMatchObject({ status: "failed", detail: expect.stringContaining("the answer was 200") });
  }, 60_000);

  it("opens the page of the thing the form just saved", async () => {
    const checkout = project({ "package.json": JSON.stringify({ type: "module", scripts: { start: "node server.mjs" } }), "server.mjs": SHOP });
    const add: JourneyStep[] = [{ do: "goto", path: "/" }, { do: "click", target: "role=button[name=Add]" }];
    const results = await run(
      checkout,
      [...add, { do: "goto", path: "/parts/{id}" }, { do: "expectText", text: "Part p-7" }],
      [...add, { do: "goto", path: "/parts/:partId" }, { do: "expectText", text: "Part p-7" }],
      [{ do: "goto", path: "/parts/{id}" }, { do: "expectText", text: "Part" }],
    );
    expect(results.map((result) => [result.status, result.detail])).toEqual([["passed", ""], ["passed", ""], ["failed", expect.stringContaining("no earlier answer had an id")]]);
  }, 180_000);

  it("runs a command with its files and options, with nothing to start", async () => {
    const checkout = project({
      "package.json": JSON.stringify({ bin: "cli.js" }),
      "cli.js": `const fs = require("node:fs"); const [name, flag] = process.argv.slice(2); if (!name || !fs.existsSync(name)) process.exit(2); const text = fs.readFileSync(name, "utf8").trim(); console.log(flag === "--loud" ? text.toUpperCase() : text);`,
    });
    const files = { "in.txt": "hello\n" };
    const results = await run(
      checkout,
      [
        { do: "run", args: ["in.txt", "--loud"], files },
        { do: "expectExit", code: 0 },
        { do: "expectBody", contains: "HELLO" },
      ],
      [
        { do: "run", args: ["in.txt"], files },
        { do: "expectBody", contains: "HELLO" },
      ],
    );
    expect(results.map((result) => result.status).sort()).toEqual(["failed", "passed"]);
    expect(fs.existsSync(path.join(checkout, "in.txt"))).toBe(false);
  }, 60_000);
});
