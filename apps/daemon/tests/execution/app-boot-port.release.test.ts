// covers: AREA-AUDIT — the built app is started for checking, fails fast when it crashes, and leaves nothing running
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit";
import { createProjectAppBootPort } from "../../src/execution/app-boot-port.js";

const SERVER = `const http = require("node:http");
http.createServer((_q, res) => res.end("up")).listen(Number(process.env.PORT), "127.0.0.1", () => console.log("ready"));
`;

function project(files: Readonly<Record<string, string>>): { dir: string; state: string } {
  const dir = tempDir("ef-boot-app");
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  return { dir, state: tempDir("ef-boot-state") };
}

const listening = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = net.connect({ port, host: "127.0.0.1" });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });

describe("the app boot port", () => {
  it("answers on a free port, and stop() ends the whole process tree and frees it", async () => {
    // Through pnpm, so the server is a grandchild of the process that was started.
    const { dir, state } = project({ "package.json": '{"name":"a","private":true,"scripts":{"dev":"node server.js"}}', "server.js": SERVER });
    const app = await createProjectAppBootPort({ worktreePath: dir, stateDir: state }).boot();
    const port = Number(new URL(app.baseUrl!).port);
    expect(await (await fetch(app.baseUrl!)).text()).toBe("up");
    expect(app.alive()).toBe(true);

    await app.stop();

    for (let i = 0; i < 40 && (await listening(port)); i += 1) await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await listening(port)).toBe(false);
  }, 60_000);

  it("runs build before start when the project has both, and a failed build says why", async () => {
    const { dir, state } = project({
      ".ef/project.yaml": "framework: node\npackageManager: pnpm\nbuild: node build.js\nstart: node server.js\n",
      "build.js": 'console.error("Type error: title is missing"); process.exit(1);',
      "server.js": SERVER,
    });
    await expect(createProjectAppBootPort({ worktreePath: dir, stateDir: state }).boot()).rejects.toThrow(/title is missing/);
  }, 60_000);

  it("a server that crashes is reported at once, with what it printed", async () => {
    const { dir, state } = project({ ".ef/project.yaml": "framework: node\npackageManager: pnpm\ndev: node crash.js\n", "crash.js": 'throw new Error("boom on start");' });
    const started = Date.now();
    await expect(createProjectAppBootPort({ worktreePath: dir, stateDir: state }).boot()).rejects.toThrow(/boom on start/);
    expect(Date.now() - started).toBeLessThan(10_000);
  }, 60_000);

  it("serves a project of plain files, only from inside its folder", async () => {
    const { dir, state } = project({ "index.html": "<h1>Plain</h1>", "about.html": "<h1>About</h1>" });
    const app = await createProjectAppBootPort({ worktreePath: dir, stateDir: state }).boot();
    const port = Number(new URL(app.baseUrl!).port);
    expect(await (await fetch(app.baseUrl!)).text()).toBe("<h1>Plain</h1>");
    expect(await (await fetch(`${app.baseUrl!}/about`)).text()).toBe("<h1>About</h1>");
    expect((await fetch(`${app.baseUrl!}/%2e%2e%2f%2e%2e%2fsecret`)).status).toBe(404);

    await app.stop();

    expect(app.alive()).toBe(false);
    expect(await listening(port)).toBe(false);
  });

  it("a project with no way to run says so", async () => {
    const { dir, state } = project({ "readme.txt": "x" });
    await expect(createProjectAppBootPort({ worktreePath: dir, stateDir: state }).boot()).rejects.toThrow(/no dev\/start script/);
  });
});
