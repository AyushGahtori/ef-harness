// covers: AREA-DB — a global.db that fails its integrity check is repaired from the newest good backup at startup; the bad file is kept, never overwritten
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  createCollectingLogger,
  GlobalBrokerDb,
  type AuxiliaryLogEvent,
  type ProcessIdentity,
} from "../../src/auxiliary-dbs/index.js";
import { useTempDirs } from "./lifecycle.js";
import { corruptHeader, projectPath } from "./temp-root.js";

const identity: ProcessIdentity = { pid: 4343, processStartTime: 1_700_000_000_000, hostname: "build-box" };

describe("global.db repair at startup", () => {
  const dirs = useTempDirs();

  function open(root: string, events?: AuxiliaryLogEvent[]): GlobalBrokerDb {
    const logger = events === undefined ? undefined : createCollectingLogger(events);
    const db = GlobalBrokerDb.open({ root, identity, now: () => 1_000, ...(logger === undefined ? {} : { logger }) });
    dirs.close(() => db.close());
    return db;
  }

  it("restores the newest backup that passes integrity_check, keeps the bad file, and keeps its projects", () => {
    const root = dirs.root("repair-from-backup");
    const first = open(root);
    first.registerProject({ id: "alpha", path: projectPath("Alpha"), displayName: "Alpha", schemaVersion: 3 });
    const filePath = first.filePath;
    first.close();

    // A good backup, made the way the daily backup makes one: VACUUM INTO a new file, never a raw copy of the live file.
    const backupsDir = path.join(root, "backups", "global");
    fs.mkdirSync(backupsDir, { recursive: true });
    const backup = path.join(backupsDir, "global-2026-12-10.db");
    const source = new DatabaseSync(filePath);
    source.exec(`VACUUM INTO '${backup.replace(/'/gu, "''")}'`);
    source.close();

    corruptHeader(filePath);
    const events: AuxiliaryLogEvent[] = [];
    const healed = open(root, events);

    expect(healed.startupNotice).toMatch(/^Restored global\.db from global-2026-12-10\.db\./u);
    expect(events.some((event) => event.code === "global.repaired")).toBe(true);
    expect(healed.getProject("alpha")).not.toBeNull();
    const kept = fs.readdirSync(root).filter((name) => name.startsWith("global.db.corrupt-"));
    expect(kept).toHaveLength(1);
    expect(fs.readFileSync(path.join(root, kept[0] ?? "")).subarray(0, 16).equals(Buffer.alloc(16, 0))).toBe(true);
    healed.close();
  });
});
