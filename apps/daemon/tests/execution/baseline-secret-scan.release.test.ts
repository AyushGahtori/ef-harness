// covers: AREA-GIT — the build's first commit in a folder with no commits never takes a key or an .env file
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit";
import type { BuildCoordinator } from "../../src/execution/build-coordinator.js";
import { ensureGitIntegrationRepo, ensureIntegrationBranch } from "../../src/execution/build-coordinator-merge.js";
import { git, initRepo, write } from "./landing-repo.js";

function coordinator(events: { type: string; payload: unknown }[]): BuildCoordinator {
  const self = {
    emit: (emitted: { type: string; payload: unknown }[]) => events.push(...emitted),
    ensureGitIntegrationRepo: (repo: string): Promise<void> => ensureGitIntegrationRepo(self as unknown as BuildCoordinator, repo),
  };
  return self as unknown as BuildCoordinator;
}

const SECRETS = [".env", "nested/.env.local", "apps/web/.env.local", "id_rsa"];

describe("the first commit of a folder with no commits", () => {
  it("commits the code and none of the secrets, on the branch and on harness/integration", async () => {
    const repo = path.join(tempDir("ef-baseline"), "app");
    initRepo(repo);
    for (const file of SECRETS) write(repo, file, "API_KEY=not-a-real-value\n");
    write(repo, "src/index.ts", "export const ok = true;\n");
    const events: { type: string; payload: unknown }[] = [];

    await ensureIntegrationBranch(coordinator(events), repo);

    for (const branch of ["HEAD", "harness/integration"]) {
      const files = git(repo, "ls-tree", "-r", "--name-only", branch).split("\n");
      expect(files).toContain("src/index.ts");
      expect(files.filter((file) => SECRETS.includes(file))).toEqual([]);
    }
    for (const file of SECRETS) expect(fs.existsSync(path.join(repo, file))).toBe(true);
    expect(events.map((event) => event.type)).toContain("build.baseline_excluded");
  });

  it("an empty folder still gets a repository, a first commit and the build branch", async () => {
    const repo = path.join(tempDir("ef-baseline-empty"), "app");
    await ensureIntegrationBranch(coordinator([]), repo);
    expect(git(repo, "ls-tree", "-r", "--name-only", "harness/integration")).toContain("README.md");
  });
});
