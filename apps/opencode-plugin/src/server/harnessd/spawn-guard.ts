import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/**
 * One spawner at a time for a profile. The plugin and `ef` both start harnessd; two replacements started together
 * race for the pipe and the loser dies with "named pipe is already in use". The holder of this lock file starts the
 * daemon and waits for it; anyone else waits for the daemon to appear and does not spawn. scripts/bin/ef.mjs uses the
 * same file name and format (keep them in step).
 *
 * The lock body is `{ pid, ts }`. While the spawner waits, pid is its own. When the boot is still running at the end of
 * the wait, the lock is handed to the daemon pid with the spawn time as ts (`handTo`), so other launchers keep joining
 * instead of spawning a second daemon.
 */
export const SPAWN_LOCK_FILE = "harnessd-spawn.lock";
/** The boot budget when the config does not set one (EF_PLUGIN_BOOT_TIMEOUT_MS). */
export const DEFAULT_BOOT_TIMEOUT_MS = 90_000;
/** Extra time past the boot deadline that a live daemon keeps the lock for. */
export const BOOT_GRACE_EXTRA_MS = 30_000;
/**
 * How long after its spawn a live daemon still counts as booting: the boot budget plus BOOT_GRACE_EXTRA_MS. A lock handed
 * to that daemon stays held for this window, so another launcher joins it instead of spawning a second daemon.
 */
export function bootGraceMs(bootTimeoutMs: number): number {
  return bootTimeoutMs + BOOT_GRACE_EXTRA_MS;
}
/** The grace at the default boot budget (120 s). */
export const BOOT_GRACE_MS = bootGraceMs(DEFAULT_BOOT_TIMEOUT_MS);
/**
 * A lock older than this is stale (its owner crashed), whatever the pid says. It matches the default boot grace: a lock
 * handed to a booting daemon must outlive the boot, or another launcher takes it and spawns a second daemon.
 */
export const SPAWN_LOCK_STALE_MS = BOOT_GRACE_MS;
/** Waits between join polls once a live owner holds the pipe (0.5 s, 1 s, then 2 s). */
export const JOIN_BACKOFF_MS: readonly number[] = [500, 1_000, 2_000];
/** The profile file harnessd writes with its last fatal start reason. */
export const LAST_FATAL_FILE = "harnessd-last-fatal.json";
const DAEMON_LOCK_FILE = "daemon.lock";
const READY_FILE = "harnessd.ready.json";

/**
 * True when a process with this pid exists. `kill(pid, 0)` sends no signal. ESRCH means no such process; EPERM means
 * the process exists but this user cannot signal it, which is still alive (Windows reports a live process this way).
 */
export function isAlive(pid: number, kill: (pid: number, signal: 0) => unknown = (target, signal) => process.kill(target, signal)): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    kill(pid, 0);
    return true;
  } catch (error) {
    return typeof error === "object" && error !== null && "code" in error && error.code === "EPERM";
  }
}

export interface SpawnLock {
  readonly release: () => void;
  /** Gives the lock to a daemon pid (same `{ pid, ts }` shape as ef.mjs). A later release() then leaves the file alone. */
  readonly handTo?: (pid: number, ts: number) => void;
}

/** Takes the spawn lock, or returns null when a live, recent owner holds it. A stale or dead owner's lock is replaced. */
export function tryAcquireSpawnLock(
  profileDir: string,
  now: number = Date.now(),
  alive: (pid: number) => boolean = isAlive,
  staleMs: number = SPAWN_LOCK_STALE_MS,
): SpawnLock | null {
  const file = path.join(profileDir, SPAWN_LOCK_FILE);
  const body = JSON.stringify({ pid: process.pid, ts: now });
  fs.mkdirSync(profileDir, { recursive: true });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      fs.writeFileSync(file, body, { flag: "wx" });
      return {
        release: () => releaseIfOwned(file),
        handTo: (pid, ts) => {
          if (!Number.isInteger(pid) || pid <= 0) return;
          try {
            fs.writeFileSync(file, JSON.stringify({ pid, ts }));
          } catch {
            // The lock is only a courtesy to other launchers.
          }
        },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") return null;
      let owner: { pid?: unknown; ts?: unknown } = {};
      try {
        owner = JSON.parse(fs.readFileSync(file, "utf8")) as typeof owner;
      } catch {
        // Unreadable: treat as stale below once it is old enough.
      }
      const fresh = typeof owner.ts === "number" && now - owner.ts < staleMs;
      if (fresh && typeof owner.pid === "number" && alive(owner.pid)) return null;
      try {
        fs.rmSync(file, { force: true });
      } catch {
        return null;
      }
    }
  }
  return null;
}

function releaseIfOwned(file: string): void {
  try {
    const owner = JSON.parse(fs.readFileSync(file, "utf8")) as { pid?: unknown };
    if (owner.pid === process.pid) fs.rmSync(file, { force: true });
  } catch {
    // Already gone.
  }
}

/**
 * The pid of a live daemon in this profile, read from daemon.lock or harnessd.ready.json (in that order), or null.
 * With `maxAgeMs`, a file older than that does not count: its pid may since have been reused by another process.
 */
export function liveDaemonPid(
  profileDir: string,
  options: { readonly now?: number | undefined; readonly maxAgeMs?: number | undefined; readonly alive?: ((pid: number) => boolean) | undefined } = {},
): number | null {
  const alive = options.alive ?? ((pid: number) => isAlive(pid));
  const now = options.now ?? Date.now();
  for (const name of [DAEMON_LOCK_FILE, READY_FILE]) {
    const file = path.join(profileDir, name);
    let pid: unknown;
    let mtimeMs: number;
    try {
      mtimeMs = fs.statSync(file).mtimeMs;
      pid = (JSON.parse(fs.readFileSync(file, "utf8")) as { pid?: unknown }).pid;
    } catch {
      continue;
    }
    if (typeof pid !== "number" || !alive(pid)) continue;
    if (options.maxAgeMs !== undefined && now - mtimeMs >= options.maxAgeMs) continue;
    return pid;
  }
  return null;
}

/**
 * True when there is proof a daemon of this profile is on its way: a launcher holds the spawn lock (`ef` takes it before
 * the window opens), or a daemon has taken its own lock. A ready file is no proof: a crash leaves one behind.
 */
export function daemonStarting(
  profileDir: string,
  options: { readonly now?: number | undefined; readonly maxAgeMs: number; readonly alive?: ((pid: number) => boolean) | undefined },
): boolean {
  const alive = options.alive ?? ((pid: number) => isAlive(pid));
  const now = options.now ?? Date.now();
  return [SPAWN_LOCK_FILE, DAEMON_LOCK_FILE].some((name) => {
    const file = path.join(profileDir, name);
    try {
      const body = JSON.parse(fs.readFileSync(file, "utf8")) as { pid?: unknown; ts?: unknown };
      const since = typeof body.ts === "number" ? body.ts : fs.statSync(file).mtimeMs;
      return typeof body.pid === "number" && now - since < options.maxAgeMs && alive(body.pid);
    } catch {
      return false;
    }
  });
}

/** The pids the profile's own files name (daemon.lock, harnessd.ready.json), whether or not they are alive. */
export function profileDaemonPids(profileDir: string): number[] {
  const pids: number[] = [];
  for (const name of [DAEMON_LOCK_FILE, READY_FILE]) {
    try {
      const pid = (JSON.parse(fs.readFileSync(path.join(profileDir, name), "utf8")) as { pid?: unknown }).pid;
      if (typeof pid === "number" && Number.isInteger(pid) && pid > 0 && !pids.includes(pid)) pids.push(pid);
    } catch {
      // missing or unreadable: no pid from this file
    }
  }
  return pids;
}

/** The command line of a process, or null when it cannot be read. Bounded to 5 s; never throws. */
export function readCommandLine(pid: number): Promise<string | null> {
  return new Promise((resolve) => {
    const [file, args] =
      process.platform === "win32"
        ? ["powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `(Get-CimInstance Win32_Process -Filter "ProcessId=${String(pid)}").CommandLine`]]
        : ["ps", ["-o", "command=", "-p", String(pid)]];
    execFile(file, args, { timeout: 5_000, windowsHide: true }, (error, stdout) => {
      if (error) resolve(null);
      else {
        const text = String(stdout).trim();
        resolve(text === "" ? null : text);
      }
    });
  });
}

export interface HungDaemonDeps {
  readonly alive?: (pid: number) => boolean;
  readonly commandLine?: (pid: number) => Promise<string | null>;
  readonly kill?: (pid: number) => void;
  readonly log?: (event: string, fields: Record<string, unknown>) => void;
}

/**
 * True when a command line runs node on harnessd-main.js: the executable is node, and a later argument is that script.
 * A shell whose command text merely mentions the script (for example `powershell -c "... harnessd-main ..."`) does not match.
 */
export function isHarnessdCommandLine(commandLine: string): boolean {
  const tokens: string[] = [];
  const token = /"([^"]*)"|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = token.exec(commandLine)) !== null) tokens.push(match[1] ?? match[2] ?? "");
  const base = (value: string): string => (value.split(/[\\/]/).pop() ?? "").toLowerCase();
  const exe = tokens[0];
  if (exe === undefined || !/^node(\.exe)?$/.test(base(exe))) return false;
  return tokens.slice(1).some((value) => base(value) === "harnessd-main.js");
}

/**
 * Terminates the profile's hung harnessd. Only a pid that is alive AND whose command line runs harnessd-main.js under node is
 * killed: a pid reused by another program, a shell that only mentions the script, or one whose command line cannot be read,
 * is left alone. This process is never a candidate. Returns the pids killed.
 */
export async function terminateHungDaemon(profileDir: string, deps: HungDaemonDeps = {}): Promise<number[]> {
  const alive = deps.alive ?? ((pid: number) => isAlive(pid));
  const commandLine = deps.commandLine ?? readCommandLine;
  const kill = deps.kill ?? ((pid: number) => process.kill(pid));
  const killed: number[] = [];
  for (const pid of profileDaemonPids(profileDir)) {
    if (pid === process.pid || !alive(pid)) continue;
    const text = await commandLine(pid);
    if (text === null || !isHarnessdCommandLine(text)) {
      deps.log?.("supervisor.hung_skip", { pid, reason: text === null ? "no command line" : "not a harnessd" });
      continue;
    }
    kill(pid);
    killed.push(pid);
  }
  return killed;
}

export interface FatalStart {
  readonly ts: number;
  readonly message: string;
}

/** The last fatal start reason harnessd recorded, when it is newer than `sinceMs`. */
export function readFatalSince(profileDir: string, sinceMs: number): FatalStart | null {
  try {
    const body = JSON.parse(fs.readFileSync(path.join(profileDir, LAST_FATAL_FILE), "utf8")) as { ts?: unknown; message?: unknown };
    if (typeof body.ts === "number" && typeof body.message === "string" && body.ts >= sinceMs) return { ts: body.ts, message: body.message };
  } catch {
    // None recorded.
  }
  return null;
}

export const isPipeInUse = (message: string): boolean => /named pipe is already in use|EADDRINUSE|pipe.*busy/i.test(message);

export interface StartDeps {
  readonly spawn: () => Promise<void>;
  readonly probe: () => Promise<{ readonly pid: number; readonly daemonVersion: string; readonly starting?: boolean } | null>;
  readonly readFatal: (sinceMs: number) => FatalStart | null;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => number;
  readonly acquire: () => SpawnLock | null;
  readonly isWanted: (version: string) => boolean;
  /** The connect budget. Kept for callers; the boot wait is bootTimeoutMs. */
  readonly launchTimeoutMs: number;
  /** The boot budget: from the spawn to a ready daemon. Defaults to launchTimeoutMs. The lock grace is this plus 30 s. */
  readonly bootTimeoutMs?: number;
  /**
   * The pid of a live daemon in this profile, or null. Called before any spawn (with the grace as maxAgeMs, so an old
   * lock file cannot block a spawn) and once more at the end of the wait (without a bound, to hand the lock over).
   */
  readonly livePid: (maxAgeMs?: number) => number | null;
  /**
   * True when nothing holds the pipe (ENOENT or ECONNREFUSED). Used once, in join mode after a PipeInUse fatal, to allow a
   * single respawn when the old owner is gone. Absent: join mode never respawns.
   */
  readonly pipeFree?: () => Promise<boolean>;
  readonly pollMs?: number;
  /**
   * The daemon of this start when it has stopped reporting progress (S2): its pid and where it stopped. Absent: a start is
   * only ever waited out.
   */
  readonly stuckBoot?: (spawnedAtMs: number) => { readonly pid: number; readonly phase: string } | null;
  readonly kill?: (pid: number) => void;
  readonly log: (event: string, fields?: Record<string, unknown>) => void;
  readonly logsDir: string;
}

/** The longest a daemon may take to open and migrate its databases (its own limit for that work). */
export const OPENING_LIMIT_MS = 600_000;

export interface OpeningDeps<T> {
  readonly probe: () => Promise<T | null>;
  readonly readFatal: (sinceMs: number) => FatalStart | null;
  readonly alive: (pid: number) => boolean;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => number;
}

/**
 * Waits for a daemon that answers but is still opening its databases, so a start that fails there gives its reason. A
 * daemon that is ready already returns at once.
 */
export async function waitWhileOpening<T extends { readonly pid: number; readonly starting?: boolean }>(first: T, deps: OpeningDeps<T>): Promise<T> {
  if (first.starting !== true) return first;
  let current = first;
  const began = deps.now();
  while (current.starting === true && deps.now() - began < OPENING_LIMIT_MS) {
    await deps.sleep(250);
    const next = await deps.probe();
    if (next !== null) {
      current = next;
      continue;
    }
    if (current.pid > 0 && deps.alive(current.pid)) continue;
    const fatal = deps.readFatal(began - 2_000);
    throw new Error(fatal === null ? "harnessd stopped while it was opening its data" : `harnessd failed to start: ${fatal.message}`);
  }
  return current;
}

/** How long the pipe must read free, on two probes this far apart, before join mode respawns once. */
const FREE_PROBE_GAP_MS = 1_000;

/**
 * Starts the daemon once (single-flight across processes) and waits for it. The boot wait runs from the spawn to
 * `bootTimeoutMs`. A daemon that dies at once because the pipe is still held switches the launch to join mode: it polls
 * with backoff until the boot deadline. Join mode respawns at most once, and only when no daemon pid is live and the pipe
 * reads free on two probes a second apart. Any other fatal start reason fails the launch at once.
 * When the deadline passes while the spawned daemon is alive and younger than the grace, the lock goes to that pid.
 */
export async function startAndAwaitDaemon(deps: StartDeps): Promise<{ pid: number; daemonVersion: string }> {
  const poll = deps.pollMs ?? 100;
  const bootTimeoutMs = deps.bootTimeoutMs ?? deps.launchTimeoutMs;
  const graceMs = bootGraceMs(bootTimeoutMs);
  /** When the daemon last said it is still opening its databases. A long migration may pass the boot limit. */
  let openingAt = Number.NEGATIVE_INFINITY;
  const ready = async (): Promise<{ pid: number; daemonVersion: string } | null> => {
    const next = await deps.probe();
    if (next?.starting === true) openingAt = deps.now();
    // One that is still opening its databases can still die with a reason worth showing, so it is not ready yet.
    return next !== null && next.starting !== true && deps.isWanted(next.daemonVersion) ? next : null;
  };
  const lock = deps.acquire();
  if (lock === null) {
    // Another spawner owns the start: wait for its daemon, never start a second one.
    deps.log("launch.join_spawner");
    const deadline = deps.now() + bootTimeoutMs;
    while (deps.now() < deadline) {
      const next = await ready();
      if (next) return next;
      await deps.sleep(poll);
    }
    throw new Error(`harnessd did not become ready within ${bootTimeoutMs} ms (another launcher was starting it; see ${deps.logsDir})`);
  }
  const spawnedAt = deps.now();
  const deadline = spawnedAt + bootTimeoutMs;
  let succeeded = false;
  let joining = false;
  let pipeInUse = false;
  let freeRespawnUsed = false;
  let stuckRespawnUsed = false;
  let fatalSince = spawnedAt - 2_000;
  let joinStep = 0;
  /** True when the pipe reads free twice, a second apart, with no live daemon pid in between. */
  const pipeFreeTwice = async (): Promise<boolean> => {
    if (deps.pipeFree === undefined || deps.livePid(graceMs) !== null) return false;
    if (!(await deps.pipeFree())) return false;
    await deps.sleep(FREE_PROBE_GAP_MS);
    return deps.livePid(graceMs) === null && (await deps.pipeFree());
  };
  try {
    const existing = deps.livePid(graceMs);
    if (existing !== null) {
      joining = true;
      deps.log("launch.join_live_daemon", { pid: existing });
    } else {
      await deps.spawn();
    }
    while (deps.now() < deadline || (deps.now() - openingAt < 15_000 && deps.now() - spawnedAt < OPENING_LIMIT_MS)) {
      const next = await ready();
      if (next) {
        succeeded = true;
        return next;
      }
      const fatal = deps.readFatal(fatalSince);
      if (fatal !== null && !isPipeInUse(fatal.message)) throw new Error(`harnessd failed to start: ${fatal.message}`);
      if (fatal !== null) {
        pipeInUse = true;
        if (!joining) {
          // The pipe is held by a live owner. A second spawn would die with the same error, so this launch waits.
          joining = true;
          deps.log("launch.pipe_in_use_join");
        }
      }
      if (pipeInUse && !freeRespawnUsed && (await pipeFreeTwice())) {
        // The old owner is gone and nothing else started a daemon: one respawn, then join again.
        freeRespawnUsed = true;
        fatalSince = deps.now();
        deps.log("launch.respawn_after_free");
        await deps.spawn();
        continue;
      }
      const stuck = !joining && !stuckRespawnUsed ? (deps.stuckBoot?.(spawnedAt) ?? null) : null;
      if (stuck !== null && deps.kill) {
        // Only a start this launch made, and only once: that one process is stopped and started again.
        stuckRespawnUsed = true;
        deps.log("launch.boot_stuck", { pid: stuck.pid, phase: stuck.phase });
        deps.kill(stuck.pid);
        fatalSince = deps.now();
        await deps.spawn();
        continue;
      }
      if (joining) {
        const delay = JOIN_BACKOFF_MS[Math.min(joinStep, JOIN_BACKOFF_MS.length - 1)] ?? 2_000;
        joinStep += 1;
        await deps.sleep(deps.now() < deadline ? Math.min(delay, deadline - deps.now()) : delay);
      } else {
        await deps.sleep(poll);
      }
    }
    const fatal = deps.readFatal(fatalSince);
    throw new Error(`harnessd did not become ready within ${bootTimeoutMs} ms${fatal ? ` (last start error: ${fatal.message})` : ""} (see ${deps.logsDir})`);
  } finally {
    const owner = deps.livePid();
    if (!succeeded && owner !== null && deps.now() - spawnedAt < graceMs && lock.handTo) {
      deps.log("launch.lock_handed_to_daemon", { pid: owner });
      lock.handTo(owner, spawnedAt);
    } else {
      lock.release();
    }
  }
}
