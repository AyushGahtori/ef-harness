// covers: AREA-PLAN — the workspace HEAD is read without blocking the event loop, and falls back to "HEAD" outside git
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PlanningStage } from "../../src/pipeline/planning-stage.js";
import { workspaceHead } from "../../src/pipeline/planning-master-plan.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function stageFor(workspaceDir: string): PlanningStage {
  return { workspaceDir, warn: () => undefined } as unknown as PlanningStage;
}

describe("workspaceHead", () => {
  it("returns a promise, so the caller awaits git instead of blocking the daemon", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-head-"));
    dirs.push(dir);
    const pending = workspaceHead(stageFor(dir));
    expect(pending).toBeInstanceOf(Promise);
    await expect(pending).resolves.toBe("HEAD");
  });
});
