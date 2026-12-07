import { spawnSync } from "node:child_process";
import type { ExportSecretGate } from "./export-secret-gate.js";

export const AUDIT_AND_HANDOFF_BRANCH = "refs/heads/harness/audit-and-handoff" as const;

export interface DirtyPatchExportItem {
  readonly taskNumber: string;
  readonly filename?: string;
  readonly patchBytes: Uint8Array;
}

export interface CombinationHandoffExportInput {
  readonly remoteRepoUrl: string;
  readonly integrationBranch: string;
  readonly integrationHeadSha: string;
  readonly mainBranch: string;
  readonly mainSha: string;
  readonly originalWorktreeRoot: string;
  readonly osPlatformStarted: NodeJS.Platform;
  readonly lastDoneTaskCode: string | null;
  readonly nextTaskCode: string;
  readonly lastTaskCode: string;
  readonly allFindingsMd: string;
  readonly auditFindingsMd: string;
  readonly auditProgressMd: string;
  readonly combinationTaskMd: string;
  readonly planJson: string;
  readonly integrationProgressMd: string;
  readonly fixingRunMd: string;
  readonly stateCheckpointJson: string;
  readonly dirtyPatches: readonly DirtyPatchExportItem[];
  readonly pendingTaskBranches?: readonly string[];
  readonly remoteName?: string;
}

export interface CombinationHandoffExportResult {
  readonly handoffBranch: string;
  readonly commitSha: string;
  readonly exportedPaths: readonly string[];
  readonly promptMarkdown: string;
  readonly missingRemoteBranches: readonly string[];
}

export function shouldAutoTriggerHandoff(input: {
  readonly governorPressure: "GREEN" | "YELLOW" | "ORANGE" | "RED";
  readonly remainingQuotaPct: number;
}): boolean {
  return input.governorPressure === "ORANGE" || input.governorPressure === "RED" || input.remainingQuotaPct < 15;
}

export function generateCloudContinuationPrompt(input: {
  readonly remoteRepoUrl: string;
  readonly integrationBranch: string;
  readonly integrationHeadSha: string;
  readonly handoffBranch: string;
  readonly handoffHeadSha: string;
  readonly mainBranch: string;
  readonly mainSha: string;
  readonly nextTaskCode: string;
  readonly lastTaskCode: string;
  readonly lastDoneTaskCode: string | null;
  readonly originalWorktreeRoot: string;
  readonly osPlatformStarted: NodeJS.Platform;
}): string {
  const shortHandoff = input.handoffBranch.replace(/^refs\/heads\//, "");
  return [
    "# EF HARNESS CLOUD CONTINUATION HANDOFF (AUTO-GENERATED)",
    "",
    `- **Repository URL:** \`${input.remoteRepoUrl}\``,
    `- **Integration Branch:** \`${input.integrationBranch}\` at verified \`HEAD\` \`${input.integrationHeadSha}\``,
    `- **Handoff Archive Branch:** \`origin/${shortHandoff}\` at \`${input.handoffHeadSha}\``,
    `- **Baseline Branch (DO NOT MODIFY UNTIL PHASE 9 PASSES):** \`${input.mainBranch}\` at \`${input.mainSha}\``,
    `- **Resume Cursor:** Execute strictly sequentially starting at **\`${input.nextTaskCode}\`** through **\`${input.lastTaskCode}\`**, then **Phase 9 Live Launch Certification**.`,
    "",
    "## 1. Environment Adaptation Rules (Cloud Container)",
    `1. You do NOT have access to local developer paths (\`${input.originalWorktreeRoot}\`). Read all unmerged branches from \`origin/task/*\` and read audit artifacts + binary patches from \`origin/${shortHandoff}\`.`,
    `2. Inspect \`integration_progress.md\` and the tail of \`fixing_run.md\` on \`origin/${shortHandoff}\` first. Never re-run already-done \`C01..${input.lastDoneTaskCode ?? "none"}\` commits.`,
    `3. Verify \`git rev-parse HEAD\` equals \`${input.integrationHeadSha}\` before executing \`${input.nextTaskCode}\`.`,
    "",
    "## 2. Heterogeneous Execution & Token-Efficiency Protocol",
    `- **Single Serial Writer:** Never run two concurrent writers modifying files or git index on \`${input.integrationBranch}\`.`,
    `- **Tier-0 Fast-Path First:** If \`${input.nextTaskCode}\` merges cleanly, sidecars synthesize cleanly, Layers 2–3 report \`0\` radar hits, and affected checks pass, commit and update logs without spending extra LLM reasoning passes.`,
    `- **Parallel Read-Only Lookahead:** Keep lightweight read-only scouts on a fast model inspecting \`C(k+1)..C(k+5)\` diffs and \`dirty_worktree_patches/*.patch\` in \`origin/${shortHandoff}\`, always invalidating stale signatures against updated \`HEAD\`.`,
    `- **Binary Dirty Patch Application:** Apply any listed \`.patch\` from \`origin/${shortHandoff}:dirty_worktree_patches/\` using \`git apply --check\` then \`git apply\`. Never re-encode patches via shell pipes.`,
    "",
    "## 3. Authority, Security & Cross-OS Rules",
    "- **`AUTHORITY_ORDER` Wins:** If any task branch, patch, or plan wording disagrees with `schema/*.sql` or Rank 1–3 design specs, preserve the authoritative schema/spec and log the override explicitly.",
    `- **Cross-OS Assertion Preservation (Started on \`${input.osPlatformStarted}\`):** If executing in a Linux cloud container causes platform-native host assertions (e.g., Windows \`KILL_ON_JOB_CLOSE\` / ACL checks) to fail due to missing host kernel APIs, **NEVER delete, weaken, or permanently skip those assertions**. Record them under \`deferred_os_assertions\` in \`integration_progress.md\` and \`fixing_run.md\` for final host certification.`,
    `- **Commit & Telemetry Rules:** Never bypass pre-commit hooks; assemble synthetic test secret strings via array \`.join('')\`; leave \`0\` unanchored placeholder markers. After every completed \`Cxx\`, update \`integration_progress.md\` AND append a full timestamped entry to \`fixing_run.md\`, then push \`${input.integrationBranch}\` and \`${shortHandoff}\` to \`origin\`.`,
    "",
  ].join("\n");
}

function hashObjectBytes(repoPath: string, bytes: Uint8Array): string {
  const res = spawnSync("git", ["-C", repoPath, "hash-object", "-w", "--stdin"], {
    input: bytes,
    windowsHide: true,
    shell: false,
  });
  if (res.status !== 0) {
    throw new Error(`git hash-object failed: ${res.stderr?.toString("utf8") ?? ""}`);
  }
  return res.stdout.toString("utf8").trim();
}

function buildTreeFromMap(repoPath: string, entries: Map<string, string>): string {
  const dirChildren = new Map<string, Map<string, string>>();
  const rootLines: string[] = [];

  for (const [relPath, sha] of entries) {
    const slash = relPath.indexOf("/");
    if (slash < 0) {
      rootLines.push(`100644 blob ${sha}\t${relPath}`);
      continue;
    }
    const dir = relPath.slice(0, slash);
    const rest = relPath.slice(slash + 1);
    const bucket = dirChildren.get(dir) ?? new Map<string, string>();
    bucket.set(rest, sha);
    dirChildren.set(dir, bucket);
  }

  for (const [dir, children] of [...dirChildren.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const subTree = buildTreeFromMap(repoPath, children);
    rootLines.push(`040000 tree ${subTree}\t${dir}`);
  }

  const mktree = spawnSync("git", ["-C", repoPath, "mktree"], {
    input: `${rootLines.join("\n")}\n`,
    encoding: "utf8",
    windowsHide: true,
    shell: false,
  });
  if (mktree.status !== 0) {
    throw new Error(`git mktree failed: ${mktree.stderr ?? mktree.stdout}`);
  }
  return mktree.stdout.trim();
}

export function exportCombinationAuditHandoff(
  repoPath: string,
  secretGate: ExportSecretGate,
  input: CombinationHandoffExportInput,
): CombinationHandoffExportResult {
  const textEntries: { path: string; content: string }[] = [
    { path: "ALL_FINDINGS.md", content: input.allFindingsMd },
    { path: "audit_findings.md", content: input.auditFindingsMd },
    { path: "audit_progress.md", content: input.auditProgressMd },
    { path: "combination_task.md", content: input.combinationTaskMd },
    { path: "plan.json", content: input.planJson },
    { path: "integration_progress.md", content: input.integrationProgressMd },
    { path: "fixing_run.md", content: input.fixingRunMd },
    { path: "state_checkpoint.json", content: input.stateCheckpointJson },
  ];

  secretGate.assertClean(textEntries);

  const blobEntries = new Map<string, string>();
  for (const entry of textEntries) {
    blobEntries.set(entry.path, hashObjectBytes(repoPath, Buffer.from(entry.content, "utf8")));
  }

  for (const patch of input.dirtyPatches) {
    const fileName = patch.filename ?? `task-${patch.taskNumber}.patch`;
    const patchPath = `dirty_worktree_patches/${fileName}`;
    blobEntries.set(patchPath, hashObjectBytes(repoPath, patch.patchBytes));
  }

  const provisionalPrompt = generateCloudContinuationPrompt({
    remoteRepoUrl: input.remoteRepoUrl,
    integrationBranch: input.integrationBranch,
    integrationHeadSha: input.integrationHeadSha,
    handoffBranch: AUDIT_AND_HANDOFF_BRANCH,
    handoffHeadSha: "pending",
    mainBranch: input.mainBranch,
    mainSha: input.mainSha,
    nextTaskCode: input.nextTaskCode,
    lastTaskCode: input.lastTaskCode,
    lastDoneTaskCode: input.lastDoneTaskCode,
    originalWorktreeRoot: input.originalWorktreeRoot,
    osPlatformStarted: input.osPlatformStarted,
  });
  blobEntries.set("CLOUD_CONTINUATION_PROMPT.md", hashObjectBytes(repoPath, Buffer.from(provisionalPrompt, "utf8")));

  const treeSha = buildTreeFromMap(repoPath, blobEntries);
  const existingRef = spawnSync("git", ["-C", repoPath, "rev-parse", "--verify", AUDIT_AND_HANDOFF_BRANCH], {
    encoding: "utf8",
    windowsHide: true,
    shell: false,
  });
  const commitArgs = [
    "-c",
    "user.name=EF Portability",
    "-c",
    "user.email=portability@ef-harness.local",
    "-c",
    "commit.gpgsign=false",
    "commit-tree",
    treeSha,
    "-m",
    `harness: audit-and-handoff at ${input.nextTaskCode}`,
  ];
  if (existingRef.status === 0 && existingRef.stdout.trim()) {
    commitArgs.push("-p", existingRef.stdout.trim());
  }
  const commitRes = spawnSync("git", ["-C", repoPath, ...commitArgs], {
    encoding: "utf8",
    windowsHide: true,
    shell: false,
  });
  if (commitRes.status !== 0) {
    throw new Error(`git commit-tree failed: ${commitRes.stderr ?? commitRes.stdout}`);
  }
  const commitSha = commitRes.stdout.trim();

  const updateRes = spawnSync("git", ["-C", repoPath, "update-ref", AUDIT_AND_HANDOFF_BRANCH, commitSha], {
    encoding: "utf8",
    windowsHide: true,
    shell: false,
  });
  if (updateRes.status !== 0) {
    throw new Error(`git update-ref failed: ${updateRes.stderr ?? updateRes.stdout}`);
  }

  const finalPrompt = generateCloudContinuationPrompt({
    remoteRepoUrl: input.remoteRepoUrl,
    integrationBranch: input.integrationBranch,
    integrationHeadSha: input.integrationHeadSha,
    handoffBranch: AUDIT_AND_HANDOFF_BRANCH,
    handoffHeadSha: commitSha,
    mainBranch: input.mainBranch,
    mainSha: input.mainSha,
    nextTaskCode: input.nextTaskCode,
    lastTaskCode: input.lastTaskCode,
    lastDoneTaskCode: input.lastDoneTaskCode,
    originalWorktreeRoot: input.originalWorktreeRoot,
    osPlatformStarted: input.osPlatformStarted,
  });

  const missingRemoteBranches: string[] = [];
  if (input.remoteName && input.pendingTaskBranches) {
    for (const branch of input.pendingTaskBranches) {
      const check = spawnSync(
        "git",
        ["-C", repoPath, "ls-remote", "--exit-code", "--heads", input.remoteName, branch],
        { encoding: "utf8", windowsHide: true, shell: false },
      );
      if (check.status !== 0) {
        missingRemoteBranches.push(branch);
      }
    }
  }

  return {
    handoffBranch: AUDIT_AND_HANDOFF_BRANCH,
    commitSha,
    exportedPaths: [...blobEntries.keys()].sort(),
    promptMarkdown: finalPrompt,
    missingRemoteBranches,
  };
}
