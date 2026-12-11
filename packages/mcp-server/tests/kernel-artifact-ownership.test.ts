// covers: AREA-MCP — kernel artifact ownership: declares an artifact only for the attempt named in artifact_refs
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import path from "node:path";
import { CasBlobStore, bindArtifactManager, openProjectStateDb } from "@ef-harness/db";
import { canonicalAssetAbsolute } from "@ef-harness/shared-contracts";
import { afterEach, describe, expect, it } from "vitest";
import { bindReadResultArtifacts } from "../src/kernel-deps.js";

const cleanup: string[] = [];

afterEach(async () => {
  while (cleanup.length > 0) {
    const dir = cleanup.pop();
    if (dir === undefined) continue;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("kernel artifact ownership", () => {
  it("declares an artifact only for the attempt named in artifact_refs", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ef-kernel-own-"));
    cleanup.push(root);
    const projectId = `kernel-own-${path.basename(root)}`;
    const state = openProjectStateDb({ projectId, rootDir: root });
    const globalDb = new DatabaseSync(path.join(root, "global.db"));
    globalDb.exec("PRAGMA foreign_keys = ON");
    globalDb.exec(readFileSync(canonicalAssetAbsolute("globalSql"), "utf8"));
    const rawState = new DatabaseSync(state.databasePath);
    rawState.exec("PRAGMA busy_timeout = 5000");
    rawState.exec("PRAGMA foreign_keys = ON");
    const cas = await CasBlobStore.open({ globalDb, rootDir: path.join(root, "cas"), sleep: async () => {} });
    const manager = bindArtifactManager({
      stateDb: rawState,
      globalDb,
      casStore: cas,
      projectId,
    });
    try {
      const stored = manager.storeArtifact({
        content: "owned-by-attempt-a",
        kind: "log",
        retention: "diagnostic",
        owners: [{ ownerKind: "attempt", ownerId: "attempt-a" }],
      });
      const foreign = bindReadResultArtifacts({
        artifacts: manager,
        cas,
        state,
        projectId,
        attemptId: "attempt-b",
      });
      const owner = bindReadResultArtifacts({
        artifacts: manager,
        cas,
        state,
        projectId,
        attemptId: "attempt-a",
      });
      const unbound = bindReadResultArtifacts({
        artifacts: manager,
        cas,
        state,
        projectId,
      });

      const hidden = await foreign.readResult({ artifactId: stored.artifactId, projectId });
      expect(hidden?.content).toBe("owned-by-attempt-a");
      expect(hidden?.declared).toBe(false);

      const visible = await owner.readResult({ artifactId: stored.artifactId, projectId });
      expect(visible?.content).toBe("owned-by-attempt-a");
      expect(visible?.declared).toBe(true);

      const anonymous = await unbound.readResult({ artifactId: stored.artifactId, projectId });
      expect(anonymous?.declared).toBe(false);

      state.writer.run("DELETE FROM artifact_refs WHERE artifact = ? AND owner_kind = 'attempt' AND owner_id = ?", [
        stored.artifactId,
        "attempt-a",
      ]);
      const afterDelete = await owner.readResult({ artifactId: stored.artifactId, projectId });
      expect(afterDelete?.content).toBe("owned-by-attempt-a");
      expect(afterDelete?.declared).toBe(false);
    } finally {
      rawState.close();
      globalDb.close();
      state.close();
    }
  });
});
