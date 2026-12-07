import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CombinationRecoveryService,
  Phase9Certifier,
  PrepScoutLookaheadPool,
  WaveCombinationOrchestrator,
  WaveGateRunner,
  computeCombinationRiskRoute,
  isCertificationReadyToLand,
  type CombinationTaskSpec,
} from "../../src/combination/index.js";
import { ZeroStashLandingExecutor } from "../../src/landing/index.js";
import { RemoteLeaseGuard } from "../../src/merge-queue/index.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function git(cwd: string, args: readonly string[]): string {
  const res = spawnSync(
    "git",
    ["-C", cwd, "-c", "user.name=Test", "-c", "user.email=test@ef.local", "-c", "commit.gpgsign=false", ...args],
    { encoding: "utf8", windowsHide: true, shell: false },
  );
  if (res.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${res.stderr || res.stdout}`);
  }
  return res.stdout.trim();
}

function sampleTask(overrides: Partial<CombinationTaskSpec> = {}): CombinationTaskSpec {
  return {
    id: "C01",
    waveIndex: 0,
    waveLabel: "Wave 0",
    title: "Sample Task",
    riskTier: "std",
    isMilestoneGate: false,
    estimatedTouchesSecurityOrDb: false,
    unitBranches: [],
    architectureInvariants: ["inv"],
    landNotes: ["land"],
    freezeContracts: ["freeze"],
    seamFixes: [],
    localDefects: [],
    sharedFiles: ["packages/a/src/index.ts"],
    lockfilePolicy: "no_dep_edits",
    doNotRules: ["none"],
    verificationCommands: {
      innerLoopScoped: ["pnpm test"],
      waveOrCommitGate: [],
      schemaAndDiagramChecks: [],
    },
    commitRule: "commit",
    contextCarryForward: ["cf"],
    stopConditions: ["stop"],
    ...overrides,
  };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Wave 6 Orchestrator, Gate Runner, RemoteLeaseGuard, and Phase 9 Certifier", () => {
  it("routes pro vs std deterministically and invalidates PrepScoutLookaheadPool on overlapping commit", () => {
    const stdTask = sampleTask({ id: "C01" });
    const proTask = sampleTask({ id: "C02", isMilestoneGate: true });
    expect(computeCombinationRiskRoute(stdTask).route).toBe("std");
    expect(computeCombinationRiskRoute(proTask).route).toBe("pro");

    const pool = new PrepScoutLookaheadPool();
    const c02 = sampleTask({ id: "C02", sharedFiles: ["packages/a/src/index.ts"] });
    const c03 = sampleTask({ id: "C03", sharedFiles: ["packages/b/src/index.ts"] });

    const dossiers = pool.prefetch({
      tasks: [stdTask, c02, c03],
      currentIndex: 0,
      headSha: "sha-1",
      pressure: "GREEN",
      readFileAtHead: (f) => `content:${f}`,
    });
    expect(dossiers.length).toBe(2);

    const invalidated = pool.invalidateOnCommit(["packages/a/src/index.ts"], "sha-2");
    expect(invalidated).toEqual(["C02"]);
    expect(pool.getDossier("C02")?.stale).toBe(true);
    expect(pool.getDossier("C03")?.stale).toBe(false);
    expect(pool.getDossier("C03")?.scoutedAtHeadSha).toBe("sha-2");

    const throttled = pool.prefetch({
      tasks: [stdTask, c02, c03],
      currentIndex: 0,
      headSha: "sha-2",
      pressure: "ORANGE",
    });
    expect(throttled.length).toBe(0);
  });

  it("escalates std -> pro on 2 failed attempts and recovers dirty interrupted worktree", async () => {
    const repo = makeTempDir("ef-orch-repo-");
    git(repo, ["init", "-b", "harness/integration"]);
    fs.writeFileSync(path.join(repo, "file.txt"), "base\n", "utf8");
    git(repo, ["add", "file.txt"]);
    git(repo, ["commit", "-m", "base"]);
    const baseSha = git(repo, ["rev-parse", "HEAD"]);

    const tiersSeen: string[] = [];
    const orch = new WaveCombinationOrchestrator({
      repoRoot: repo,
      runRepairAgent: async (ctx) => {
        tiersSeen.push(`${ctx.attemptNumber}:${ctx.modelTier}`);
        if (ctx.attemptNumber < 3) {
          return { ok: false, error: "typecheck failed" };
        }
        return { ok: true, changedFiles: ["file.txt"], llmTokensConsumed: 120 };
      },
    });

    const outcome = await orch.executeTask(sampleTask(), baseSha);
    expect(outcome.status).toBe("done");
    expect(outcome.modelTierUsed).toBe("pro");
    expect(tiersSeen).toEqual(["1:std", "2:std", "3:pro"]);

    fs.writeFileSync(path.join(repo, "file.txt"), "dirty interrupted\n", "utf8");
    const recovery = new CombinationRecoveryService().recover({
      repoRoot: repo,
      integrationBranch: "harness/integration",
      lastDoneCommitSha: baseSha,
      nextTaskCode: "C02",
    });
    expect(recovery.action).toBe("wip_snapshotted_and_reset");
    expect(recovery.wipBranchCreated).toBe("harness/c02-wip");
    expect(git(repo, ["status", "--porcelain"])).toBe("");
  });

  it("WaveGateRunner retries exit 134 with 4GB heap and preserves deferred OS assertions", async () => {
    const repo = makeTempDir("ef-gate-");
    let attempts = 0;
    const runner = new WaveGateRunner({
      repoRoot: repo,
      osPlatformStarted: "win32",
      currentPlatform: "linux",
      osGatedRules: [
        {
          testFilePattern: "tests/sandbox.test.ts",
          assertionPattern: "KILL_ON_JOB_CLOSE",
          expectedOnPlatform: "win32",
          reason: "Windows JobObject kernel API unavailable on Linux",
        },
      ],
      executor: (cmd, env) => {
        attempts += 1;
        if (cmd === "pnpm lint" && !env.NODE_OPTIONS?.includes("--max-old-space-size=4096")) {
          return { exitCode: 134, stdout: "", stderr: "JavaScript heap out of memory", durationMs: 10 };
        }
        if (cmd === "pnpm test:sandbox") {
          return { exitCode: 1, stdout: "FAIL KILL_ON_JOB_CLOSE", stderr: "", durationMs: 5 };
        }
        return { exitCode: 0, stdout: "ok", stderr: "", durationMs: 5 };
      },
    });

    const receipt = await runner.runWaveGate({
      waveIndex: 1,
      waveLabel: "Wave 1",
      verifiedCommitSha: "abcdef123456",
      commands: ["pnpm lint", "pnpm test:sandbox"],
    });

    expect(attempts).toBe(3);
    expect(receipt.heapFlagsUsed).toBe("--max-old-space-size=4096");
    expect(receipt.status).toBe("passed_with_os_deferred");
    expect(receipt.deferredOsAssertions.length).toBe(1);
  });

  it("RemoteLeaseGuard detects remote ahead and split-brain divergence on real bare remote", () => {
    const bare = makeTempDir("ef-bare-");
    git(bare, ["init", "--bare"]);

    const local = makeTempDir("ef-local-");
    git(local, ["init", "-b", "harness/integration"]);
    fs.writeFileSync(path.join(local, "a.txt"), "1\n", "utf8");
    git(local, ["add", "a.txt"]);
    git(local, ["commit", "-m", "c1"]);
    git(local, ["remote", "add", "origin", bare]);
    git(local, ["push", "-u", "origin", "harness/integration"]);
    const c1 = git(local, ["rev-parse", "HEAD"]);

    const peer = makeTempDir("ef-peer-");
    git(peer, ["clone", "--branch", "harness/integration", bare, "."]);
    fs.writeFileSync(path.join(peer, "b.txt"), "2\n", "utf8");
    git(peer, ["add", "b.txt"]);
    git(peer, ["commit", "-m", "c2 peer"]);
    git(peer, ["push", "origin", "harness/integration"]);

    const guard = new RemoteLeaseGuard({ repoPath: local, ownerId: "local-1" });
    const aheadRes = guard.checkAndAcquire(c1);
    expect(aheadRes.status).toBe("remote_ahead_resume_needed");
    expect(aheadRes.missingUpstreamCommits.length).toBe(1);

    fs.writeFileSync(path.join(local, "c.txt"), "3\n", "utf8");
    git(local, ["add", "c.txt"]);
    git(local, ["commit", "-m", "c2 local"]);
    const localC2 = git(local, ["rev-parse", "HEAD"]);

    const divergedRes = guard.checkAndAcquire(localC2);
    expect(divergedRes.status).toBe("diverged_split_brain");
    expect(divergedRes.reconciliationPlan?.suggestedStrategy).toBe("reconcile_merge_commit");
  });

  it("Phase9Certifier executes real CLI launch and gates ZeroStashLandingExecutor", async () => {
    const repo = makeTempDir("ef-p9-");
    git(repo, ["init", "-b", "main"]);
    fs.writeFileSync(path.join(repo, "cli.mjs"), "console.log('phase9-ok');\n", "utf8");
    git(repo, ["add", "cli.mjs"]);
    git(repo, ["commit", "-m", "init"]);
    const headSha = git(repo, ["rev-parse", "HEAD"]);

    git(repo, ["checkout", "-b", "harness/integration"]);
    fs.writeFileSync(path.join(repo, "feature.txt"), "done\n", "utf8");
    git(repo, ["add", "feature.txt"]);
    git(repo, ["commit", "-m", "feat"]);
    git(repo, ["checkout", "main"]);

    const certifier = new Phase9Certifier();
    const receipt = await certifier.certify({
      runId: "run-1",
      projectKind: "cli_tool",
      repoRoot: repo,
      verifiedHeadSha: headSha,
      launchCommand: { command: process.execPath, args: ["cli.mjs"] },
      openFindings: 0,
      pendingPatches: 0,
      incompleteTasks: 0,
    });

    expect(receipt.productExecuted).toBe(true);
    expect(receipt.workingTreeClean).toBe(true);
    expect(isCertificationReadyToLand(receipt).ok).toBe(true);

    const executor = new ZeroStashLandingExecutor();
    const rejected = await executor.execute({
      repoPath: repo,
      targetBranch: "main",
      requirePhase9Certification: true,
      certificationReceipt: { ...receipt, productExecuted: false },
    });
    expect(rejected.ok).toBe(false);
    expect(rejected.reason).toContain("product_not_executed");

    const landed = await executor.execute({
      repoPath: repo,
      targetBranch: "main",
      requirePhase9Certification: true,
      certificationReceipt: receipt,
    });
    expect(landed.ok).toBe(true);
    expect(fs.existsSync(path.join(repo, "feature.txt"))).toBe(true);
  });
});
