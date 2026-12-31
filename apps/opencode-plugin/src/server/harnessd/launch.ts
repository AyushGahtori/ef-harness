import crypto from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { NamedPipeClient } from "@ef-harness/ipc/transport/named-pipe-client.js";
import type { EfPluginConfig } from "../config.js";
import type { PluginLog } from "../log.js";
import { ProfileMismatchError, otherServedProfile } from "./profile-check.js";
import { bootGraceMs, daemonStarting, isAlive, liveDaemonPid, readFatalSince, startAndAwaitDaemon, tryAcquireSpawnLock, waitWhileOpening } from "./spawn-guard.js";

export interface DaemonProbe {
  readonly daemonVersion: string;
  readonly pid: number;
  /** Set when the pipe answers for another profile (the daemon is not used). */
  readonly servedProfile?: string;
  /** Set while the daemon answers but is still opening its databases: its start can still fail. */
  readonly starting?: boolean;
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
    const servedProfile = otherServedProfile(hello.profile, config.profileDir);
    return { daemonVersion: hello.daemonVersion, pid: hello.pid ?? 0, ...(servedProfile !== null ? { servedProfile } : {}), ...(hello.starting === true ? { starting: true } : {}) };
  } catch {
    return null;
  } finally {
    await client.close().catch(() => undefined);
  }
}

/**
 * Errors that mean nothing holds the pipe: no such pipe (ENOENT), or a unix socket file that no process listens on
 * (ECONNREFUSED). Every other error (EBUSY when a live holder has no free instance, EPIPE, EACCES, EPERM) means taken.
 */
const FREE_PIPE_CODES: ReadonlySet<string> = new Set(["ENOENT", "ECONNREFUSED"]);

/**
 * True when the pipe is taken. Connects and leaves; sends no request. A connect that times out, or fails with an error
 * other than "nothing there", is a pipe whose holder is busy: it is never reported free.
 */
export function pipeAccepts(pipePath: string, timeoutMs = 400): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection(pipePath);
    const done = (answer: boolean): void => {
      socket.removeAllListeners();
      socket.on("error", () => undefined);
      socket.destroy();
      resolve(answer);
    };
    socket.setTimeout(timeoutMs, () => done(true));
    socket.once("connect", () => done(true));
    socket.once("error", (error: NodeJS.ErrnoException) => done(!FREE_PIPE_CODES.has(String(error.code))));
  });
}

export interface PipeHolderDeps {
  readonly probe: () => Promise<DaemonProbe | null>;
  readonly accepts: () => Promise<boolean>;
  readonly sleep: (ms: number) => Promise<void>;
  /** How long a listening pipe gets to answer a hello before its holder is called foreign. */
  readonly withinMs: number;
  /** The live pid this profile's ready file names, or null. It marks the holder as this profile's own daemon. */
  readonly ownHolderPid?: () => number | null;
  /** How long this profile's own busy daemon gets to answer. */
  readonly busyWithinMs?: number;
}

/**
 * What answers on the pipe, with one rule: a pipe that is taken but will not answer this plugin's hello is never
 * "free". A harnessd that is still starting answers within a moment. One that never does was started with another
 * profile (its session token is not the one this plugin reads), and a second daemon cannot take the pipe from it, so
 * the launch stops here with the reason instead of starting a daemon that would die with "pipe in use".
 */
export async function verifyPipeHolder(config: Pick<EfPluginConfig, "pipePath" | "profileDir" | "tokenPath">, deps: PipeHolderDeps): Promise<DaemonProbe | null> {
  const first = await deps.probe();
  if (first !== null) return first;
  if (!(await deps.accepts())) return null;
  const ownPid = deps.ownHolderPid?.() ?? null;
  const deadline = Date.now() + (ownPid === null ? deps.withinMs : (deps.busyWithinMs ?? deps.withinMs));
  while (Date.now() < deadline) {
    await deps.sleep(200);
    const next = await deps.probe();
    if (next !== null) return next;
    // The holder went away (a daemon that was parking): the pipe is free now.
    if (!(await deps.accepts())) return null;
  }
  if (ownPid !== null) {
    throw new Error(`harnessd pid ${String(ownPid)} holds ${config.pipePath} but is not answering yet; it is busy, so no second daemon was started`);
  }
  throw new Error(
    `a harnessd is already listening on ${config.pipePath} but did not accept this plugin's session token (${config.tokenPath}); it was started with a different EF_HARNESS_PROFILE than this plugin's profile ${config.profileDir}`,
  );
}

/**
 * Asks the running daemon to park and exit (graceful). harnessd refuses a mutating call with no `op_id`; this client
 * sends it in the params too (`opIdInParams`), as the plugin's main client does. A park that is accepted but leaves
 * the process running is handled by retireStaleDaemon, which terminates the confirmed pid after a bounded wait.
 */
export async function parkDaemon(config: EfPluginConfig): Promise<void> {
  const client = new NamedPipeClient({
    pipePath: config.pipePath,
    tokenPath: config.tokenPath,
    clientName: "opencode-plugin-park",
    opIdInParams: true,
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

/** The pid and version a daemon wrote to its ready file. */
export interface ReadyIdentity {
  readonly pid: number;
  readonly daemonVersion: string;
}

/** harnessd.ready.json in the profile, or null when it is missing or unreadable. */
export function readReadyIdentity(profileDir: string): ReadyIdentity | null {
  try {
    const body = JSON.parse(fs.readFileSync(path.join(profileDir, "harnessd.ready.json"), "utf8")) as Partial<ReadyIdentity>;
    return typeof body.pid === "number" && typeof body.daemonVersion === "string" ? { pid: body.pid, daemonVersion: body.daemonVersion } : null;
  } catch {
    return null;
  }
}

/**
 * Whether a ready file says a daemon is there or on its way. One left by a daemon that was killed names a dead process and
 * counts as absent: waiting on it would refuse to start the only thing that can replace it.
 */
export function readyFilePresent(profileDir: string, alive: (pid: number) => boolean = (pid) => isAlive(pid)): boolean {
  if (!fs.existsSync(path.join(profileDir, "harnessd.ready.json"))) return false;
  const ready = readReadyIdentity(profileDir);
  // An unreadable file may be one that is being written now.
  return ready === null || alive(ready.pid);
}

export interface RetireDeps {
  readonly park: () => Promise<void>;
  readonly alive: (pid: number) => boolean;
  readonly terminate: (pid: number) => void;
  readonly readReady: () => ReadyIdentity | null;
  readonly sleep: (ms: number) => Promise<void>;
  readonly log: PluginLog;
  /** How long a graceful park gets to exit before the pid is terminated. */
  readonly gracefulMs: number;
  /** How long a terminated pid gets to disappear before the launch gives up. */
  readonly terminateMs: number;
}

async function waitForExit(pid: number, ms: number, deps: RetireDeps): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (deps.alive(pid)) {
    if (Date.now() >= deadline) return false;
    await deps.sleep(100);
  }
  return true;
}

/**
 * Retires a daemon whose version does not match this plugin: park it (graceful), wait a bounded time, then terminate
 * that pid only, and only when the ready file names the same pid and version the probe saw. It throws when the pid
 * still runs, so the caller never starts a replacement that would find the pipe and the daemon lock taken.
 */
export async function retireStaleDaemon(stale: DaemonProbe, deps: RetireDeps): Promise<void> {
  await deps.park().catch((error: unknown) => deps.log("launch.park_failed", { pid: stale.pid, error: String(error) }));
  if (await waitForExit(stale.pid, deps.gracefulMs, deps)) return;
  deps.log("launch.park_timeout", { pid: stale.pid, version: stale.daemonVersion });
  const ready = deps.readReady();
  if (!ready || ready.pid !== stale.pid || ready.daemonVersion !== stale.daemonVersion) {
    throw new Error(
      `harnessd pid ${stale.pid} (version ${stale.daemonVersion}) did not exit after park, and its ready file does not confirm that pid and version, so it was left running. Stop that process, then start EF again.`,
    );
  }
  deps.log("launch.terminate", { pid: stale.pid, version: stale.daemonVersion });
  deps.terminate(stale.pid);
  if (await waitForExit(stale.pid, deps.terminateMs, deps)) return;
  throw new Error(
    `harnessd pid ${stale.pid} (version ${stale.daemonVersion}) is still running after park and terminate, so no replacement was started (it would find the pipe taken). Stop that process, then start EF again.`,
  );
}

const processAlive = (pid: number): boolean => isAlive(pid);

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export type LaunchOutcome = "reused" | "started" | "restarted";

/** How long the plugin waits for a daemon someone else is starting before it starts its own. */
export const PEER_READY_WAIT_MS = 20_000;
/** How long a ready file gets to have a pipe behind it when nobody is starting a daemon (one may be parking). */
export const STALE_READY_WAIT_MS = 3_000;

export interface PeerWaitDeps {
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  /** True when this profile has a ready file that may name a daemon (see readyFilePresent). */
  readonly readyFile: () => boolean;
  /** True when a launcher or a daemon holds one of this profile's locks (see daemonStarting). */
  readonly starting: () => boolean;
  readonly pipeOpen: () => Promise<boolean>;
  readonly probe: () => Promise<DaemonProbe | null>;
  /** True while a live daemon's start record is still being rewritten (see bootProgressing). */
  readonly progressing?: () => boolean;
  /** The longest wait for a daemon that keeps reporting; config.bootTimeoutMs. */
  readonly boundMs?: number;
}

/** True when harnessd-boot.json names a live process that wrote it within BOOT_SILENCE_MS: a start that is moving. */
export function bootProgressing(profileDir: string, now: number = Date.now(), alive: (pid: number) => boolean = processAlive): boolean {
  try {
    const boot = JSON.parse(fs.readFileSync(path.join(profileDir, "harnessd-boot.json"), "utf8")) as { pid?: unknown; at?: unknown };
    return typeof boot.pid === "number" && typeof boot.at === "number" && now - boot.at < BOOT_SILENCE_MS && alive(boot.pid);
  } catch {
    return false;
  }
}

/**
 * The daemon someone else is starting, or null when the caller should start one. With nobody starting one there is nothing
 * to wait for. A pipe that is taken but never answers this profile ends in an error: a second daemon could not take it.
 * A daemon that keeps reporting its start is waited for past PEER_READY_WAIT_MS, up to `boundMs`.
 */
export async function waitForPeerDaemon(deps: PeerWaitDeps): Promise<DaemonProbe | null> {
  const began = deps.now();
  const patience = began + PEER_READY_WAIT_MS;
  const bound = began + Math.max(PEER_READY_WAIT_MS, deps.boundMs ?? PEER_READY_WAIT_MS);
  const moving = (): boolean => deps.progressing?.() === true;
  let held = false;
  while (deps.now() < patience || (deps.now() < bound && moving())) {
    const ready = deps.readyFile();
    if (ready && (await deps.pipeOpen())) {
      held = true;
      const answer = await deps.probe();
      if (answer?.servedProfile !== undefined) throw new ProfileMismatchError(answer.servedProfile);
      if (answer) return answer;
    } else {
      held = false;
      if (!deps.starting() && (!ready || deps.now() - began >= STALE_READY_WAIT_MS)) return null;
    }
    const remaining = bound - deps.now();
    if (remaining <= 0) break;
    await deps.sleep(Math.min(200, remaining));
  }
  const waited = String(Math.round((deps.now() - began) / 1000));
  if (held) throw new Error(`harnessd holds its pipe but did not answer within ${waited}s; no second daemon was started`);
  if (moving()) throw new Error(`harnessd was still starting after ${waited}s; no second daemon was started`);
  return null;
}

/**
 * Make sure a harnessd matching this plugin is listening. Port of the desktop launcher's `ensureHarnessd`:
 * a version mismatch parks the old daemon and starts the one we ship; a missing daemon is started.
 * The daemon is started detached so closing OpenCode never stops a build.
 */
export async function ensureHarnessd(config: EfPluginConfig, log: PluginLog): Promise<{ probe: DaemonProbe; outcome: LaunchOutcome }> {
  // A pipe that answers for another profile is refused before anything is spawned: a second daemon could not take the lock anyway.
  const answered = await probeDaemon(config).catch(() => null);
  if (answered?.servedProfile !== undefined) throw new ProfileMismatchError(answered.servedProfile);
  let outcome: LaunchOutcome = "reused";
  const opened = (probe: DaemonProbe): Promise<DaemonProbe> =>
    waitWhileOpening(probe, {
      probe: () => probeDaemon(config).catch(() => null),
      readFatal: (since) => readFatalSince(config.profileDir, since),
      alive: processAlive,
      sleep,
      now: () => Date.now(),
    });
  const current = await verifyPipeHolder(config, {
    probe: () => probeDaemon(config),
    accepts: () => pipeAccepts(config.pipePath),
    sleep,
    withinMs: 4_000,
    ownHolderPid: () => {
      const ready = readReadyIdentity(config.profileDir);
      return ready !== null && processAlive(ready.pid) ? ready.pid : null;
    },
    busyWithinMs: config.launchTimeoutMs,
  });
  const mismatch = current !== null && config.daemonVersion !== undefined && current.daemonVersion !== config.daemonVersion;
  if (current && !mismatch) {
    log("launch.reused", { pid: current.pid, version: current.daemonVersion });
    return { probe: await opened(current), outcome };
  }
  if (!config.autoLaunch) {
    throw new Error(`harnessd is not running on ${config.pipePath} and autoLaunch is off`);
  }
  if (mismatch && current) {
    log("launch.park_stale", { pid: current.pid, running: current.daemonVersion, wanted: config.daemonVersion });
    await retireStaleDaemon(current, {
      park: () => parkDaemon(config),
      alive: processAlive,
      terminate: (pid) => {
        process.kill(pid);
      },
      readReady: () => readReadyIdentity(config.profileDir),
      sleep,
      log,
      gracefulMs: 10_000,
      terminateMs: 5_000,
    });
    outcome = "restarted";
  } else {
    outcome = "started";
    // ef may already be starting this profile. Wait for that daemon instead of spawning a second one.
    const peer = await waitForPeerDaemon({
      now: () => Date.now(),
      sleep,
      readyFile: () => readyFilePresent(config.profileDir),
      starting: () => daemonStarting(config.profileDir, { maxAgeMs: bootGraceMs(config.bootTimeoutMs) }),
      pipeOpen: () => pipeAccepts(config.pipePath),
      probe: () => probeDaemon(config),
      progressing: () => bootProgressing(config.profileDir),
      boundMs: config.bootTimeoutMs,
    });
    if (peer) {
      log("launch.reused", { pid: peer.pid, version: peer.daemonVersion, waited: true });
      return { probe: await opened(peer), outcome: "reused" };
    }
  }
  const next = await startAndAwaitDaemon({
    spawn: () => spawnDaemon(config, log),
    probe: () => probeDaemon(config),
    readFatal: (since) => readFatalSince(config.profileDir, since),
    sleep,
    now: () => Date.now(),
    acquire: () => tryAcquireSpawnLock(config.profileDir, Date.now(), isAlive, bootGraceMs(config.bootTimeoutMs)),
    isWanted: (version) => config.daemonVersion === undefined || version === config.daemonVersion,
    launchTimeoutMs: config.launchTimeoutMs,
    bootTimeoutMs: config.bootTimeoutMs,
    livePid: (maxAgeMs) => liveDaemonPid(config.profileDir, { maxAgeMs }),
    pipeFree: async () => !(await pipeAccepts(config.pipePath)),
    stuckBoot: (spawnedAt) => stuckBoot(config.profileDir, spawnedAt, Date.now(), isAlive),
    kill: (pid) => {
      try {
        process.kill(pid);
      } catch {
        // It ended by itself.
      }
    },
    log: (event, fields) => log(event, fields),
    logsDir: path.join(config.profileDir, "logs"),
  });
  log("launch.ready", { outcome, pid: next.pid });
  return { probe: next, outcome };
}

/**
 * NODE_COMPILE_CACHE for the daemon: a V8 cache folder under the profile, so a later cold import reads compiled code
 * instead of parsing ~200 files. Created lazily; a failure to create it never blocks a launch. A value the user set is kept.
 */
export function daemonCompileCacheEnv(profileDir: string, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (typeof env.NODE_COMPILE_CACHE === "string" && env.NODE_COMPILE_CACHE.length > 0) return {};
  const dir = path.join(profileDir, "cache", "v8");
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    // Node runs without a cache folder it cannot create; the launch goes on.
  }
  return { NODE_COMPILE_CACHE: dir };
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
    ...daemonCompileCacheEnv(config.profileDir, process.env),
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

/** A PowerShell single-quoted string. PowerShell also reads the curly quotes as a quote, so each one is doubled too. */
function psQuote(value: string): string {
  return `'${value.replace(/['\u2018\u2019\u201a\u201b]/g, "$&$&")}'`;
}

/** The one-time script that starts `command` outside this process's job. */
export function outsideJobScript(command: string, args: readonly string[], env: NodeJS.ProcessEnv): string {
  const lines: string[] = [];
  for (const [key, value] of Object.entries(env)) {
    if (typeof value !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    lines.push(`$env:${key} = ${psQuote(value)}`);
  }
  const argList = args.map((arg) => (/\s|"/.test(arg) ? psQuote(`"${arg.replaceAll('"', '\\"')}"`) : psQuote(arg))).join(", ");
  lines.push(`Start-Process -FilePath ${psQuote(command)}${args.length > 0 ? ` -ArgumentList ${argList}` : ""} -WindowStyle Hidden`);
  lines.push("Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue");
  // The byte order mark is needed: Windows PowerShell reads a script without one in the old Windows code page, which
  // garbles every path under a user name with non-English letters.
  return `\ufeff${lines.join("\r\n")}\r\n`;
}

/** A start with no progress for this long is stuck (S2). The daemon reports every 5 s. */
export const BOOT_SILENCE_MS = 20_000;

/** The daemon that began after `spawnedAt`, is still alive and has been silent too long before listening, or null. */
export function stuckBoot(
  profileDir: string,
  spawnedAt: number,
  now: number,
  alive: (pid: number) => boolean,
): { readonly pid: number; readonly phase: string } | null {
  try {
    const boot = JSON.parse(fs.readFileSync(path.join(profileDir, "harnessd-boot.json"), "utf8")) as { pid?: unknown; phase?: unknown; at?: unknown };
    if (typeof boot.pid !== "number" || typeof boot.at !== "number" || typeof boot.phase !== "string") return null;
    if (boot.phase === "listening" || boot.at < spawnedAt - 1_000 || now - boot.at < BOOT_SILENCE_MS || !alive(boot.pid)) return null;
    return { pid: boot.pid, phase: boot.phase };
  } catch {
    return null;
  }
}

/**
 * Windows: OpenCode's sidecar can run inside a job object that kills its children on exit. `Start-Process`
 * from PowerShell breaks the daemon out of it, as the desktop launcher does.
 */
function launchOutsideJob(command: string, args: readonly string[], env: NodeJS.ProcessEnv): Promise<void> {
  const file = path.join(os.tmpdir(), `ef-harnessd-launch-${process.pid}-${crypto.randomBytes(4).toString("hex")}.ps1`);
  fs.writeFileSync(file, outsideJobScript(command, args, env), "utf8");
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
