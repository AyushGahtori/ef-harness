import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildDevContextBundle } from "../../src/dev-resume/context-bundle.js";
import {
  clearCheckpoint,
  computeDecisionsHash,
  loadCheckpoint,
  saveAtomic,
  type DevPipelineCheckpoint,
} from "../../src/dev-resume/checkpoint-store.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-dev-resume-"));
  dirs.push(dir);
  return dir;
}

function db(rows: readonly Record<string, unknown>[]) {
  return { writer: { all: () => rows }, getMeta: () => null };
}

describe("dev checkpoint store", () => {
  it("round-trips a checkpoint that contains bigint fields", () => {
    const dir = tempDir();
    const checkpoint = {
      schema: "dev-checkpoint@1",
      projectId: "proj",
      workItemId: "WI-1",
      decisionsHash: "abc",
      updatedAt: 10,
      lastFailedStage: null,
      lastError: null,
      stages: {
        research: { completedAt: 10, citations: [], budget: 42n },
      },
    } as unknown as DevPipelineCheckpoint;
    saveAtomic(dir, checkpoint);
    const loaded = loadCheckpoint(dir, "WI-1");
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const research = loaded.checkpoint.stages.research as { budget?: bigint } | undefined;
    expect(research?.budget).toBe(42n);
    expect(fs.existsSync(path.join(dir, "dev-checkpoints", "WI-1.json.tmp." + String(process.pid)))).toBe(false);
  });

  it("changes the decisions hash when a settled answer changes", () => {
    const first = computeDecisionsHash(db([{ id: "D1", text: "guest", fields: JSON.stringify({ status: "settled", basis: "explicit" }) }]), ["build it"]);
    const second = computeDecisionsHash(db([{ id: "D1", text: "accounts", fields: JSON.stringify({ status: "settled", basis: "explicit" }) }]), ["build it"]);
    expect(first).not.toBe(second);
  });

  it("returns corrupt instead of throwing on broken JSON", () => {
    const dir = tempDir();
    const fileDir = path.join(dir, "dev-checkpoints");
    fs.mkdirSync(fileDir, { recursive: true });
    fs.writeFileSync(path.join(fileDir, "WI-1.json"), "{not json", "utf8");
    const loaded = loadCheckpoint(dir, "WI-1");
    expect(loaded.ok).toBe(false);
    if (loaded.ok) return;
    expect(loaded.reason).toBe("corrupt");
  });

  it("clears only the requested stage and everything after it", () => {
    const dir = tempDir();
    saveAtomic(dir, {
      schema: "dev-checkpoint@1",
      projectId: "proj",
      workItemId: "WI-1",
      decisionsHash: "abc",
      updatedAt: 1,
      lastFailedStage: null,
      lastError: null,
      stages: {
        spec_expansion: { completedAt: 1, expandedSpec: { requirements: [] } },
        research: { completedAt: 2, citations: [] },
        architecture: { lastDraftRaw: "draft" },
      },
    } as unknown as DevPipelineCheckpoint);
    clearCheckpoint(dir, "WI-1", "architecture");
    const loaded = loadCheckpoint(dir, "WI-1");
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.checkpoint.stages.spec_expansion).toBeTruthy();
    expect(loaded.checkpoint.stages.research).toBeTruthy();
    expect(loaded.checkpoint.stages.architecture).toBeUndefined();
  });

  it("redacts secrets in the context bundle and keeps the hand-off sections", () => {
    const dir = tempDir();
    const secret = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz";
    const bundle = buildDevContextBundle(
      {
        projectId: "proj",
        workItemId: "WI-1",
        title: "Swipe",
        phase: "architecture",
        stateDbPath: path.join(dir, "state.db"),
        stateDb: {
          getMeta: () => JSON.stringify({ error: secret, failurePacketPath: "C:/packet.json", exportedFiles: ["plan.md"] }),
          writer: {
            all: (sql: string) =>
              sql.includes("task_runtime")
                ? [{ task: "T1", state: "MERGED_TO_FEATURE" }]
                : [{ id: "D1", title: "Auth", text: `use ${secret}`, fields: JSON.stringify({ status: "settled", basis: "explicit" }) }],
          },
        },
        turns: [{ role: "user", text: `Build a shop. key ${secret}` }],
      },
      {
        schema: "dev-checkpoint@1",
        projectId: "proj",
        workItemId: "WI-1",
        decisionsHash: "abc",
        updatedAt: 5,
        lastFailedStage: "architecture",
        lastError: secret,
        stages: {
          spec_expansion: { completedAt: 1, expandedSpec: { requirements: [{ id: "R1" }], rules: [], touches: [] } },
          architecture: { lastDraftRaw: "skeleton" },
          planning: { completedFeatures: { "F-1": { completedAt: 2 } } },
        },
      } as unknown as DevPipelineCheckpoint,
      99,
    );
    expect(bundle.markdown).not.toContain(secret);
    expect(bundle.markdown).toContain("Original prompt");
    expect(bundle.markdown).toContain("Settled decisions");
    expect(bundle.markdown).toContain("Architecture");
    expect(bundle.markdown).toContain("[redacted-key]");
    expect(fs.existsSync(bundle.filePath)).toBe(true);
  });
});
