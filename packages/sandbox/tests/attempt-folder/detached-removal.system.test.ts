// covers: AREA-SANDBOX — removes a renamed-out tree in a real detached process, started from the built removal script
import fs from "node:fs";
import path from "node:path";
import { tempDir } from "@ef-harness/test-kit";
import { describe, expect, it } from "vitest";
import { scheduleAttemptTreeRemoval } from "../../src/attempt-folder/detached-removal.js";

describe("detached removal, real process", () => {
  it("deletes a tree from the built script (run the sandbox build first when this fails to start)", async () => {
    const root = tempDir("detached-real");
    const tree = path.join(root, "tree");
    fs.mkdirSync(path.join(tree, "nested"), { recursive: true });
    fs.writeFileSync(path.join(tree, "nested", "file.txt"), "x");
    const removal = scheduleAttemptTreeRemoval(tree);
    expect(removal.target).toBe(tree);
    const deadline = Date.now() + 20_000;
    while (fs.existsSync(tree) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    expect(fs.existsSync(tree)).toBe(false);
  });
});
