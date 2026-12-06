import crypto from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NamedPipeClient } from "@ef-harness/ipc";
import type { EfPluginConfig } from "../config.js";
import type { PluginLog } from "../log.js";

export interface DaemonProbe {
  readonly daemonVersion: string;
  readonly pid: number;
}

/** One short-lived `session.hello`. Null when nothing is listening, the token is missing or auth fails. */
export async function probeDaemon(config: EfPluginConfig, timeoutMs = 1_500): Promise<DaemonProbe | null> {
  if (!fs.existsSync(config.tokenPath)) return null;
  const client = new NamedPipeClient({
    pipePath: config.pipePath,
    tokenPath: config.tokenPath,
    clientName: "opencode-plugin-probe",
    requestTimeoutMs: timeoutMs,
    heartbeatMs: 0,
    maxRetries: 0,
  });
  try {
    await client.start();
    const hello = client.hello;
    if (!hello) return null;
    return { daemonVersion: hello.daemonVersion, pid: hello.pid ?? 0 };
  } catch {
    return null;
  } finally {
    await client.close().catch(() => undefined);
  }
}

async function parkDaemon(config: EfPluginConfig): Promise<void> {
  const client = new NamedPipeClient({
    pipePath: config.pipePath,
    tokenPath: config.tokenPath,
    clientName: "opencode-plugin-park",
    requestTimeoutMs: 5_000,
    heartbeatMs: 0,
    maxRetries: 0,
  });
  try {
    await client.start();
    await client.request("daemon.parkAndExit", {}, `park-${crypto.randomUUID()}`);
  } finally {
    await client.close().catch(() => undefined);
  }
}

function processAlive(pid: number): boolean {
  if (pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return typeof error === "object" && error !== null && "code" in error && error.code === "EPERM";
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export type LaunchOutcome = "reused" | "started" | "restarted";

/**
 * Make sure a harnessd matching this plugin is listening. Port of the desktop launcher's `ensureHarnessd`:
 * a version mismatch parks the old daemon and starts the one we ship; a missing daemon is started.
 * The daemon is started detached so closing OpenCode never stops a build.
 */
export async function ensureHarnessd(config: EfPluginConfig, log: PluginLog): Promise<{ probe: DaemonProbe; outcome: LaunchOutcome }> {
  let outcome: LaunchOutcome = "reused";
  const current = await probeDaemon(config);
  const mismatch = current !== null && config.daemonVersion !== undefined && current.daemonVersion !== config.daemonVersion;
  if (current && !mismatch) {
    log("launch.reused", { pid: current.pid, version: current.daemonVersion });
    return { probe: current, outcome };
  }
  if (!config.autoLaunch) {
    throw new Error(`harnessd is not running on ${config.pipePath} and autoLaunch is off`);
  }
  if (mismatch && current) {
    log("launch.park_stale", { pid: current.pid, running: current.daemonVersion, wanted: config.daemonVersion });
    await parkDaemon(config).catch((error: unknown) => log("launch.park_failed", { error: String(error) }));
    const deadline = Date.now() + 10_000;
    while (processAlive(current.pid) && Date.now() < deadline) await sleep(100);
    outcome = "restarted";
  } else {
    outcome = "started";
  }
  await spawnDaemon(config, log);
  const deadline = Date.now() + config.launchTimeoutMs;
  while (Date.now() < deadline) {
    const next = await probeDaemon(config);
    if (next && (config.daemonVersion === undefined || next.daemonVersion === config.daemonVersion)) {
      log("launch.ready", { outcome, pid: next.pid });
      return { probe: next, outcome };
    }
    await sleep(100);
  }
  throw new Error(`harnessd did not become ready within ${config.launchTimeoutMs} ms (see ${path.join(config.profileDir, "logs")})`);
}

async function spawnDaemon(config: EfPluginConfig, log: PluginLog): Promise<void> {
  if (!config.daemonEntry) {
    throw new Error("harnessd is not running and its entry (harnessd-main.js) was not found; set EF_HARNESS_DAEMON_ENTRY");
  }
  fs.mkdirSync(path.join(config.profileDir, "logs"), { recursive: true });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    EF_HARNESS_PROFILE: config.profileDir,
    EF_HARNESS_PIPE: config.pipePath,
    ...(config.daemonVersion ? { EF_HARNESS_DAEMON_VERSION: config.daemonVersion } : {}),
  };
  log("launch.spawn", { node: config.nodePath, entry: config.daemonEntry, platform: process.platform });
  if (process.platform === "win32") {
    await launchOutsideJob(config.nodePath, [config.daemonEntry], env);
    return;
  }
  const out = fs.openSync(path.join(config.profileDir, "logs", "harnessd.stdout.log"), "a");
  try {
    const child = spawn(config.nodePath, [config.daemonEntry], { detached: true, stdio: ["ignore", out, out], env });
    child.on("error", (error) => log("launch.spawn_error", { error: String(error) }));
    child.unref();
  } finally {
    fs.closeSync(out);
  }
}

function psQuote(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/**
 * Windows: OpenCode's sidecar can run inside a job object that kills its children on exit. `Start-Process`
 * from PowerShell breaks the daemon out of it, as the desktop launcher does.
 */
function launchOutsideJob(command: string, args: readonly string[], env: NodeJS.ProcessEnv): Promise<void> {
  const file = path.join(os.tmpdir(), `ef-harnessd-launch-${process.pid}-${crypto.randomBytes(4).toString("hex")}.ps1`);
  const lines: string[] = [];
  for (const [key, value] of Object.entries(env)) {
    if (typeof value !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    lines.push(`$env:${key} = ${psQuote(value)}`);
  }
  const argList = args.map((arg) => (/\s|"/.test(arg) ? psQuote(`"${arg.replaceAll('"', '\\"')}"`) : psQuote(arg))).join(", ");
  lines.push(`Start-Process -FilePath ${psQuote(command)}${args.length > 0 ? ` -ArgumentList ${argList}` : ""} -WindowStyle Hidden`);
  lines.push("Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue");
  fs.writeFileSync(file, `${lines.join("\r\n")}\r\n`, "utf8");
  return new Promise((resolve, reject) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout?.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString()));
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("harnessd launcher timed out after 25s"));
    }, 25_000);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(output.trim().length > 0 ? output.trim() : `harnessd launcher exited ${String(code)}`));
    });
  });
}
