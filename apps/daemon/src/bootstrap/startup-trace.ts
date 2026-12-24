import fs from "node:fs";
import path from "node:path";
import { isMainThread } from "node:worker_threads";

/**
 * Off unless EF_STARTUP_TRACE is set. Writes each step of opening the databases to logs/startup-trace.log as it starts, so a
 * start that stops inside one of them names it: the step runs on a worker, which cannot write the daemon's log.
 */
export function startupTrace(profile: string, step: string): void {
  if (!process.env.EF_STARTUP_TRACE) return;
  try {
    const file = path.join(profile, "logs", "startup-trace.log");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${new Date().toISOString()} ${String(process.pid)} ${isMainThread ? "main" : "worker"} ${step}\n`);
  } catch {
    // A trace that cannot be written changes nothing.
  }
}
