// covers: AREA-BROWN — quarantined tests round-trip through state.db
import fs from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { openProjectStateDb } from "@ef-harness/db/state-db/project-state-db.js";
import { StateQuarantinedTestsStore } from "../../src/brownfield/baseline-test-health.js";
import { tempDir } from "@ef-harness/test-kit/temp.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const clean of cleanups.splice(0)) clean();
});

function stateDb() {
  const rootDir = tempDir("ef-b1-th-fast");
  const db = openProjectStateDb({ projectId: "th", rootDir });
  cleanups.push(() => {
    if (!db.isClosed()) db.close();
    fs.rmSync(rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  return db;
}

describe("baseline test health port", () => {
  it("round-trips quarantined tests through state.db", async () => {
    const db = stateDb();
    const store = new StateQuarantinedTestsStore(db);
    await store.replaceAll([
      {
        testId: "orders > exports csv",
        filePath: "tests/orders.test.ts",
        errorFingerprint: "abc",
        baselineCommitSha: "deadbeef",
        classification: "known_failing",
      },
    ]);
    await expect(store.listAll()).resolves.toEqual([
      {
        testId: "orders > exports csv",
        filePath: "tests/orders.test.ts",
        errorFingerprint: "abc",
        baselineCommitSha: "deadbeef",
        classification: "known_failing",
      },
    ]);
    await store.replaceAll([]);
    await expect(store.listAll()).resolves.toEqual([]);
  });
});