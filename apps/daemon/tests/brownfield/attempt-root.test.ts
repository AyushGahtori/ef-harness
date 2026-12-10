// covers: AREA-BROWN — brownfield attempt root is isolated from the user's repo
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ATTEMPT_ROOT_SENTINEL } from "@ef-harness/sandbox/attempt-folder/constants.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ensureBrownfieldAttemptRoot } from "../../src/brownfield/baseline-test-health.js";
import { tempDir } from "@ef-harness/test-kit/temp.js";

let base: string;

beforeEach(() => {
  base = tempDir("ef-attempt-root");
});

afterEach(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

describe("brownfield baseline attempt root", () => {
  it("creates the app-owned root with the sentinel the sandbox checks", () => {
    const root = path.join(base, "brownfield-worktrees");
    ensureBrownfieldAttemptRoot(root);
    expect(fs.existsSync(path.join(root, ATTEMPT_ROOT_SENTINEL))).toBe(true);
  });

  it("is idempotent: a second call keeps the sentinel and its content", () => {
    const root = path.join(base, "brownfield-worktrees");
    ensureBrownfieldAttemptRoot(root);
    const first = fs.readFileSync(path.join(root, ATTEMPT_ROOT_SENTINEL), "utf8");
    expect(() => ensureBrownfieldAttemptRoot(root)).not.toThrow();
    expect(fs.readFileSync(path.join(root, ATTEMPT_ROOT_SENTINEL), "utf8")).toBe(first);
  });

  it("does not touch a repository that already exists beside it", () => {
    const repo = path.join(base, "user-repo");
    fs.mkdirSync(repo);
    fs.writeFileSync(path.join(repo, "keep.txt"), "user file");
    ensureBrownfieldAttemptRoot(path.join(base, "brownfield-worktrees"));
    expect(fs.readFileSync(path.join(repo, "keep.txt"), "utf8")).toBe("user file");
    expect(fs.existsSync(path.join(repo, ATTEMPT_ROOT_SENTINEL))).toBe(false);
  });
});
