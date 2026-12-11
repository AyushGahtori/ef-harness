// covers: AREA-BROWN — CodeIndexCodeMap: splits requests into lower-case words and drops filler
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CodeIndexCodeMap, CodeIndexDatabase, WasmTreeSitterIndexer, requestTerms } from "../../src/l1-codemap/index.js";
import { RequestDrivenFocusSelector } from "../../src/l2-cards/focus-selector.js";
import { tempRepo, writeFile } from "./helpers.js";

const cleanup: string[] = [];
afterEach(() => {
  for (const dir of cleanup.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
});

async function indexed(files: Record<string, string>, commitSha = "c1") {
  const root = tempRepo("codemap-port");
  cleanup.push(root);
  for (const [rel, content] of Object.entries(files)) writeFile(root, rel, content);
  const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-codemap-db-"));
  cleanup.push(dbDir);
  const dbPath = path.join(dbDir, "code-index.db");
  const indexer = new WasmTreeSitterIndexer();
  await indexer.index({ repoRoot: root, commitSha, dbPath });
  indexer.closeAll();
  return { root, dbPath, indexer };
}

describe("CodeIndexCodeMap", () => {
  it("splits requests into lower-case words and drops filler", () => {
    expect(requestTerms("Fix the ordersTable CSV export")).toEqual(["orders", "table", "csv", "export"]);
  });

  it("answers the focus selector from the real index", async () => {
    const { dbPath } = await indexed({
      "src/orders/export.ts": "export function exportOrdersCsv() { return ''; }\n",
      "src/auth/login.ts": "export function login() { return true; }\n",
    });
    const map = new CodeIndexCodeMap(dbPath);
    expect(map.listFiles("c1")).toEqual(["src/auth/login.ts", "src/orders/export.ts"]);
    expect(map.fileHash("c1", "src/auth/login.ts")).toMatch(/^[0-9a-f]{64}$/);
    expect(map.symbolsForPath("c1", "src/orders/export.ts").map((s) => s.name)).toContain("exportOrdersCsv");
    const selection = new RequestDrivenFocusSelector().select("export the orders as csv", { commitSha: "c1", codeMap: map });
    expect(selection.selected[0]).toBe("src/orders/export.ts");
  });

  it("clones a commit for an incremental build, forgets a deleted file, and prunes old commits", async () => {
    const { dbPath } = await indexed({ "a.ts": "export const a = 1;\n", "b.ts": "export const b = 2;\n" });
    const db = new CodeIndexDatabase(dbPath);
    try {
      db.cloneCommit("c1", "c2");
      db.cloneCommit("c1", "c2");
      db.removeCommitFile("c2", "b.ts");
      expect(db.listPathsForCommit("c2")).toEqual(["a.ts"]);
      expect(db.listPathsForCommit("c1")).toEqual(["a.ts", "b.ts"]);
      expect(db.hasCommit("c2")).toBe(true);
      db.pruneCommitsExcept(["c2"]);
      expect(db.hasCommit("c1")).toBe(false);
      expect(db.listPathsForCommit("c2")).toEqual(["a.ts"]);
      expect(db.latestCommit()).toBe("c2");
    } finally {
      db.close();
    }
  });
});
