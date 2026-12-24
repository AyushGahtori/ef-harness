// covers: AREA-IPC — a backend whose standard input is held open can still protect its pipe
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const transport = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "dist", "transport", "index.js")).href;

describe("protecting the pipe while standard input is being read", () => {
  it.runIf(process.platform === "win32")("listens without waiting for a line that never comes", async () => {
    const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), "ef-stdin-"));
    const script = path.join(directory, "serve.mjs");
    await fs.promises.writeFile(
      script,
      `import { NamedPipeServer, SessionTokenStore, testPipePath } from ${JSON.stringify(transport)};
process.stdin.on("data", () => {});
await new Promise((done) => setTimeout(done, 200));
const tokenStore = new SessionTokenStore({ directory: ${JSON.stringify(directory)} });
const server = new NamedPipeServer({ pipePath: testPipePath(), tokenStore, daemonVersion: "0.0.0-test" });
await server.listen();
console.log("listening");
await server.close();
process.exit(0);
`,
    );
    const child = spawn(process.execPath, [script], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
    const code = await new Promise((done) => child.once("exit", done));
    await fs.promises.rm(directory, { recursive: true, force: true });
    expect(output).toContain("listening");
    expect(code).toBe(0);
  }, 25_000);
});
