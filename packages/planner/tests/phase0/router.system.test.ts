// covers: AREA-PLAN — the starter's router: real Request and Response, :params, the one error shape, several cookies
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit";
import { filesForTask } from "../../src/phase0/foundation-files.js";

const DRIVE = `import http from "node:http";
import { handleApi, routes } from "./src/server.ts";
import { clientAddress, fromThisComputer, MAX_BODY_BYTES, SAVE_LIMIT, tooManySaves } from "./src/http/router.ts";
import { fail, ok } from "./src/http/envelope.ts";

const server = http.createServer((request, response) => void handleApi(request, response));
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const base = "http://127.0.0.1:" + server.address().port;
const seen = [];
const call = async (method, path, init = {}) => {
  const response = await fetch(base + path, { method, ...init });
  seen.push([method, path, response.status, await response.json(), response.headers.getSetCookie()]);
};
await call("GET", "/api/orders");
routes.push(
  { method: "GET", path: "/api/orders/:orderId", handler: (request, context) => ok({ id: context.params.orderId, cookie: request.headers.get("cookie") }) },
  { method: "GET", path: "/api/orders/open", handler: () => ok("open") },
  { method: "POST", path: "/api/orders", handler: async (request) => {
    const body = await request.json();
    const response = body.name ? ok(body, 201) : fail("INVALID_INPUT", "A name is needed.", 400);
    response.headers.append("set-cookie", "a=1; Path=/");
    response.headers.append("set-cookie", "b=2; Path=/");
    return response;
  } },
  { method: "GET", path: "/api/here", handler: (request) => ok({ here: fromThisComputer(request), elsewhere: fromThisComputer(new Request("http://x/")) }) },
  { method: "GET", path: "/api/broken", handler: () => { throw new Error("secret path /x/y"); } },
);
await call("GET", "/api/orders/a%20b?x=1", { headers: { cookie: "s=1" } });
await call("GET", "/api/orders/open");
await call("POST", "/api/orders", { body: JSON.stringify({ name: "Ann" }) });
await call("DELETE", "/api/orders");
await call("GET", "/api/broken");
await call("POST", "/api/orders", { body: "x".repeat(MAX_BODY_BYTES + 1) });
await call("GET", "/api/here", { headers: { "x-from-this-computer": "0" } });
server.close();
// A caller from another machine, whatever it claims: the address of the connection is what counts.
const { serve } = await import("./src/http/router.ts");
const { Readable } = await import("node:stream");
let sent = "";
const headers = {};
await serve(routes, Object.assign(Readable.from([]), { method: "GET", url: "/api/here", headers: { host: "a", "x-from-this-computer": "1" }, socket: { remoteAddress: "192.168.1.20" } }), { setHeader: () => {}, end: (body) => { sent = String(body); }, statusCode: 0 });
seen.push(["GET", "/api/here", 200, JSON.parse(sent), []]);
const address = async (remoteAddress, more = {}) => {
  let body = "";
  await serve([{ method: "GET", path: "/a", handler: (request) => ok(clientAddress(request)) }], Object.assign(Readable.from([]), { method: "GET", url: "/a", headers: { host: "a", "x-client-address": "9.9.9.9", ...more }, socket: { remoteAddress } }), { setHeader: () => {}, end: (text) => { body = String(text); }, statusCode: 0 });
  return JSON.parse(body).data;
};
const from = (who, method = "POST") => new Request("http://x/", { method, headers: who ? { "x-client-address": who } : {} });
const at = (minutes) => new Date(Date.UTC(2030, 0, 1, 10, minutes)).toISOString();
const many = (who, method) => Array.from({ length: SAVE_LIMIT + 1 }, () => tooManySaves(from(who, method), at(0))?.status ?? 0);
const limit = {
  addresses: [await address("192.168.1.20", { "x-forwarded-for": "8.8.8.8" }), await address("127.0.0.1"), await address("127.0.0.1", { "x-forwarded-for": "1.1.1.1, 8.8.8.8" })],
  stranger: many("192.168.1.20"),
  other: tooManySaves(from("192.168.1.21"), at(0)),
  reading: many("192.168.1.22", "GET").every((status) => status === 0),
  here: many("127.0.0.1").every((status) => status === 0) && many("").every((status) => status === 0),
  refused: await tooManySaves(from("192.168.1.20"), at(9)).json(),
  later: tooManySaves(from("192.168.1.20"), at(10)),
};
seen.push(["LIMIT", "", 0, limit, []]);
process.stdout.write(JSON.stringify(seen));
`;

describe.each([
  ["a Vite app", "Vite React"],
  ["a plain Node server", "Node, SQLite"],
])("the starter of %s", (_name, stack) => {
  it("answers through the router", () => {
    const root = tempDir("ef-router");
    for (const [file, source] of Object.entries(filesForTask("P0.1", "web_saas", stack))) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), source);
    }
    fs.writeFileSync(path.join(root, "drive.mjs"), DRIVE);
    const run = spawnSync(process.execPath, ["drive.mjs"], { cwd: root, encoding: "utf8", timeout: 60_000 });
    expect(run.status, run.stderr).toBe(0);
    // The server prints its setup code first.
    const seen = JSON.parse(run.stdout.slice(run.stdout.indexOf("\n[") + 1)) as [string, string, number, unknown, string[]][];
    const error = (code: string, message: unknown = expect.any(String)) => ({ ok: false, error: { code, message } });
    const limit = seen.pop()![3] as Record<string, unknown>;
    expect(limit).toEqual({
      addresses: ["192.168.1.20", "127.0.0.1", "8.8.8.8"],
      stranger: [...Array.from({ length: 100 }, () => 0), 429],
      other: null,
      reading: true,
      here: true,
      refused: error("TOO_MANY_REQUESTS"),
      later: null,
    });
    expect(seen.map(([, , status, body]) => [status, body])).toEqual([
      [404, error("NOT_FOUND", "Nothing answers GET /api/orders")],
      [200, { ok: true, data: { id: "a b", cookie: "s=1" } }],
      [200, { ok: true, data: "open" }],
      [201, { ok: true, data: { name: "Ann" } }],
      [405, error("METHOD_NOT_ALLOWED")],
      [500, error("INTERNAL", "Something went wrong.")],
      [413, error("TOO_LARGE")],
      // Sent from this computer, and the same request from another machine that claims to be local.
      [200, { ok: true, data: { here: true, elsewhere: false } }],
      [200, { ok: true, data: { here: false, elsewhere: false } }],
    ]);
    expect(seen[3]![4]).toEqual(["a=1; Path=/", "b=2; Path=/"]);
    expect(run.stdout).not.toContain("secret path");
  });
});
