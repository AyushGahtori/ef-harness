// covers: AREA-PLAN — P1: a changed answer keeps the old work, and changing it back brings it back
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkpointFile, loadCheckpoint, patchStage, flushCheckpointWrites, swapCheckpointForAnswers } from "../../src/resume/checkpoint-store.js";

describe("answers that change and change back", () => {
  it("moves the old work aside and returns it", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-answers-"));
    try {
      const save = (hash: string) => {
        patchStage(dir, { projectId: "p", workItemId: "w", decisionsHash: hash }, { stage: "research", value: { status: "completed" } as never, now: 1, lastFailedStage: null, lastError: null });
        flushCheckpointWrites();
      };
      const read = () => {
        const loaded = loadCheckpoint(dir, "w");
        return loaded.ok ? loaded.checkpoint : null;
      };
      save("aaaa");
      expect(swapCheckpointForAnswers(dir, "w", read()!, "bbbb")).toBeNull();
      expect(fs.existsSync(checkpointFile(dir, "w"))).toBe(false);
      save("bbbb");
      expect(swapCheckpointForAnswers(dir, "w", read()!, "aaaa")?.decisionsHash).toBe("aaaa");
      expect(read()?.stages.research).toBeDefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
