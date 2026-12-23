// covers: AREA-AUDIT — app-boot-port uses an ephemeral loopback port and catches servers that crash right after answering
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit";
import { createProjectAppBootPort } from "../../src/execution/app-boot-port.js";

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

  it("picks an ephemeral port instead of colliding on default port 3000", async () => {
    const { dir, state } = makeProject({
      "package.json": JSON.stringify({ name: "healthy-server", private: true, scripts: { start: "node server.mjs" } }),
      "server.mjs": [
        'import http from "node:http";',
        "const port = Number(process.env.PORT) || 3000;",
        'const srv = http.createServer((_req, res) => { res.writeHead(200); res.end("healthy"); });',
        'srv.listen(port, "127.0.0.1", () => console.log(`listening on http://127.0.0.1:${port}`));',
      ].join("\n"),
    });

    const app = await createProjectAppBootPort({ worktreePath: dir, stateDir: state }).boot();
    try {
      const port = Number(new URL(app.baseUrl!).port);
      expect(port).not.toBe(3000);
      expect(port).toBeGreaterThan(1024);
      expect(await (await fetch(app.baseUrl!)).text()).toBe("healthy");
      expect(app.alive()).toBe(true);
    } finally {
      await app.stop();
    }
  }, 60_000);
});
