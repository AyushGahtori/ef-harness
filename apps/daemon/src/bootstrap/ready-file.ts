import fs from "node:fs";
import { readyFilePath } from "./paths.js";

/** Shape of `harnessd.ready.json`, written by the daemon once its pipe is listening. */
export interface ReadyFileBody {
  readonly pid: number;
  readonly pipe: string;
  readonly daemonVersion: string;
  readonly profile: string;
  readonly electronRunAsNode: boolean;
  readonly readers: number;
}

export type PidAlive = (pid: number) => boolean;

/**
 * True when a process with this pid exists. `kill(pid, 0)` sends no signal: ESRCH means no such process, and EPERM
 * means the process exists but belongs to another user (still alive).
 */
export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * The ready file only when it names a live process. Missing, unreadable, malformed, or dead-pid files all read as
 * null, so a client never trusts a pipe whose daemon has exited.
 */
export function readLiveReadyFile(profileDir: string, alive: PidAlive = isProcessAlive): ReadyFileBody | null {
  const file = readyFilePath(profileDir);
  let body: unknown;
  try {
    body = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
  } catch {
    return null;
  }
  if (typeof body !== "object" || body === null) return null;
  const pid = (body as { pid?: unknown }).pid;
  if (typeof pid !== "number" || !alive(pid)) return null;
  return body as ReadyFileBody;
}

export type StaleReadyOutcome = "missing" | "live" | "removed";

/**
 * Startup housekeeping. Removes a ready file left behind by a daemon that died without a clean shutdown (its pid is
 * gone). A ready file whose pid is still alive is left in place. Callers run this only after they hold the daemon
 * lock, so no other harnessd can be the owner of the file.
 */
export function removeStaleReadyFile(profileDir: string, alive: PidAlive = isProcessAlive): StaleReadyOutcome {
  const file = readyFilePath(profileDir);
  if (!fs.existsSync(file)) return "missing";
  let pid: unknown;
  try {
    pid = (JSON.parse(fs.readFileSync(file, "utf8")) as { pid?: unknown }).pid;
  } catch {
    pid = undefined;
  }
  if (typeof pid === "number" && alive(pid)) return "live";
  fs.rmSync(file, { force: true });
  return "removed";
}
