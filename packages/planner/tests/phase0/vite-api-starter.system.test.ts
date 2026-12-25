// covers: the React starter answers /api from src/server.ts in dev and in preview; without it every saved change is a 404
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { filesForTask } from "../../src/phase0/foundation-files.js";

let root = "";
const running: ChildProcess[] = [];
const vite = realpathSync(path.resolve("apps/opencode-plugin/node_modules/vite"));

function write(relative: string, text: string): void {
  const file = path.join(root, ...relative.split("/"));
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text, "utf8");
}

beforeAll(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "ef-vite-api-")));
  for (const [file, text] of Object.entries(filesForTask("P0.1", "web_saas", "Node.js 22, React 18, SQLite 3"))) write(file, text);
  mkdirSync(path.join(root, "node_modules"));
  symlinkSync(vite, path.join(root, "node_modules", "vite"), "junction");
  // The page is not under test, so the React plugin is a stand-in.
  write("node_modules/@vitejs/plugin-react/package.json", '{"name":"@vitejs/plugin-react","type":"module","exports":"./index.js"}');
  write("node_modules/@vitejs/plugin-react/index.js", 'export default () => ({ name: "react" });\n');
  write("src/main.tsx", "document.title = 'ready';\n");
  write("dist/index.html", "<!doctype html><title>built</title>");
});

afterAll(async () => {
  await Promise.all(
    running.map((child) => new Promise<void>((done) => (child.exitCode !== null ? done() : (child.once("exit", () => done()), child.kill())))),
  );
  rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
});

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  await new Promise<void>((done) => server.close(() => done()));
  return port;
}

async function start(...args: string[]): Promise<string> {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(vite, "bin", "vite.js"), ...args, "--host", "127.0.0.1", "--port", String(port), "--strictPort"], { cwd: root, windowsHide: true });
  running.push(child);
  let output = "";
  child.stdout?.on("data", (chunk: Buffer) => (output += chunk.toString()));
  child.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString()));
  const base = `http://127.0.0.1:${String(port)}`;
  for (let tries = 0; tries < 200; tries += 1) {
    if (await fetch(base).then(() => true, () => false)) return base;
    if (child.exitCode !== null) break;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`vite did not start: ${output}`);
}

describe("the React starter", () => {
  it.each([["dev", []], ["preview", ["preview"]]])("answers /api itself and serves the page in %s", async (_name, args) => {
    const base = await start(...args);
    const missing = await fetch(`${base}/api/tasks?x=1`, { method: "POST" });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ ok: false, error: { code: "NOT_FOUND", message: "Nothing answers POST /api/tasks" } });
    const page = await fetch(`${base}/`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("<title>");
    expect((await fetch(`${base}/apiary`)).headers.get("content-type")).toContain("text/html");
  }, 60_000);

  it("runs the feature code connected there, with a database that keeps its rows", async () => {
    write(
      "src/server.ts",
      `import type { IncomingMessage, ServerResponse } from "node:http";
import { DatabaseSync } from "node:sqlite";
const db = new DatabaseSync(":memory:");
db.exec("CREATE TABLE tasks (title TEXT)");
export async function handleApi(request: IncomingMessage, response: ServerResponse): Promise<void> {
  if (request.method === "POST") db.exec("INSERT INTO tasks VALUES ('Buy milk')");
  response.end(JSON.stringify(db.prepare("SELECT title FROM tasks").all()));
}
`,
    );
    const base = await start();
    await fetch(`${base}/api/tasks`, { method: "POST" });
    expect(await (await fetch(`${base}/api/tasks`)).json()).toEqual([{ title: "Buy milk" }]);
  }, 60_000);
});
