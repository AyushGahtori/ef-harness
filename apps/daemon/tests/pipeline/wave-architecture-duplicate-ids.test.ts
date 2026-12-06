import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openProjectStateDb, type ProjectStateDb } from "@ef-harness/db";
import type {
  PlanningFeatureSpec,
  PlanningRequirementSpec,
  PlanningStage,
} from "../../src/pipeline/planning-stage.js";
import {
  restoreFeatureEdges,
  snapshotFeatureEdges,
  synthesizeSingleWaveArchitecture,
} from "../../src/pipeline/planning-wave-architecture.js";

const closers: Array<() => void> = [];
const dirs: string[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) close();
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

function openState(): ProjectStateDb {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-wave-arch-"));
  dirs.push(root);
  const stateDb = openProjectStateDb({ projectId: "WaveArchDuplicates", rootDir: root });
  closers.unshift(() => {
    if (!stateDb.isClosed()) stateDb.close();
  });
  return stateDb;
}

function requirement(id: string, featureId: string): PlanningRequirementSpec {
  return {
    id,
    featureId,
    title: `Requirement ${id}`,
    ears: `The system shall satisfy ${id}.`,
    oracleSketch: `Verify ${id}.`,
    files: [`src/core/${id.replace(/[^A-Za-z0-9]+/g, "-")}.ts`],
  };
}

describe("per-wave feature architecture", () => {
  it("emits each spec-expansion rule/spec requirement node once, not once as catalog and once as spec item", async () => {
    const stateDb = openState();
    // Spec expansion already owns these ids (`rule:` / `spec:` / `SI-`); specItemId passes them
    // through unchanged, so the catalog node and the feature spec item must not both be emitted.
    const ids = [
      "rule:M01:ea-admin-normal-admin:allow-.",
      "rule:M09:file_lock:file_lock_exclusive-.",
      "spec:WI-PROJECT:privacy.class",
      "spec:WI-PROJECT:deploy.target",
      "SI-007",
      "REQ-plain",
    ];
    const feature: PlanningFeatureSpec = {
      id: "F-Core",
      slug: "core",
      title: "Core",
      surface: "web",
      writePaths: ["src/core/index.ts"],
    };
    const requirements = ids.map((id) => requirement(id, feature.id));
    const self = {
      stateDb,
      snapshotFeatureEdges: (featureIds: readonly string[]) =>
        snapshotFeatureEdges(self as unknown as PlanningStage, featureIds),
      restoreFeatureEdges: (saved: Parameters<typeof restoreFeatureEdges>[1]) =>
        restoreFeatureEdges(self as unknown as PlanningStage, saved),
    };

    const result = await synthesizeSingleWaveArchitecture(
      self as unknown as PlanningStage,
      1,
      [feature],
      [],
      requirements,
      [],
      undefined,
      1_000_000,
    );

    expect(result).not.toBeNull();
    const drafted = result!.drafted;
    expect(drafted.issues.filter((issue) => issue.code === "duplicate_id")).toEqual([]);
    expect(drafted.status).toBe("accepted");
    expect(result!.persisted).toBe(true);

    const nodeIds = drafted.nodes.map((node) => node.id);
    expect(new Set(nodeIds).size).toBe(nodeIds.length);
    for (const id of ids.slice(0, 5))
      expect(nodeIds.filter((nodeId) => nodeId === id)).toHaveLength(1);

    // The feature still implements every requirement exactly once.
    const implemented = drafted.edges.filter(
      (edge) => edge.src === feature.id && edge.type === "implements",
    );
    const keys = implemented.map((edge) => `${edge.src}|${edge.type}|${edge.dst}`);
    expect(new Set(keys).size).toBe(keys.length);
    for (const id of ids) expect(implemented.some((edge) => edge.dst === id)).toBe(true);
  });

  it("emits a requirement node once even when the same requirement id is passed twice", async () => {
    const stateDb = openState();
    const feature: PlanningFeatureSpec = {
      id: "F-Core",
      slug: "core",
      title: "Core",
      surface: "web",
      writePaths: ["src/core/index.ts"],
    };
    const requirements = [
      requirement("rule:M02:life-normal-archive:open_lifecycle-", feature.id),
      requirement("rule:M02:life-normal-archive:open_lifecycle-", feature.id),
      requirement("REQ-plain", feature.id),
      requirement("REQ-plain", feature.id),
    ];
    const self = {
      stateDb,
      snapshotFeatureEdges: (featureIds: readonly string[]) =>
        snapshotFeatureEdges(self as unknown as PlanningStage, featureIds),
      restoreFeatureEdges: (saved: Parameters<typeof restoreFeatureEdges>[1]) =>
        restoreFeatureEdges(self as unknown as PlanningStage, saved),
    };
    const result = await synthesizeSingleWaveArchitecture(
      self as unknown as PlanningStage,
      1,
      [feature],
      [],
      requirements,
      [],
      undefined,
      1_000_000,
    );
    expect(result!.drafted.issues.filter((issue) => issue.code === "duplicate_id")).toEqual([]);
    expect(result!.drafted.status).toBe("accepted");
  });
});

describe("per-wave feature architecture with a real checkpoint's requirement ids", () => {
  it("is accepted with no duplicate node ids, even when a stale checkpoint repeats ids", async () => {
    const fixture = JSON.parse(
      fs.readFileSync(
        path.join(import.meta.dirname, "fixtures", "checkpoint-requirement-ids.json"),
        "utf8",
      ),
    ) as { requirementIds: string[] };
    const ids = fixture.requirementIds;
    expect(ids.some((id) => id.startsWith("rule:"))).toBe(true);
    expect(ids.some((id) => id.startsWith("spec:WI-PROJECT:"))).toBe(true);
    expect(ids.some((id) => id.startsWith("SI-"))).toBe(true);
    const stateDb = openState();
    const feature: PlanningFeatureSpec = {
      id: "F-Core",
      slug: "core",
      title: "Core",
      surface: "web",
      writePaths: ["src/core/index.ts"],
    };
    // Repeat every id to model a checkpoint produced under the old buggy code.
    const requirements = [...ids, ...ids].map((id) => requirement(id, feature.id));
    const self = {
      stateDb,
      snapshotFeatureEdges: (featureIds: readonly string[]) =>
        snapshotFeatureEdges(self as unknown as PlanningStage, featureIds),
      restoreFeatureEdges: (saved: Parameters<typeof restoreFeatureEdges>[1]) =>
        restoreFeatureEdges(self as unknown as PlanningStage, saved),
    };
    const result = await synthesizeSingleWaveArchitecture(
      self as unknown as PlanningStage,
      1,
      [feature],
      [],
      requirements,
      [],
      undefined,
      1_000_000_000,
    );
    expect(result!.drafted.issues.filter((issue) => issue.code === "duplicate_id")).toEqual([]);
    expect(result!.drafted.status).toBe("accepted");
    const nodeIds = result!.drafted.nodes.map((node) => node.id);
    expect(new Set(nodeIds).size).toBe(nodeIds.length);
  });
});
