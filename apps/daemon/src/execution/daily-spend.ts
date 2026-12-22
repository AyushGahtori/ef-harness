/** Today's spend in every project's own usage database: planning and coding record there, not in the global one. */
import fs from "node:fs";
import path from "node:path";
import { openDatabase } from "@ef-harness/db";

interface Cached {
  readonly stamp: string;
  readonly spentMicroUsd: number;
}

const cache = new Map<string, Cached>();

/** Throws when a database that was written today cannot be read: unread spend must not count as none. */
export function projectSpendSince(profileDir: string, sinceMs: number, skipFile?: string): number {
  const projects = path.join(profileDir, "projects");
  if (!fs.existsSync(projects)) return 0;
  const skip = skipFile ? path.resolve(skipFile).toLowerCase() : "";
  let total = 0;
  for (const name of fs.readdirSync(projects)) {
    const file = path.join(projects, name, "telemetry.db");
    if (path.resolve(file).toLowerCase() === skip || !fs.existsSync(file)) continue;
    const stats = [file, `${file}-wal`].filter((each) => fs.existsSync(each)).map((each) => fs.statSync(each));
    // A database nobody has written since the day began holds nothing of today's.
    if (stats.every((stat) => stat.mtimeMs < sinceMs)) continue;
    const stamp = `${String(sinceMs)}:${stats.map((stat) => `${String(stat.mtimeMs)}/${String(stat.size)}`).join(",")}`;
    let known = cache.get(file);
    if (known?.stamp !== stamp) {
      known = { stamp, spentMicroUsd: readSince(file, sinceMs) };
      cache.set(file, known);
    }
    total += known.spentMicroUsd;
  }
  return total;
}

function readSince(file: string, sinceMs: number): number {
  const db = openDatabase({ location: file, role: "telemetry", access: "readonly" });
  try {
    let total = 0;
    for (const row of db.all("SELECT data FROM telemetry WHERE kind = 'metric' AND ts >= ?", [sinceMs])) {
      const raw = (row as { data?: unknown }).data;
      const data = JSON.parse(typeof raw === "string" ? raw : Buffer.from(raw as Uint8Array).toString("utf8")) as {
        receipt?: { costMicroUsd?: unknown };
      };
      const cost = data.receipt?.costMicroUsd;
      if (typeof cost === "number" && Number.isFinite(cost)) total += cost;
    }
    return total;
  } finally {
    db.close();
  }
}
