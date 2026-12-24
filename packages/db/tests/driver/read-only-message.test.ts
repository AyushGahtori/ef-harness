// covers: AREA-DB — a database that cannot be written says why in words a person can act on
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { openDatabase } from "../../src/driver/index.js";
import { tempDatabaseDir } from "./temp.js";

describe("writing to a read-only database file", () => {
  // An administrator account on Linux can write to a read-only file, so there is nothing to see there.
  it.skipIf(process.getuid?.() === 0)("says it may be read-only, not only that another window has it", () => {
    const temp = tempDatabaseDir();
    const location = temp.file("state.db");
    const made = openDatabase({ location, role: "state" });
    made.exec("CREATE TABLE t(x)");
    made.close();
    fs.chmodSync(location, 0o444);
    try {
      expect(() => {
        const db = openDatabase({ location, role: "state" });
        try {
          db.prepare("INSERT INTO t VALUES (1)").run();
        } finally {
          db.close();
        }
      }).toThrow(/remove the read-only setting/);
    } finally {
      fs.chmodSync(location, 0o666);
      temp.cleanup?.();
    }
  });
});
