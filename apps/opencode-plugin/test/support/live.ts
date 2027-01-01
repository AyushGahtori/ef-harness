/* eslint-disable @typescript-eslint/no-explicit-any -- these tests read JSON from a foreign (OpenCode) HTTP server, whose shape is asserted field by field */
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

export const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const repoRoot = path.resolve(pluginRoot, "..", "..");
export const daemonMain = path.join(repoRoot, "apps", "daemon", "dist", "bootstrap", "harnessd-main.js");
export const bundledPlugin = path.join(pluginRoot, "dist", "ef-harness.plugin.js");
const linuxLauncher = path.join(pluginRoot, "test", "support", "harnessd-linux-vault.mjs");

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export async function until<T>(label: string, fn: () => Promise<T | undefined | false> | T | undefined | false, timeoutMs = 60_000, everyMs = 200): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await sleep(everyMs);
  }
  throw new Error(`timed out waiting for ${label}`);
}

/** Path of the stock OpenCode v2.4.5 binary, or undefined when this machine does not have it. */
export function stockOpenCode(): string | undefined {
  const exe = process.env.OPENCODE_V245_EXE;
  return exe && fs.existsSync(exe) ? exe : undefined;
}

export function builtDaemonPresent(): boolean {
  return fs.existsSync(daemonMain) && fs.existsSync(bundledPlugin);
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
    server.on("error", reject);
  });
}

export interface LiveOptions {
  /** Run the daemon through the Linux test launcher (file vault double) so provider keys can be saved. */
  readonly linuxVaultDouble?: boolean;
  /** Extra environment for the OpenCode process (and therefore the harnessd it launches). */
  readonly env?: Record<string, string>;
  /** Folder contents to seed before OpenCode starts (empty by default: a fresh folder). */
  readonly projectFiles?: Record<string, string>;
}

export interface Live {
  readonly root: string;
  readonly projectDir: string;
  readonly profileDir: string;
  readonly pipePath: string;
  readonly tokenPath: string;
  readonly pluginLog: string;
  api(method: string, route: string, body?: unknown): Promise<{ status: number; json: any; text: string }>;
  pluginEvents(): Record<string, any>[];
  openCodeOutput(): string;
  daemonPid(): number | undefined;
  stateDb(): DatabaseSync;
  stop(): Promise<void>;
}

/**
 * Starts the REAL stock OpenCode server with the EF plugin loaded from `.opencode/plugins/`. The plugin
 * launches the REAL harnessd itself (that is part of what is under test). Every OpenCode XDG folder is a
 * throwaway, the server binds loopback with a random password, and no provider is connected to OpenCode, so
 * no OpenCode model request can leave the machine.
 */
export async function startLive(options: LiveOptions = {}): Promise<Live> {
  const exe = stockOpenCode();
  if (!exe) throw new Error("OPENCODE_V245_EXE is not set");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-live-"));
  const dirs = Object.fromEntries(
    ["data", "cache", "config", "state", "home", "project", "profile"].map((name) => {
      const dir = path.join(root, name);
      fs.mkdirSync(dir, { recursive: true });
      return [name, dir];
    }),
  ) as Record<string, string>;
  // Installed the way a user's plugin is: in the (sandboxed) GLOBAL config, so the project folder stays truly
  // fresh. A `.opencode/` folder inside the project would make harnessd treat the folder as an existing repo.
  // Stock OpenCode reads `<config>/opencode`; the EF app's own OpenCode build reads `<config>/ef-harness`.
  for (const app of ["opencode", "ef-harness"]) {
    const pluginDir = path.join(dirs.config!, app, "plugins");
    fs.mkdirSync(pluginDir, { recursive: true });
    fs.copyFileSync(bundledPlugin, path.join(pluginDir, "ef-harness.js"));
  }
  for (const [relative, content] of Object.entries(options.projectFiles ?? {})) {
    const target = path.join(dirs.project!, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  // Windows listens on a named pipe only, so a file path in the profile would fail with EACCES.
  const pipePath =
    process.platform === "win32" ? `\\\\.\\pipe\\ef-live-plugin-${crypto.randomUUID()}` : path.join(dirs.profile!, "harnessd.sock");
  const pluginLog = path.join(root, "plugin.jsonl");
  const serverOut = path.join(root, "opencode.out");
  const password = crypto.randomBytes(18).toString("base64url");
  const port = await freePort();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    XDG_DATA_HOME: dirs.data,
    XDG_CACHE_HOME: dirs.cache,
    XDG_CONFIG_HOME: dirs.config,
    XDG_STATE_HOME: dirs.state,
    OPENCODE_TEST_HOME: dirs.home,
    HOME: dirs.home,
    OPENCODE_SERVER_PASSWORD: password,
    EF_PLUGIN_LOG: pluginLog,
    EF_HARNESS_PROFILE: dirs.profile,
    EF_HARNESS_PIPE: pipePath,
    EF_HARNESS_NODE: process.execPath,
    EF_HARNESS_DAEMON_ENTRY: options.linuxVaultDouble ? linuxLauncher : daemonMain,
    EF_TEST_DAEMON_MAIN: daemonMain,
    EF_HARNESS_IDLE_MS: "3600000",
    NODE_USE_ENV_PROXY: "1",
    ...(options.env ?? {}),
  };
  const out = fs.openSync(serverOut, "w");
  const child: ChildProcess = spawn(exe, ["serve", "--hostname", "127.0.0.1", "--port", String(port), "--print-logs", "--log-level", "info"], {
    cwd: dirs.project,
    env,
    stdio: ["ignore", out, out],
  });
  let exited = false;
  child.on("exit", () => {
    exited = true;
  });
  const base = `http://127.0.0.1:${port}`;
  const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
  const api: Live["api"] = async (method, route, body) => {
    const response = await fetch(new URL(route, base), {
      method,
      headers: { authorization, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let json: any;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    return { status: response.status, json, text };
  };
  await until("opencode server to listen", () => /server listening/.test(fs.readFileSync(serverOut, "utf8")), 40_000);

  const readLog = (): Record<string, any>[] =>
    fs.existsSync(pluginLog)
      ? fs
          .readFileSync(pluginLog, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Record<string, any>)
      : [];
  const daemonPid = (): number | undefined => {
    const ready = path.join(dirs.profile!, "harnessd.ready.json");
    if (!fs.existsSync(ready)) return undefined;
    try {
      return (JSON.parse(fs.readFileSync(ready, "utf8")) as { pid?: number }).pid;
    } catch {
      return undefined;
    }
  };
  return {
    root,
    projectDir: dirs.project!,
    profileDir: dirs.profile!,
    pipePath,
    tokenPath: path.join(dirs.profile!, "session.token"),
    pluginLog,
    api,
    pluginEvents: readLog,
    openCodeOutput: () => fs.readFileSync(serverOut, "utf8"),
    daemonPid,
    stateDb() {
      // The project's own database holds `chat_turns`. The daemon also keeps an empty bootstrap project and
      // `projects/m1` (its built-in simulation bundle), so pick the database that actually holds turns.
      const projects = path.join(dirs.profile!, "projects");
      let best: { db: DatabaseSync; rows: number } | undefined;
      for (const name of fs.existsSync(projects) ? fs.readdirSync(projects) : []) {
        const file = path.join(projects, name, "state.db");
        if (!fs.existsSync(file)) continue;
        const db = new DatabaseSync(file, { readOnly: true });
        const has = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE name = 'chat_turns'").get();
        const rows = has ? Number((db.prepare("SELECT COUNT(*) AS n FROM chat_turns").get() as { n: number }).n) : -1;
        if (rows > (best?.rows ?? -1)) {
          best?.db.close();
          best = { db, rows };
        } else db.close();
      }
      if (!best) throw new Error("no project state.db with chat_turns yet");
      return best.db;
    },
    async stop() {
      if (!exited) {
        child.kill();
        await Promise.race([new Promise((resolve) => child.once("exit", resolve)), sleep(5_000)]);
      }
      fs.closeSync(out);
      const pid = daemonPid();
      if (pid) {
        try {
          process.kill(pid, "SIGTERM");
        } catch {
          // already gone
        }
      }
      await sleep(300);
      // Windows can still hold the folder while the processes wind down. A leftover temp folder is not a test failure.
      try {
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      } catch {
        // Windows can still hold the folder after the processes exit; a leftover folder is not a failure (see above).
      }
    },
  };
}

export interface RealDaemon {
  readonly profileDir: string;
  readonly pipePath: string;
  readonly tokenPath: string;
  readonly pid: number;
  stop(): Promise<void>;
}

/** A real harnessd process on a unix socket in a throwaway profile. `sim` runs its built-in simulated build task. */
export async function startRealDaemon(
  options: { sim?: boolean; timeoutMs?: number; vaultDouble?: boolean } = {},
): Promise<RealDaemon> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-daemon-"));
  const pipePath =
    process.platform === "win32"
      ? `\\\\.\\pipe\\ef-live-${crypto.randomUUID()}`
      : path.join(root, "harnessd.sock");
  const daemonEntry = options.vaultDouble ? linuxLauncher : daemonMain;
  const child = spawn(process.execPath, [daemonEntry], {
    env: {
      ...process.env,
      EF_HARNESS_PROFILE: root,
      EF_HARNESS_PIPE: pipePath,
      EF_HARNESS_IDLE_MS: "3600000",
      ...(options.vaultDouble ? { EF_TEST_DAEMON_MAIN: daemonMain } : {}),
      ...(options.sim ? { EF_HARNESS_SIM_TASK: "1", EF_HARNESS_SIM_STEP_MS: "700" } : {}),
    },
    stdio: "ignore",
  });
  const tokenPath = path.join(root, "session.token");
  await until(
    "daemon socket",
    () =>
      (process.platform === "win32" || fs.existsSync(pipePath)) &&
      fs.existsSync(path.join(root, "harnessd.ready.json")),
    options.timeoutMs ?? 60_000,
  );
  return {
    profileDir: root,
    pipePath,
    tokenPath,
    pid: child.pid ?? 0,
    async stop() {
      child.kill("SIGTERM");
      await Promise.race([new Promise((resolve) => child.once("exit", resolve)), sleep(5_000)]);
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    },
  };
}
