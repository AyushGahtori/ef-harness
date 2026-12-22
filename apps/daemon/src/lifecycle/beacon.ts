/**
 * Two small files in the profile. `harnessd-boot.json` says where a start is, so a launcher can tell a slow start from a
 * stuck one (S2). `harnessd-alive.json` says what a running backend was doing, so the next start can say how the last one
 * ended (S3). Every write is best effort. Only Node built-ins: this loads before anything heavy.
 */
import fs from "node:fs";
import path from "node:path";

export const BOOT_FILE = "harnessd-boot.json";
export const ALIVE_FILE = "harnessd-alive.json";
export const ALIVE_EVERY_MS = 5_000;

export interface AliveRecord {
  readonly pid: number;
  readonly step: string;
  readonly at: number;
  /** Set by a planned stop. Absent: the process ended without saying anything. */
  readonly stopped?: string;
}

function write(file: string, body: unknown): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(body), "utf8");
  } catch {
    // Never a reason to fail a start.
  }
}

export function writeBoot(profileDir: string, phase: string): void {
  write(path.join(profileDir, BOOT_FILE), { pid: process.pid, phase, at: Date.now() });
}

export function readAlive(profileDir: string): AliveRecord | null {
  try {
    const record = JSON.parse(fs.readFileSync(path.join(profileDir, ALIVE_FILE), "utf8")) as AliveRecord;
    return typeof record.pid === "number" && typeof record.at === "number" && typeof record.step === "string" ? record : null;
  } catch {
    return null;
  }
}

/** The sentence about a last session that never said why it ended, or null when it stopped as planned. */
export function unexpectedEnd(record: AliveRecord | null): string | null {
  if (record === null || record.stopped !== undefined) return null;
  const at = new Date(record.at);
  const clock = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  return `The last session ended unexpectedly ${record.step === "idle" ? "while nothing was running" : `during ${record.step}`} at ${clock}.`;
}

/** Keeps the alive file fresh. The returned call records a planned stop, with its reason. */
export function startAliveRecord(profileDir: string, step: () => string, everyMs = ALIVE_EVERY_MS): (reason: string) => void {
  const file = path.join(profileDir, ALIVE_FILE);
  let last = "idle";
  const save = (stopped?: string): void => {
    try {
      last = step();
    } catch {
      // Keep the last known step while the backend is closing.
    }
    write(file, { pid: process.pid, step: last, at: Date.now(), ...(stopped === undefined ? {} : { stopped }) });
  };
  save();
  const timer = setInterval(() => save(), everyMs);
  timer.unref();
  return (reason) => {
    clearInterval(timer);
    save(reason);
  };
}
