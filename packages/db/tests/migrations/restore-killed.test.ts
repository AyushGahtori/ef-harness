// covers: AREA-DB — a backend killed while a saved copy is put back never leaves the project without its database
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { restoreVacuumBackup, restoreVacuumBackupSync } from "../../src/migrations/backup.js";
import { withDir } from "./fixture.js";

describe("putting a saved copy back", () => {
  it("has a database under the live name after every step", async () => {
    await withDir(async (dir) => {
      const live = path.join(dir, "state.db");
      const backup = path.join(dir, "backup.db");
      fs.writeFileSync(backup, "saved");
      for (const restore of [restoreVacuumBackup, async (a: string, b: string) => restoreVacuumBackupSync(a, b)]) {
        fs.writeFileSync(live, "now");
        const present: boolean[] = [];
        const rename = fs.renameSync.bind(fs);
        const spy = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
          rename(from, to);
          present.push(fs.existsSync(live));
        });
        try {
          await restore(live, backup);
        } finally {
          spy.mockRestore();
        }
        expect(present).not.toContain(false);
        expect(fs.readFileSync(live, "utf8")).toBe("saved");
      }
    });
  });
});
