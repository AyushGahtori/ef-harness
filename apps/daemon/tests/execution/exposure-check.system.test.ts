// covers: AREA-BUILD — the running app is asked, without a sign-in, for what a stranger must not get
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit";
import { runScriptsOf } from "../../src/execution/app-boot-port.js";
import { exposureProblems, protectedReads } from "../../src/execution/exposure-check.js";

const servers: http.Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

async function app(answers: Readonly<Record<string, string>>): Promise<string> {
  const server = http.createServer((request, response) => {
    const body = answers[(request.url ?? "").split("?")[0]!];
    response.writeHead(body === undefined ? 404 : 200).end(body ?? "no");
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
}

function checkout(files: Readonly<Record<string, string>>): string {
  const root = tempDir("ef-exposure");
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
  return root;
}

const files = { "src/db/database.ts": "export function getDatabase() {}", "src/http/router.ts": "export const fromThisComputer = () => true;" };
const exposure = { protectedReads: ["/api/orders"], localSetup: true };

describe("what a stranger gets from the running app", () => {
  it("finds the data file, an open owner list and a first password anyone may choose", async () => {
    const url = await app({ "/db/app.sqlite": "SQLite format 3 rows", "/api/orders": '{"ok":true,"data":[]}' });
    expect((await exposureProblems(url, checkout(files), exposure)).map((item) => item.code)).toEqual(["private-file-sent", "open-route:/api/orders", "open-first-password"]);
  });

  it("finds nothing in an app that refuses them, also when every other address shows its page", async () => {
    const url = await app({ "/db/app.sqlite": "<!doctype html><p>app</p>", "/api/orders": '{"ok":false,"error":{"code":"SIGN_IN"}}' });
    const built = checkout({ ...files, "src/features/owner/setup.ts": "if (!fromThisComputer(request)) return fail();" });
    expect(await exposureProblems(url, built, exposure)).toEqual([]);
  });

  it("takes as protected what only signed-in pages read, or what refuses by its own statuses", () => {
    const screens = [{ signed_in: false, calls: ["contract:list-products"] }, { signed_in: true, calls: ["contract:list-products", "contract:list-orders"] }];
    const contracts = [
      { id: "contract:list-products", method: "GET", route: "/api/products" },
      { id: "contract:list-orders", method: "GET", route: "/api/orders" },
      { id: "contract:summary", method: "GET", route: "/api/summary", statuses: [{ code: 401 }] },
      { id: "contract:one", method: "GET", route: "/api/orders/:id", statuses: [{ code: 401 }] },
    ];
    expect(protectedReads(screens, contracts)).toEqual(["/api/orders", "/api/summary"]);
  });
});

describe("the app EF itself starts", () => {
  it("is the dev server on this computer, not the start command that serves the network", () => {
    const root = checkout({ "package.json": JSON.stringify({ scripts: { dev: "vite --host 127.0.0.1", build: "vite build", start: "vite build && vite preview --host 0.0.0.0" } }) });
    expect(runScriptsOf(root)).toMatchObject({ start: null, dev: "pnpm run dev" });
  });
});
