// covers: AREA-BOOT — the databases are opened and closed off the daemon's thread, and the real open still gets them
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit/temp.js";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { prepareDatabases } from "../../src/bootstrap/prepare-databases.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("preparing the databases before they are served", () => {
  it("leaves them closed and writable for the daemon's own open", async () => {
    const profile = tempDir("ef-prepare");
    dirs.push(profile);
    const globalPath = globalDatabasePath(profile);
    const statePath = stateDatabasePath(profile);
    await prepareDatabases(globalPath, statePath, "test");
    expect(fs.existsSync(path.join(profile, "global.db"))).toBe(true);
    const opened = openHarnessDatabases(globalPath, statePath, "test");
    try {
      expect(opened.project.mode).toBe("readwrite");
    } finally {
      await opened.queue.drainAndClose();
      opened.readers.closeAll();
      opened.broker.close();
      opened.project.close();
      opened.telemetry.close();
    }
  });
});
