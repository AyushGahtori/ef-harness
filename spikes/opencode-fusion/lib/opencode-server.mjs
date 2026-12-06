// Starts a REAL stock OpenCode v2.4.5 server (`opencode serve`) in a fully isolated sandbox:
//   - every XDG_* directory and OPENCODE_TEST_HOME point into a throwaway folder, so nothing under the
//     user's ~/.config/opencode, ~/.local/share/opencode or %LOCALAPPDATA%\EFHarness is read or written;
//   - the server binds 127.0.0.1 on a free port with a random password;
//   - the project directory is a fresh temp folder carrying only the spike plugin.
// Nothing here is simulated: the spikes talk to the actual server binary over its actual HTTP API.
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const here = path.dirname(fileURLToPath(import.meta.url));
export const spikeRoot = path.resolve(here, "..");

/** Where the pinned stock binary lives. See REPORT.md ("How to reproduce") for how it is obtained. */
export function opencodeExe() {
  const exe = process.env.OPENCODE_V245_EXE;
  if (!exe || !fs.existsSync(exe)) {
    throw new Error(
      "Set OPENCODE_V245_EXE to the extracted stock opencode.exe from the v2.4.5 release (see spikes/opencode-fusion/REPORT.md).",
    );
  }
  return exe;
}

export function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
    server.on("error", reject);
  });
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function until(label, fn, { timeoutMs = 30_000, everyMs = 200 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    await sleep(everyMs);
  }
  throw new Error(`timed out waiting for ${label}`);
}

export function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

/**
 * @param {{ pluginMode?: "language"|"http", extraEnv?: Record<string,string>, keepDir?: boolean }} options
 */
export async function startOpenCode(options = {}) {
  const exe = opencodeExe();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-spike-oc-"));
  const dirs = Object.fromEntries(
    ["data", "cache", "config", "state", "home", "project"].map((name) => {
      const dir = path.join(root, name);
      fs.mkdirSync(dir, { recursive: true });
      return [name, dir];
    }),
  );
  const pluginDir = path.join(dirs.project, ".opencode", "plugins");
  fs.mkdirSync(pluginDir, { recursive: true });
  fs.copyFileSync(
    path.join(spikeRoot, "probe-plugin", "ef-spike-plugin.js"),
    path.join(pluginDir, "ef-spike-plugin.js"),
  );
  for (const [relative, content] of Object.entries(options.projectFiles ?? {})) {
    const target = path.join(dirs.project, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  // The sandboxed GLOBAL config dir (XDG_CONFIG_HOME/opencode): never the user's real one.
  for (const [relative, content] of Object.entries(options.globalFiles ?? {})) {
    const target = path.join(dirs.config, "opencode", relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  const spikeLog = path.join(root, "spike.jsonl");
  const serverOut = path.join(root, "server.out");
  const password = crypto.randomBytes(18).toString("base64url");
  const port = await freePort();
  const env = {
    ...process.env,
    XDG_DATA_HOME: dirs.data,
    XDG_CACHE_HOME: dirs.cache,
    XDG_CONFIG_HOME: dirs.config,
    XDG_STATE_HOME: dirs.state,
    OPENCODE_TEST_HOME: dirs.home,
    OPENCODE_SERVER_PASSWORD: password,
    EF_SPIKE_LOG: spikeLog,
    EF_SPIKE_MODE: options.pluginMode ?? "language",
    ...(options.extraEnv ?? {}),
  };
  const out = fs.openSync(serverOut, "w");
  const child = spawn(
    exe,
    [
      "serve",
      "--hostname",
      "127.0.0.1",
      "--port",
      String(port),
      "--print-logs",
      "--log-level",
      "info",
    ],
    {
      cwd: dirs.project,
      env,
      stdio: ["ignore", out, out],
      windowsHide: true,
    },
  );
  let exited = false;
  child.on("exit", () => {
    exited = true;
  });
  const base = `http://127.0.0.1:${port}`;
  const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;

  async function api(method, route, body, { query } = {}) {
    const url = new URL(route, base);
    for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, value);
    const response = await fetch(url, {
      method,
      headers: {
        authorization,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let json;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    return { status: response.status, json, text };
  }

  await until(
    "opencode server to listen",
    () => /server listening/.test(fs.readFileSync(serverOut, "utf8")),
    {
      timeoutMs: 30_000,
    },
  );

  return {
    base,
    api,
    dirs,
    root,
    spikeLog,
    serverOut,
    child,
    password,
    log: () => readJsonl(spikeLog),
    serverLog: () => fs.readFileSync(serverOut, "utf8"),
    isRunning: () => !exited,
    async stop() {
      if (!exited) {
        child.kill();
        await Promise.race([new Promise((resolve) => child.once("exit", resolve)), sleep(5000)]);
      }
      fs.closeSync(out);
      if (!options.keepDir) {
        try {
          fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
        } catch {
          // a still-open sqlite handle on Windows is not worth failing a spike over
        }
      }
    },
  };
}

/** Result bookkeeping shared by every spike driver: assertions are recorded, never swallowed. */
export function makeRecorder(spike) {
  const checks = [];
  return {
    check(name, ok, detail) {
      checks.push({ name, ok: Boolean(ok), detail });
      console.log(
        `${ok ? "PASS" : "FAIL"} ${spike}: ${name}${detail === undefined ? "" : ` -> ${JSON.stringify(detail)}`}`,
      );
      return Boolean(ok);
    },
    note(name, detail) {
      checks.push({ name, ok: null, detail });
      console.log(`NOTE ${spike}: ${name} -> ${JSON.stringify(detail)}`);
    },
    finish(extra = {}) {
      const failed = checks.filter((check) => check.ok === false);
      const result = {
        spike,
        verdict: failed.length === 0 ? "pass" : "fail",
        at: new Date().toISOString(),
        checks,
        ...extra,
      };
      const outDir = path.join(spikeRoot, "results");
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(path.join(outDir, `${spike}.json`), `${JSON.stringify(result, null, 2)}\n`);
      return result;
    },
  };
}
