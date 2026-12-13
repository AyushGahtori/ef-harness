// covers: AREA-PLUGIN — what the model really receives when the daemon borrows the app's provider.
// The real built app engine (ef-cli.exe), the real EF plugin and a real daemon; only the AI provider is faked.
// host-models.test.ts calls applyContext itself, so it cannot see which hook the app fires or which message shape it
// reads. This one can. Skipped where the app engine or the built plugin is absent.
import { execFile, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { inProcessDaemon, type TestDaemon } from "@ef-harness/test-kit/daemon.js";

const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const engine = path.resolve(pluginDir, "../../../ef-harness-app/packages/cli/dist/cli-windows-x64/bin/ef-cli.exe");
const available = fs.existsSync(engine) && fs.existsSync(path.join(pluginDir, "dist", "server", "index.js"));

const REPLY = '{"say":"hello from the fake provider"}';

interface Bridge {
  hasHost(capability?: string): boolean;
  request(method: string, payload: unknown, options?: { timeoutMs?: number }): Promise<unknown>;
}

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
}, 60_000);

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

function pluginLog(profileDir: string): string {
  const dir = path.join(profileDir, "logs");
  if (!fs.existsSync(dir)) return "(no logs folder)";
  return fs.readdirSync(dir).filter((f) => f.includes("plugin")).map((f) => fs.readFileSync(path.join(dir, f), "utf8")).join("\n");
}

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const port = (server.address() as net.AddressInfo).port;
  await new Promise<void>((done) => server.close(() => done()));
  return port;
}

async function fakeProvider(bodies: string[]): Promise<string> {
  const server = http.createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      if (!req.url?.endsWith("/chat/completions")) {
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ object: "list", data: [] }));
        return;
      }
      bodies.push(body);
      const base = { id: "c1", object: "chat.completion.chunk", created: 0, model: "fake-model" };
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: REPLY }, finish_reason: null }] })}\n\n`);
      res.write(
        `data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 40, completion_tokens: 9, total_tokens: 49 } })}\n\n`,
      );
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  cleanups.push(() => new Promise<void>((done) => server.close(() => done())));
  return `http://127.0.0.1:${(server.address() as net.AddressInfo).port}/v1`;
}

/** Starts the app engine on a temp home, with the EF plugin and only the fake provider. */
async function startEngine(daemon: TestDaemon, providerUrl: string): Promise<() => string> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "efh-engine-"));
  const config = path.join(root, "config", "ef-harness");
  const project = path.join(root, "project");
  for (const dir of [config, project, path.join(root, "home"), path.join(root, "appdata"), path.join(root, "tmp")]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(
    path.join(config, "opencode.json"),
    JSON.stringify({
      $schema: "https://opencode.ai/config.json",
      plugin: [pluginDir],
      enabled_providers: ["fake"],
      model: "fake/fake-model",
      provider: {
        fake: { npm: "@ai-sdk/openai-compatible", options: { baseURL: providerUrl, apiKey: "placeholder-not-a-key" }, models: { "fake-model": {} } },
      },
    }),
  );
  const port = await freePort();
  const password = "engine-test-only";
  const child: ChildProcess = spawn(engine, ["serve", "--print-logs", "--log-level", "debug", "--hostname", "127.0.0.1", "--port", String(port)], {
    cwd: project,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      HOME: path.join(root, "home"),
      USERPROFILE: path.join(root, "home"),
      APPDATA: path.join(root, "appdata"),
      LOCALAPPDATA: path.join(root, "appdata"),
      TEMP: path.join(root, "tmp"),
      TMP: path.join(root, "tmp"),
      XDG_CONFIG_HOME: path.join(root, "config"),
      XDG_DATA_HOME: path.join(root, "data"),
      XDG_STATE_HOME: path.join(root, "state"),
      XDG_CACHE_HOME: path.join(root, "cache"),
      OPENCODE_CONFIG_DIR: config,
      OPENCODE_CONFIG: path.join(config, "opencode.json"),
      OPENCODE_DB: path.join(root, "data", "opencode.db"),
      OPENCODE_DISABLE_AUTOUPDATE: "1",
      OPENCODE_SERVER_PASSWORD: password,
      EF_HARNESS_PROFILE: daemon.profileDir,
      EF_HARNESS_PIPE: daemon.pipePath,
      // The plugin replaces a daemon of another version with its own. Here it must use this test's daemon, never start one.
      EF_HARNESS_DAEMON_VERSION: "test-kit",
      EF_PLUGIN_AUTOLAUNCH: "0",
    },
  });
  let log = "";
  child.stdout?.on("data", (chunk) => (log += chunk));
  child.stderr?.on("data", (chunk) => (log += chunk));
  cleanups.push(async () => {
    if (child.pid !== undefined && child.exitCode === null) {
      await new Promise<void>((done) => execFile("taskkill", ["/PID", String(child.pid), "/T", "/F"], () => done()));
    }
    await sleep(500);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  // The engine loads a folder's plugins on the first request about that folder.
  const headers = { authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}` };
  const where = `location%5Bdirectory%5D=${encodeURIComponent(project)}`;
  const bridge = (daemon.raw as unknown as { hostBridge: Bridge }).hostBridge;
  const deadline = Date.now() + 90_000;
  let last = "";
  while (!bridge.hasHost("models") && Date.now() < deadline) {
    await fetch(`http://127.0.0.1:${port}/api/agent?${where}`, { headers, signal: AbortSignal.timeout(5_000) })
      .then(async (res) => (last = `${res.status} ${(await res.text()).slice(0, 300)}`))
      .catch((error: unknown) => (last = String(error)));
    await sleep(500);
  }
  if (!bridge.hasHost("models")) {
    throw new Error(
      `the EF plugin never registered as a model host (last reply: ${last.slice(0, 200)})\n${pluginLog(daemon.profileDir).slice(-3000)}\n${log.slice(-3000)}`,
    );
  }
  return () => log;
}

describe.skipIf(!available)("a model call through the real app engine", () => {
  it("sends the whole prompt to the provider and returns its reply", async () => {
    const bodies: string[] = [];
    const daemon = await inProcessDaemon();
    cleanups.push(() => daemon.close());
    const log = await startEngine(daemon, await fakeProvider(bodies));
    const bridge = (daemon.raw as unknown as { hostBridge: Bridge }).hostBridge;

    const reply = (await bridge.request(
      "models.generate",
      {
        role: "worker",
        providerID: "fake",
        modelID: "fake-model",
        lineageKey: "proj:worker",
        maxOutputTokens: 1234,
        reasoningEffort: "low",
        expectJson: true,
        layout: {
          role: "MARK-ROLE worker",
          stageGuide: "MARK-STAGE-GUIDE call write_new_file",
          snapshot: { revision: "r1", body: { goal: "MARK-SNAPSHOT" } },
          history: [
            { role: "user", text: "MARK-HISTORY-USER" },
            { role: "assistant", text: "MARK-HISTORY-ASSISTANT" },
          ],
          volatile: [{ role: "user", text: "MARK-VOLATILE" }],
        },
      },
      { timeoutMs: 90_000 },
    )) as { text: string };

    expect(reply.text, log().slice(-3000)).toContain("hello from the fake provider");
    const sent = bodies.at(-1) ?? "";
    for (const mark of ["MARK-ROLE", "MARK-STAGE-GUIDE", "MARK-SNAPSHOT", "MARK-HISTORY-USER", "MARK-HISTORY-ASSISTANT", "MARK-VOLATILE"]) {
      expect(sent).toContain(mark);
    }
    const body = JSON.parse(sent) as { tools?: unknown[]; max_tokens?: number; max_completion_tokens?: number; reasoning_effort?: string };
    expect(body.reasoning_effort).toBe("low");
    expect(body.tools ?? []).toHaveLength(0);
    expect(body.max_tokens ?? body.max_completion_tokens).toBe(1234);
  }, 240_000);
});
