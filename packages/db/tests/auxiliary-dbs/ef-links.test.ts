// covers: AREA-DB — ef_links in global.db
import { describe, expect, it } from "vitest";
import { GlobalBrokerDb, type ProcessIdentity } from "../../src/auxiliary-dbs/index.js";
import { useTempDirs } from "./lifecycle.js";

const identity: ProcessIdentity = { pid: 4243, processStartTime: 1_700_000_000_000, hostname: "build-box" };

describe("ef_links in global.db", () => {
  const dirs = useTempDirs();

  function open(): GlobalBrokerDb {
    const root = dirs.root("ef-links");
    const db = GlobalBrokerDb.open({ root, identity, now: () => 1_000 });
    dirs.close(() => db.close());
    return db;
  }

  const link = {
    opencodeProjectId: "oc-proj",
    opencodeSessionId: "ses_1",
    efProjectId: "proj-a",
    role: "primary" as const,
  };

  it("creates once, treats the same link as unchanged, and never overwrites without replace", () => {
    const db = open();
    expect(db.putEfLink(link)).toBe("created");
    expect(db.putEfLink(link)).toBe("unchanged");
    expect(db.putEfLink({ ...link, efProjectId: "proj-b" })).toBe("conflict");
    expect(db.getEfLinks({ opencodeSessionId: "ses_1" }).map((row) => row.efProjectId)).toEqual(["proj-a"]);
    expect(db.putEfLink({ ...link, efProjectId: "proj-b" }, { replace: true })).toBe("replaced");
    expect(db.getEfLinks({ opencodeSessionId: "ses_1" }).map((row) => row.efProjectId)).toEqual(["proj-b"]);
  });

  it("keeps one row per session and role, and filters by project", () => {
    const db = open();
    db.putEfLink(link);
    expect(db.putEfLink({ ...link, role: "thread", workItemId: "wi-2" })).toBe("created");
    db.putEfLink({ ...link, opencodeSessionId: "ses_2", efProjectId: "proj-z" });
    expect(db.getEfLinks({ efProjectId: "proj-a" })).toHaveLength(2);
    expect(db.getEfLinks({ role: "thread" })[0]?.workItemId).toBe("wi-2");
    expect(db.getEfLinks()).toHaveLength(3);
    expect(() => db.putEfLink({ ...link, role: "bogus" as never })).toThrow(/role/);
  });
});
