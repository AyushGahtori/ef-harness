// covers: AREA-SPEC — kernel binds: GitSafetyScanner blocks a vault secret in a real candidate commit (real git)
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { GitSafetyScanner } from "@ef-harness/git-engine";
import { gitRepo } from "@ef-harness/test-kit";
import { bindGitSafetyScanner } from "../../src/gate/index.js";

it("calls GitSafetyScanner.scanCommitDiffForSecrets(base, candidate)", async () => {
  const repo = gitRepo("one-commit");
  const secret = ["vault", "-synthetic-", "value-0001"].join("");
  const base = repo.git("rev-parse", "HEAD");
  writeFileSync(join(repo.dir, "src-secret.txt"), `token=${secret}\n`);
  repo.git("add", "src-secret.txt");
  repo.git("commit", "-m", "candidate");
  const candidate = repo.git("rev-parse", "HEAD");
  const scanner = new GitSafetyScanner({
    root: repo.dir,
    vaultSecrets: [{ label: "canary", value: secret }],
  });
  const report = await bindGitSafetyScanner(scanner).scanCommitDiffForSecrets(base, candidate);
  expect(report.safeToCommit).toBe(false);
  expect(report.blockedSecrets.some((hit) => hit.file === "src-secret.txt")).toBe(true);
  expect(JSON.stringify(report).includes(secret)).toBe(false);
});
