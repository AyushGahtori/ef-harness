// covers: AREA-BOOT — E18: a redacted module card is still valid JSON, so the database accepts it
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SqliteModuleCardStore } from "../../src/l2-cards/sqlite-module-card-store.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe("module card redaction", () => {
  it("stores a card whose secret-looking text runs from one field into another", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-card-"));
    dirs.push(dir);
    const store = new SqliteModuleCardStore(path.join(dir, "code-index.db"));
    const marker = (edge: string): string => `-----${edge} ${"PRIVATE"} KEY-----`;
    const key = { filePath: "src/keys.ts", fileContentSha256: "a".repeat(64), promptVersion: "v1" };
    const card = {
      module: "keys",
      purpose: `Finds the line ${marker("BEGIN")}`,
      key_exports: [],
      reads: [],
      writes: [],
      side_effects: [],
      tests: [`ends at ${marker("END")}`],
      confidence: "high" as const,
    };
    store.put({ key, card, createdAtMs: 1 });
    const loaded = store.get(key);
    expect(loaded?.card.purpose).toContain("[REDACTED:");
    expect(loaded?.card.module).toBe("keys");
    expect(loaded?.card.tests).toHaveLength(1);
  });
});
