// covers: AREA-EXECUTION — two tasks of one feature that start together share its branch instead of failing the build
import { expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit";
import { ensureFeatureBranch } from "../../src/execution/build-coordinator-merge.js";
import { commit, git, initRepo } from "./landing-repo.js";

it("does not fail when another task made the branch a moment before", async () => {
  const repo = tempDir("ef-branch-race");
  initRepo(repo);
  const base = commit(repo, { "a.txt": "a" }, "first");
  const workspace = { repo, branch: (name: string, from: string) => void git(repo, "branch", name, from) };
  const ensure = () => ensureFeatureBranch(null as never, workspace as never, "F-Core", base);
  await Promise.all([ensure(), ensure(), ensure()]);
  expect(git(repo, "rev-parse", "harness/f/F-Core")).toBe(base);
  await expect(ensureFeatureBranch(null as never, workspace as never, "F-Other", "not-a-commit")).rejects.toThrow();
});
