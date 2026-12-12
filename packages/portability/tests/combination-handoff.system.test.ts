// covers: AREA-SHIP — CB-22 OrphanBranchPortabilityExporter combination handoff: exports harness/audit-and-handoff with binary dirty patches and CLOUD_CONTINUATION_PROMPT.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AUDIT_AND_HANDOFF_BRANCH,
  AgeSealedChecksEncryptor,
  ExportSecretGate,
  GitFastImportWriter,
  InMemoryKnowledgeGraphRepo,
  OrphanBranchPortabilityExporter,
  PacketSecurityRedactor,
  createNodeGitInspector,
  shouldAutoTriggerHandoff,
} from "../src/exporter/index.js";
import { repoRoot } from "@ef-harness/test-kit";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function git(cwd: string, args: readonly string[]): Buffer {
  const res = spawnSync(
    "git",
    ["-C", cwd, "-c", "user.name=Test", "-c", "user.email=test@ef.local", "-c", "commit.gpgsign=false", ...args],
    { windowsHide: true, shell: false },
  );
  if (res.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${res.stderr?.toString("utf8") ?? ""}`);
  }
  return res.stdout;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("CB-22 OrphanBranchPortabilityExporter combination handoff", () => {
  it("exports harness/audit-and-handoff with binary dirty patches and CLOUD_CONTINUATION_PROMPT.md", () => {
    const repo = makeTempDir("ef-handoff-");
    git(repo, ["init", "-b", "main"]);
    fs.writeFileSync(path.join(repo, "app.ts"), "export const v = 1;\n", "utf8");
    git(repo, ["add", "app.ts"]);
    git(repo, ["commit", "-m", "main"]);
    const mainSha = git(repo, ["rev-parse", "HEAD"]).toString("utf8").trim();

    git(repo, ["checkout", "-b", "task/048-fix"]);
    fs.writeFileSync(path.join(repo, "app.ts"), "export const v = 2;\n", "utf8");
    const patchBytes = git(repo, ["diff", "HEAD", "--binary"]);
    git(repo, ["checkout", "--", "app.ts"]);
    git(repo, ["checkout", "main"]);

    const exporter = new OrphanBranchPortabilityExporter({
      repoPath: repo,
      graph: new InMemoryKnowledgeGraphRepo({
        projectId: "proj-1",
        deviceId: "dev-1",
        writerEpoch: 1,
        entities: [],
        history: [],
        lease: { deviceId: "dev-1", holder: "dev-1", epoch: 1, heartbeat: "2026-12-07T00:00:00Z", revision: 1 },
        canonicalGraphSha256: "abc",
      }),
      hiddenChecks: { listSealedForFeatures: () => [] },
      secretGate: new ExportSecretGate(new PacketSecurityRedactor()),
      ageEncryptor: new AgeSealedChecksEncryptor("age1test"),
      writer: new GitFastImportWriter(repo, createNodeGitInspector()),
    });

    const result = exporter.exportCombinationHandoff({
      remoteRepoUrl: "https://github.com/example/ef-harness.git",
      integrationBranch: "harness/integration",
      integrationHeadSha: mainSha,
      mainBranch: "main",
      mainSha,
      originalWorktreeRoot: "C:\\Users\\Ayush\\Desktop\\ef-wt",
      osPlatformStarted: "win32",
      lastDoneTaskCode: "C41",
      nextTaskCode: "C42",
      lastTaskCode: "C79",
      allFindingsMd: "# All Findings\n",
      auditFindingsMd: "# Audit Findings\n",
      auditProgressMd: "# Audit Progress\n",
      combinationTaskMd: "# Combination Task\n",
      planJson: JSON.stringify({ tasks: ["C42"] }),
      integrationProgressMd: "| C41 | done |\n",
      fixingRunMd: "## C41\nDone.\n",
      stateCheckpointJson: JSON.stringify({ nextTaskCode: "C42" }),
      dirtyPatches: [{ taskNumber: "048", patchBytes }],
    });

    expect(result.handoffBranch).toBe(AUDIT_AND_HANDOFF_BRANCH);
    expect(result.exportedPaths).toContain("CLOUD_CONTINUATION_PROMPT.md");
    expect(result.exportedPaths).toContain("dirty_worktree_patches/task-048.patch");
    expect(result.promptMarkdown).toContain("C42");
    expect(result.promptMarkdown).toContain("C79");

    const extractedPatch = git(repo, [
      "show",
      `${AUDIT_AND_HANDOFF_BRANCH}:dirty_worktree_patches/task-048.patch`,
    ]);
    const patchFile = path.join(repo, "restored.patch");
    fs.writeFileSync(patchFile, extractedPatch);
    git(repo, ["apply", "--check", patchFile]);

    expect(shouldAutoTriggerHandoff({ governorPressure: "ORANGE", remainingQuotaPct: 40 })).toBe(true);
    expect(shouldAutoTriggerHandoff({ governorPressure: "GREEN", remainingQuotaPct: 10 })).toBe(true);
    expect(shouldAutoTriggerHandoff({ governorPressure: "GREEN", remainingQuotaPct: 80 })).toBe(false);
  });
});
