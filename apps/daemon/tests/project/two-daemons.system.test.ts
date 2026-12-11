// covers: AREA-RPC — a second daemon on one profile fails and does not write the databases
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { startDaemon, tempProfile, uniquePipe } from "../bootstrap/support.js";

describe("one writer per profile", () => {
  it("a second daemon fails fast and leaves global.db to the first", async () => {
    const profile = tempProfile("two");
    const first = await startDaemon({ profile, pipe: uniquePipe("first"), idleMs: 60_000 });
    let refusal = "";
    try {
      await startDaemon({ profile, pipe: uniquePipe("second"), idleMs: 60_000 });
    } catch (error) {
      refusal = error instanceof Error ? error.message : String(error);
    }
    try {
      expect(refusal.length).toBeGreaterThan(0);
      expect(refusal).toMatch(/lock|already|BrokerLock|pipe|startup_failed|in use|held/i);
      const db = new DatabaseSync(path.join(profile, "global.db"), { readOnly: true });
      try {
        const check = db.prepare("PRAGMA integrity_check").get() as { integrity_check?: string };
        expect(check.integrity_check).toBe("ok");
        const owner = db.prepare("SELECT value FROM meta WHERE key = 'owner'").get() as { value: string };
        expect(JSON.parse(owner.value).epoch).toBe(1);
        expect(JSON.parse(owner.value).pid).toBe(first.pid);
      } finally {
        db.close();
      }
    } finally {
      await first.stop().catch(() => undefined);
      fs.rmSync(profile, { recursive: true, force: true });
    }
  }, 180_000);
});
