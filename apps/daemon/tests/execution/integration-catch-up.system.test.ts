// covers: AREA-GIT — a second build starts from the commits the user made since the last one
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit";
import type { BuildCoordinator } from "../../src/execution/build-coordinator.js";
import { ensureGitIntegrationRepo, ensureIntegrationBranch } from "../../src/execution/build-coordinator-merge.js";
import { buildOnIntegration, commit, git, initRepo, write } from "./landing-repo.js";

const self = {
  emit: () => undefined,
  ensureGitIntegrationRepo: (repo: string): Promise<void> => ensureGitIntegrationRepo(self as unknown as BuildCoordinator, repo),
} as unknown as BuildCoordinator & { ensureGitIntegrationRepo(repo: string): Promise<void> };

/** A folder that has had one build: harness/integration made from main, with a finished feature on it. */
async function builtOnce(): Promise<string> {
  const repo = path.join(tempDir("ef-catch-up"), "app");
  initRepo(repo);
  commit(repo, { "app.txt": "one\ntwo\nthree\n" }, "start");
  await ensureIntegrationBranch(self, repo);
  buildOnIntegration(repo, { "built.txt": "from the build\n" });
  return repo;
}

const at = (repo: string, ref: string): string => git(repo, "rev-parse", ref);

describe("the user's commits between two builds", () => {
  it("are merged into harness/integration without touching the user's branch or files", async () => {
    const repo = await builtOnce();
    const mine = commit(repo, { "mine.txt": "my own work\n" }, "my commit");
    write(repo, "app.txt", "one\ntwo\nthree\nnot committed\n");
    const status = git(repo, "status", "--porcelain");
    const built = at(repo, "harness/integration");

    await ensureIntegrationBranch(self, repo);

    expect(git(repo, "show", "harness/integration:mine.txt")).toBe("my own work");
    expect(git(repo, "show", "harness/integration:built.txt")).toBe("from the build");
    git(repo, "merge-base", "--is-ancestor", built, "harness/integration");
    expect(at(repo, "main")).toBe(mine);
    expect(git(repo, "status", "--porcelain")).toBe(status);
  });

  it("fast-forward harness/integration when the build has nothing of its own waiting", async () => {
    const repo = await builtOnce();
    git(repo, "merge", "-q", "--ff-only", "harness/integration");
    const mine = commit(repo, { "mine.txt": "x\n" }, "after landing");

    await ensureIntegrationBranch(self, repo);

    expect(at(repo, "harness/integration")).toBe(mine);
  });

  it("stop the build with the file named when they conflict, and change nothing", async () => {
    const repo = await builtOnce();
    buildOnIntegration(repo, { "app.txt": "one\nBUILD\nthree\n" });
    const mine = commit(repo, { "app.txt": "one\nMINE\nthree\n" }, "my change");
    const built = at(repo, "harness/integration");

    await expect(ensureIntegrationBranch(self, repo)).rejects.toThrow(/same lines in: app\.txt\..*git merge harness\/integration/);

    expect(at(repo, "harness/integration")).toBe(built);
    expect(at(repo, "main")).toBe(mine);
    expect(git(repo, "status", "--porcelain")).toBe("");
  });

  it("on another branch of theirs are not brought in", async () => {
    const repo = await builtOnce();
    git(repo, "switch", "-q", "-c", "experiment");
    commit(repo, { "experiment.txt": "x\n" }, "try something");
    const built = at(repo, "harness/integration");

    await ensureIntegrationBranch(self, repo);

    expect(at(repo, "harness/integration")).toBe(built);
  });
});
