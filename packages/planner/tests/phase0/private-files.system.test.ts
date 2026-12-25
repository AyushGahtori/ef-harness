// covers: AREA-PLAN — a started starter never sends its data file or its server code, in dev and in the built app
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { filesForTask, USED_BY_OTHERS } from "../../src/phase0/foundation-files.js";

const DATA = "SQLite format 3\u0000 names and phone numbers";
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ef-private-")));
const stops: (() => Promise<unknown>)[] = [];
const ports: Record<string, number> = {};

function write(name: string, text: string): void {
  fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
  fs.writeFileSync(path.join(root, name), text);
}

beforeAll(async () => {
  for (const [name, text] of Object.entries(filesForTask("P0.1", "web_saas", "React, Vite"))) write(name, text);
  // The React plugin is not what is tested here.
  write("vite.config.ts", fs.readFileSync(path.join(root, "vite.config.ts"), "utf8").replace('import react from "@vitejs/plugin-react";', 'const react = () => ({ name: "react" });'));
  for (const name of ["db/app.sqlite", "db/app.sqlite-wal", "db/app.sqlite-shm", "data.db", ".env"]) write(name, DATA);
  write("src/db/database.ts", `export const where = "${DATA}";\n`);
  write("dist/index.html", "<p>built</p>");
  const require = createRequire(import.meta.url);
  const vitest = createRequire(require.resolve("vitest/package.json"));
  const manifest = vitest.resolve("vite/package.json");
  fs.mkdirSync(path.join(root, "node_modules"), { recursive: true });
  fs.symlinkSync(path.dirname(manifest), path.join(root, "node_modules", "vite"), "junction");
  const vite = (await import(pathToFileURL(vitest.resolve("vite")).href)) as typeof import("vite");
  const options = { root, configFile: path.join(root, "vite.config.ts"), logLevel: "silent" as const };
  const dev = await vite.createServer({ ...options, server: { port: 0, host: "127.0.0.1" } });
  await dev.listen();
  const built = await vite.preview({ ...options, preview: { port: 0, host: "127.0.0.1" } });
  stops.push(() => dev.close(), () => new Promise((resolve) => built.httpServer.close(resolve)));
  ports["dev"] = (dev.httpServer!.address() as AddressInfo).port;
  ports["built"] = (built.httpServer.address() as AddressInfo).port;
}, 60_000);

afterAll(async () => {
  for (const stop of stops) await stop();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
});

/** The path goes out as written: nothing tidies it on the way. */
const get = (port: number, asked: string): Promise<{ status: number; body: string }> =>
  new Promise((resolve, reject) => {
    http
      .get({ host: "127.0.0.1", port, path: asked }, (response) => {
        let body = "";
        response.on("data", (part) => (body += String(part)));
        response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
      })
      .on("error", reject);
  });

const asked = (): string[] => {
  const absolute = root.replaceAll("\\", "/").replace(/^\/?/, "/");
  return [
    "/db/app.sqlite", "/db/app.sqlite?raw", "/db/app.sqlite?url", "/db/app.sqlite?import", "/db/app.sqlite?raw&import",
    `/@fs${absolute}/db/app.sqlite`, `/@fs${absolute}/db/app.sqlite?raw`,
    "/db/app%2Esqlite", "/db%2Fapp.sqlite", "/%64b/app.sqlite", "/%2e/db/app.sqlite", "/DB/APP.SQLITE", "/db\\app.sqlite", "/db%5Capp.sqlite", "//db//app.sqlite", "/src/../db/app.sqlite",
    "/db/app.sqlite-wal", "/db/app.sqlite-shm", "/data.db", "/data.db?raw", "/.env", "/.env?raw",
    "/src/server.ts", "/src/server.ts?raw", "/src/db/database.ts", `/@fs${absolute}/src/server.ts?raw`,
  ];
};

describe.each(["dev", "built"])("the %s server of a starter", (which) => {
  it("sends neither the data nor the server code", async () => {
    const leaked: string[] = [];
    for (const item of asked()) {
      const { body } = await get(ports[which]!, item);
      if (/SQLite format|names and phone|handleApi|export const routes/.test(body)) leaked.push(item);
    }
    expect(leaked).toEqual([]);
  });

  it("refuses the other names Windows opens a file by", async () => {
    for (const item of ["/db/app.sqlite.", "/db/app.sqlite%20", "/db/app.sqlite::$DATA", "/db./app.sqlite", "/db%5Capp.sqlite", "/DB/APP~1.SQL", "/src/server.ts."]) {
      expect([item, (await get(ports[which]!, item)).status]).toEqual([item, 403]);
    }
  });

  it("still answers /api", async () => {
    const { status, body } = await get(ports[which]!, "/api/nothing");
    expect([status, body.includes("NOT_FOUND")]).toEqual([404, true]);
  });
});

describe("how a starter is started", () => {
  const scripts = (overview: string): Record<string, string> => (JSON.parse(filesForTask("P0.1", "web_saas", overview)["package.json"]!) as { scripts: Record<string, string> }).scripts;

  it("keeps the dev server on this computer and serves the build to the network only where others use the app", () => {
    const shared = scripts(`React, Vite\n${USED_BY_OTHERS}`);
    expect([shared["dev"], shared["start"]]).toEqual(["vite --host 127.0.0.1 --port 3000", "vite build && vite preview --host 0.0.0.0 --port 3000"]);
    expect(scripts("React, Vite")["start"]).toBe("vite build && vite preview --host 127.0.0.1 --port 3000");
  });
});
