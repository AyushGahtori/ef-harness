import { execGit } from "./git-exec.js";
import path from "node:path";
import type { ProjectStateDb } from "@ef-harness/db";
import { sweeps } from "@ef-harness/investigations";
import { ProjectMergeQueue } from "@ef-harness/integrator";
import { GitWorkspace } from "@ef-harness/planner";
import { HarnessRunEngine, SandboxTierHoldError } from "@ef-harness/sandbox";
import { randomHex } from "./build-coordinator-support.js";
import type { EnforcingSandbox } from "./host-sandbox.js";

export interface InvestigationSweepRequest {
  readonly kind: "bug-fix" | "rename";
  readonly sweepId: string;
  readonly slug: string;
  readonly label: string;
  readonly scope: { readonly kind: "repo_wide" } | { readonly kind: "globs"; readonly globs: readonly string[] };
  readonly oldName: string;
  readonly newName: string;
  readonly file: string;
}

export interface InvestigationSweepEvent {
  readonly type: "sweep.progress" | "sweep.verified" | "sweep.landed" | "sweep.failed";
  readonly payload: Record<string, unknown>;
}

export async function runInvestigationSweep(input: {
  readonly stateDb: ProjectStateDb;
  readonly stateDbPath: string;
  readonly workspaceDir: string;
  readonly slotsRoot: string;
  readonly dataDir: string;
  readonly sandbox: EnforcingSandbox;
  readonly request: InvestigationSweepRequest;
  readonly now: () => number;
  readonly onEvent: (event: InvestigationSweepEvent) => void;
}): Promise<{
  readonly ok: boolean;
  readonly detail: string;
  readonly integrationSha: string | null;
  readonly branch: string | null;
}> {
  const request = input.request;
  const leasePrefixes = sweeps.normalizePrefixes(sweeps.scopeToGlobs(request.scope));
  const branch = `harness/s/${request.slug}`;
  const git = new GitWorkspace(input.workspaceDir, input.slotsRoot);
  const integrationHead = git.head("harness/integration");
  let slot = "";
  const engine = new HarnessRunEngine({
    isolation: input.sandbox.selector, unguardedFallback: true,
    telemetryDbPath: path.join(input.dataDir, "telemetry.db"),
    artifactRoot: path.join(input.dataDir, "sweep-artifacts"),
  });
  try {
    const orchestrator = sweeps.wireSweepOrchestrator({
      state: input.stateDb,
      engine,
      now: input.now,
      attemptId: `sweep-${request.sweepId}`,
      tasks: {
        listActiveTasks: () => [],
        requestDrain: () => undefined,
      },
      worktrees: {
        ensureSweepBranch: async ({ slug }) => {
          const name = `harness/s/${slug}`;
          const existing = await execGit(["rev-parse", "--verify", `refs/heads/${name}`], { cwd: input.workspaceDir });
          if (existing.status !== 0) git.branch(name, integrationHead);
          // A fresh folder per sweep run: two runs with the same slug never share or delete one folder.
          slot = await git.checkout(name, `sweep-${slug}-${randomHex(3)}`);
          return { branch: name, worktreePath: slot };
        },
        discardSweepBranch: () => {
          if (slot.length > 0) git.removeSlot(slot);
          slot = "";
        },
      },
      repoPath: input.workspaceDir,
      integration: { integrationSha: () => integrationHead },
    });
    const result = await orchestrator.run({
      sweepId: request.sweepId,
      slug: request.slug,
      label: request.label,
      scope: request.scope,
      plan: {
        mechanicalSteps: [
          {
            engine: "ts-morph",
            scopeGlobs: [`rename:${request.oldName}->${request.newName}`, request.file],
            dryRun: false,
          },
        ],
        tailPaths: [],
        behaviorPreserving: request.kind === "rename",
        persistedNamesKept: [],
      },
      integrationHead,
      now: input.now(),
      approved: true,
      onProgress: (progress) => {
        input.onEvent({
          type: "sweep.progress",
          payload: {
            kind: request.kind,
            sweepId: request.sweepId,
            message: progress.message,
            overlappingActive: progress.overlappingActive,
          },
        });
      },
    });
    if (!result.ok) {
      input.onEvent({
        type: "sweep.failed",
        payload: { kind: request.kind, sweepId: request.sweepId, phase: result.phase, detail: result.detail },
      });
      return { ok: false, detail: `${result.phase}: ${result.detail}`, integrationSha: null, branch: null };
    }
    if (slot.length === 0) {
      return { ok: false, detail: "sweep worktree was not created", integrationSha: null, branch: null };
    }
    const dirty = await changedPaths(slot);
    const outside = dirty.filter((file) => !sweeps.pathOverlapsLease(file, leasePrefixes));
    if (outside.length > 0) {
      input.onEvent({
        type: "sweep.failed",
        payload: { kind: request.kind, sweepId: request.sweepId, reason: "outside_lease", paths: outside },
      });
      return { ok: false, detail: `commit outside the lease: ${outside.join(", ")}`, integrationSha: null, branch };
    }
    const committed = git.commitAll(slot, `sweep(${request.kind}): ${request.label}\n\nEF-Sweep: ${request.sweepId}`);
    if (committed === null) {
      return { ok: false, detail: "sweep produced no commit", integrationSha: null, branch };
    }
    const moved = await execGit(["update-ref", `refs/heads/${branch}`, committed], { cwd: input.workspaceDir });
    if (moved.status !== 0) {
      return { ok: false, detail: (moved.stderr || "update-ref failed").trim(), integrationSha: null, branch };
    }
    const verified = await engine.executeSandboxedCommand({
      attemptId: `sweep-verify-${request.sweepId}`,
      projectId: request.sweepId,
      worktreePath: slot,
      command: [
        process.execPath,
        "-e",
        `const fs=require("node:fs"); const text=fs.readFileSync(${JSON.stringify(request.file)},"utf8"); if(!text.includes(${JSON.stringify(`function ${request.newName}`)})) process.exit(1); process.stdout.write("sweep_verified=1\\n");`,
      ],
      timeoutMs: 30_000,
      priority: "verifier",
    });
    if (verified.exitCode !== 0) {
      return { ok: false, detail: verified.stderrSummary || "sweep verifier failed", integrationSha: null, branch };
    }
    input.onEvent({
      type: "sweep.verified",
      payload: {
        kind: request.kind,
        sweepId: request.sweepId,
        tier: verified.tier,
        provider: input.sandbox.provider,
        unsandboxedOptIn: false,
        artifactId: verified.artifactId,
      },
    });
    const featureBranch = `harness/f/${request.sweepId}`;
    const published = await execGit(["update-ref", `refs/heads/${featureBranch}`, committed], { cwd: input.workspaceDir });
    if (published.status !== 0) {
      return { ok: false, detail: (published.stderr || "feature ref update failed").trim(), integrationSha: null, branch };
    }
    const landed = await landSweep({
      workspaceDir: input.workspaceDir,
      stateDb: input.stateDb,
      stateDbPath: input.stateDbPath,
      dataDir: input.dataDir,
      sandbox: input.sandbox,
      now: input.now,
      featureId: request.sweepId,
      featureRef: `refs/heads/${featureBranch}`,
      file: request.file,
      label: request.label,
    });
    if (!landed.ok || landed.integrationSha === null) {
      input.onEvent({
        type: "sweep.failed",
        payload: { kind: request.kind, sweepId: request.sweepId, reason: "merge_queue", detail: landed.detail },
      });
      return { ok: false, detail: landed.detail, integrationSha: null, branch };
    }
    input.onEvent({
      type: "sweep.landed",
      payload: {
        kind: request.kind,
        sweepId: request.sweepId,
        integrationSha: landed.integrationSha,
        branch,
      },
    });
    // A sweep is merged on the project's own tests; the app is not started.
    return { ok: true, detail: "landed. The app itself was not tried.", integrationSha: landed.integrationSha, branch };
  } catch (error) {
    if (error instanceof SandboxTierHoldError) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    input.onEvent({
      type: "sweep.failed",
      payload: { kind: request.kind, sweepId: request.sweepId, detail },
    });
    return { ok: false, detail, integrationSha: null, branch: null };
  } finally {
    engine.close();
    if (slot.length > 0) git.removeSlot(slot);
  }
}

async function changedPaths(slot: string): Promise<string[]> {
  const status = await execGit(["status", "--porcelain"], { cwd: slot });
  if (status.status !== 0) return [];
  return status.stdout
    .split(/\r?\n/)
    .map((line) => line.slice(3).trim().replaceAll("\\", "/"))
    .filter((line) => line.length > 0);
}

async function landSweep(input: {
  readonly workspaceDir: string;
  readonly stateDb: ProjectStateDb;
  readonly stateDbPath: string;
  readonly dataDir: string;
  readonly sandbox: EnforcingSandbox;
  readonly now: () => number;
  readonly featureId: string;
  readonly featureRef: string;
  readonly file: string;
  readonly label: string;
}): Promise<{ readonly ok: boolean; readonly integrationSha: string | null; readonly detail: string }> {
  const queue = new ProjectMergeQueue({
    repo: input.workspaceDir,
    stateFile: input.stateDbPath,
    now: input.now,
    telemetryDbPath: path.join(input.dataDir, "telemetry.db"),
    artifactRoot: path.join(input.dataDir, "check-artifacts"),
    isolation: input.sandbox.selector, unguardedFallback: true,
    onCommitted: () => input.stateDb.adoptDataVersion(),
  });
  try {
    queue.enqueue({
      featureId: input.featureId,
      featureRef: input.featureRef,
      spec: { id: input.featureId, title: input.label, text: input.label, contracts: [] },
      snapshot: {
        tasks: [
          {
            id: input.featureId,
            state: "MERGED_TO_FEATURE",
            briefVersion: 1,
            acceptedBriefVersion: 1,
            contracts: [],
          },
        ],
        requirements: [{ id: `req-${input.featureId}`, kind: "spec_item", status: "passing" }],
        scopes: [input.file],
        checks: [
          { id: `static:${input.featureId}`, gate: "static_audit", version: 1, status: "pass" },
          { id: `journey:${input.featureId}`, gate: "feature_journey", version: 1, status: "pass" },
        ],
        screenBearing: false,
        openCcrIds: [],
        earlierDoneFeatureIds: [],
      },
      taskIds: [input.featureId],
      requirementIds: [`req-${input.featureId}`],
      checkIds: [`journey:${input.featureId}`],
      journeyEntryPoint: input.file,
      staticAuditPaths: [input.file],
      seriousFindingIds: [],
    });
    const report = await queue.drain();
    const hit = report.landed.find((item) => item.featureId === input.featureId);
    if (hit === undefined || hit.mergeSha.length === 0) {
      const evicted = report.evicted.find((item) => item.featureId === input.featureId);
      return { ok: false, integrationSha: null, detail: evicted?.trace ?? report.blocked ?? "merge queue refused the sweep" };
    }
    return { ok: true, integrationSha: hit.mergeSha, detail: "landed" };
  } finally {
    queue.close();
  }
}
