// covers: AREA-DB — effects ledger on projectstatedb
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { toPrefixedSha256 } from "@ef-harness/shared-contracts";
import { bindEffects, PayloadHashMismatchError } from "../../src/effects/index.js";
import { openProjectStateDb } from "../../src/state-db/index.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

describe("effects ledger on ProjectStateDb", () => {
  it("stores a bare payload hash on the open writer and rejects a reused key", () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-c11-effects-"));
    dirs.push(rootDir);
    const stateDb = openProjectStateDb({ projectId: "C11Effects", rootDir });
    try {
      const repo = bindEffects(stateDb);
      const digest = createHash("sha256").update("effect-payload").digest("hex");
      const row = repo.record({
        id: "E1",
        kind: "git_push",
        target: "git_remote",
        payloadHash: toPrefixedSha256(digest),
        idempotencyKey: "push-1",
        now: 10,
      });
      expect(row.payloadHash).toBe(digest);
      expect(row.payloadHash).not.toContain("sha256:");
      expect(row.state).toBe("intended");
      expect(
        repo.record({
          id: "E-again",
          kind: "git_push",
          target: "git_remote",
          payloadHash: digest,
          idempotencyKey: "push-1",
          now: 11,
        }).id,
      ).toBe("E1");
      const other = createHash("sha256").update("other-payload").digest("hex");
      expect(() =>
        repo.record({
          id: "E2",
          kind: "git_push",
          target: "git_remote",
          payloadHash: other,
          idempotencyKey: "push-1",
          now: 12,
        }),
      ).toThrow(PayloadHashMismatchError);
      const sent = repo.transition("E1", "sent", 13, { leaseEpoch: 4, receipt: "ok" });
      expect(sent.state).toBe("sent");
      expect(sent.leaseEpoch).toBe(4);
      expect(sent.receipt).toBe("ok");
      const stored = stateDb.writer.get("SELECT payload_hash, state FROM effects WHERE id = ?", ["E1"]);
      expect(stored).toMatchObject({ payload_hash: digest, state: "sent" });

      // V2 P2.4: startup crash reconciliation moves in-flight `sent` effects to `unknown` and resolves known ones
      const digest2 = createHash("sha256").update("pkg-install").digest("hex");
      repo.record({
        id: "E-pkg",
        kind: "pkg_install",
        target: "pnpm",
        payloadHash: digest2,
        idempotencyKey: "install-1",
        now: 14,
      });
      repo.transition("E-pkg", "sent", 15);
      expect(repo.listUnfinished().map((r) => r.id)).toEqual(["E1", "E-pkg"]);

      const reconciled = repo.reconcileOnRestart(20, (rec) =>
        rec.id === "E-pkg" ? { state: "confirmed", receipt: "lockfile-present" } : null,
      );
      expect(reconciled.find((r) => r.id === "E1")?.state).toBe("unknown");
      expect(reconciled.find((r) => r.id === "E1")?.receipt).toBe("reconcile:in_flight_at_crash");
      expect(reconciled.find((r) => r.id === "E-pkg")?.state).toBe("confirmed");
      expect(repo.listUnfinished().map((r) => r.id)).toEqual(["E1"]);
    } finally {
      if (!stateDb.isClosed()) stateDb.close();
    }
  });
});
