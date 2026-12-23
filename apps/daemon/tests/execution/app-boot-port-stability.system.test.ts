// covers: AREA-AUDIT — app-boot-port uses the project's own port and catches servers that crash right after answering
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit";
import { createProjectAppBootPort } from "../../src/execution/app-boot-port.js";
import { freeLoopbackPort } from "../../src/preview/dev-process.js";

function makeProject(files: Readonly<Record<string, string>>): { dir: string; state: string } {
  const dir = tempDir("ef-boot-stab-app");
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text, "utf8");
  }
  return { dir, state: tempDir("ef-boot-stab-state") };
}

describe("app-boot-port post-boot stability and port isolation", () => {
  it("fails boot when a server answers once and then exits 250ms later", async () => {
    const { dir, state } = makeProject({
      "package.json": JSON.stringify({ name: "flaky-server", private: true, scripts: { start: "node server.mjs" } }),
      "server.mjs": [
        'import http from "node:http";',
        "const port = Number(process.env.PORT) || 3000;",
        'const srv = http.createServer((_req, res) => { res.writeHead(200); res.end("ok"); });',
        'srv.listen(port, "127.0.0.1", () => {',
        '  console.log(`listening on http://127.0.0.1:${port}`);',
        '  setTimeout(() => { console.error("fatal post-boot crash"); process.exit(1); }, 250);',
        "});",
      ].join("\n"),
    });

    await expect(
      createProjectAppBootPort({ worktreePath: dir, stateDir: state }).boot(),
    ).rejects.toThrow(/exited shortly after starting|stopped answering|stopped before it answered/i);
  }, 60_000);

  it("starts an app that listens on its own fixed port and prints no address", async () => {
    const fixed = await freeLoopbackPort(40000 + (process.pid % 20000));
    const { dir, state } = makeProject({
      ".ef/project.yaml": `port: ${String(fixed)}\n`,
      "package.json": JSON.stringify({ name: "fixed-port", private: true, scripts: { start: "node server.mjs" } }),
      "server.mjs": [
        'import http from "node:http";',
        'const srv = http.createServer((_req, res) => { res.writeHead(200); res.end("healthy"); });',
        `srv.listen(${String(fixed)}, "127.0.0.1", () => console.log("Server running"));`,
      ].join("\n"),
    });

    const app = await createProjectAppBootPort({ worktreePath: dir, stateDir: state }).boot();
    try {
      expect(await (await fetch(app.baseUrl!)).text()).toBe("healthy");
      expect(app.alive()).toBe(true);
    } finally {
      await app.stop();
    }
  }, 60_000);

  it("falls back to node src/server.ts when package.json omits start and dev scripts", async () => {
    const { dir, state } = makeProject({
      "package.json": JSON.stringify({ name: "no-start-script", private: true, type: "module", scripts: {} }),
      "index.html": "<!doctype html><html><body>static fallback</body></html>",
      "src/server.ts": [
        'import http from "node:http";',
        "const port = Number(process.env.PORT) || 3000;",
        'const srv = http.createServer((req, res) => {',
        '  if (req.url === "/api/ping") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ ok: true })); return; }',
        '  res.writeHead(200, { "content-type": "text/html" }); res.end("<h1>live server</h1>");',
        "});",
        'srv.listen(port, "127.0.0.1", () => console.log(`listening on http://127.0.0.1:${port}`));',
      ].join("\n"),
    });

    const app = await createProjectAppBootPort({ worktreePath: dir, stateDir: state }).boot();
    try {
      const api = await fetch(`${app.baseUrl!}/api/ping`);
      expect(api.status).toBe(200);
      expect(await api.json()).toEqual({ ok: true });
    } finally {
      await app.stop();
    }
  }, 60_000);
});
