import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * True when a process with this pid exists. `kill(pid, 0)` sends no signal: ESRCH means no such process, EPERM means
 * it exists under another user. The desktop app keeps its own copy because it does not depend on @ef-harness/daemon;
 * the daemon's copy lives in apps/daemon/src/bootstrap/ready-file.ts.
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
 * True only when `harnessd.ready.json` exists AND names a live pid. A ready file left by a daemon that crashed
 * (dead pid) must not read as "daemon still running".
 */
export function hasLiveReadyFile(profileDir: string, alive: (pid: number) => boolean = isProcessAlive): boolean {
  const file = path.join(profileDir, "harnessd.ready.json");
  if (!existsSync(file)) return false;
  try {
    const body = JSON.parse(readFileSync(file, "utf8")) as { pid?: unknown };
    return typeof body.pid === "number" && alive(body.pid);
  } catch {
    return false;
  }
}
