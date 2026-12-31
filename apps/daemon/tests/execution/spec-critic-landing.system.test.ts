// covers: AREA-AUDIT — the spec critic runs before a feature lands: one repair, then it lands; it never blocks by failing
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { BuildCoordinator, type BuildTaskExecutor } from "../../src/execution/build-coordinator.js";
import { cutDiff, proven, specGate } from "../../src/execution/spec-critic-landing.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { ApprovalGateStore } from "../../src/pipeline/approval-gate.js";
import { PipelineOrchestrator } from "../../src/pipeline/pipeline-orchestrator.js";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";
import { assertNothingOpenIn, tempProfile } from "../bootstrap/support.js";
import { hashOf, seedMultiFeatureProject } from "./execution-test-helpers.js";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

const BAD = "export function alpha(value: string): string {\n  const paid = 'card';\n  return `alpha:${value}`;\n}\n";
const GOOD = "export function alpha(value: string): string {\n  return `alpha:${value}`;\n}\n";
const finding = (more: object = {}) => ({ recordId: "DEC-CASH", severity: "blocker", filePath: "src/alpha.ts", summary: "takes card payments", evidence: "const paid = 'card';", ...more });

async function build(critic: () => string) {
  const profileDir = tempProfile("ef-spec-prof-");
  const workspaceDir = tempProfile("ef-spec-ws-");
  const opened = openHarnessDatabases(globalDatabasePath(profileDir), stateDatabasePath(profileDir), "test");
  const manager = new ProjectRuntimeManager({ profileDir, broker: opened.broker });
  cleanups.push(() => {
    manager.close();
    opened.broker.close();
    opened.project.close();
    opened.telemetry.close();
    opened.readers.closeAll();
    assertNothingOpenIn(profileDir, workspaceDir);
    for (const dir of [profileDir, workspaceDir]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const runtime = await manager.createProject({ workspaceDir, title: "Spec" });
  new ApprovalGateStore(runtime.stateDb).approveStart({ explicitStartBuildClick: true });
  seedMultiFeatureProject(runtime.stateDb, [
    {
      featureId: "feat-alpha",
      taskId: "task-alpha",
      title: "Add alpha",
      writeScope: ["src/alpha.ts", "src/index.ts"],
      check: { checkId: "check-alpha", entryPoint: "src/alpha.ts", exportName: "alpha", input: "x", expected: "alpha:x" },
    },
  ]);
  const changeSet = (runtime.stateDb.writer.prepare("SELECT id, rev FROM change_sets LIMIT 1").get([]) as { id: string; rev: number });
  runtime.stateDb.writer
    .prepare(
      `INSERT INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
       VALUES ('DEC-CASH', 'decision', 1, ?, 'Cash only', 'No card payments.', ?, 'active', ?, ?, ?)`,
    )
    .run([hashOf("cash"), JSON.stringify({ basis: "explicit" }), changeSet.id, changeSet.rev, changeSet.rev]);
  runtime.stateDb.setMeta("sandbox_run_unsandboxed", "true");

  const handoffs: string[] = [];
  const taskExecutor: BuildTaskExecutor = async ({ taskId, worktreePath, brief }) => {
    handoffs.push(taskId);
    fs.mkdirSync(path.join(worktreePath, "src"), { recursive: true });
    if (taskId.startsWith("spec:")) {
      expect(brief).toContain("Cash only");
      fs.writeFileSync(path.join(worktreePath, "src", "alpha.ts"), GOOD);
      return;
    }
    fs.writeFileSync(path.join(worktreePath, "src", "alpha.ts"), BAD);
    fs.writeFileSync(path.join(worktreePath, "src", "index.ts"), 'import { alpha } from "./alpha.js";\nexport const app = alpha("a");\n');
  };
  const asked: string[] = [];
  const reviewer = {
    complete: async (request: { prompt: string }) => {
      if (!request.prompt.includes("Feature Diff (bounded)")) return { text: "{}" };
      asked.push(request.prompt);
      return { text: critic() };
    },
  };
  const gateway = createModelGateway({ projectId: runtime.projectId, overrideAdapters: { discoveryStrongerReviewer: reviewer as never } });
  const coordinator = new BuildCoordinator({
    projectRuntime: manager,
    modelGateway: gateway,
    pipelineOrchestrator: new PipelineOrchestrator({ projectRuntime: manager, modelGateway: gateway }),
    profileDir,
    getBroker: () => opened.broker,
    openCodeBinaryPath: "no-such-opencode-binary",
  });
  const events: { type: string; payload: Record<string, unknown> }[] = [];
  const emit = coordinator.emit.bind(coordinator);
  coordinator.emit = (batch) => {
    events.push(...(batch as typeof events));
    emit(batch);
  };
  const result = await coordinator.startBuild(runtime, { skipPhase0: true, maxRetriesPerTask: 0, taskExecutor });
  const landed = () => execFileSync("git", ["-C", workspaceDir, "show", "harness/integration:src/alpha.ts"], { encoding: "utf8" });
  const notes = () =>
    runtime.stateDb.writer.prepare("SELECT subject FROM inbox_items WHERE kind = 'fyi' AND id LIKE 'inbox-spec-%'").all([]) as { subject: string }[];
  return { result, events, handoffs, asked, landed, notes };
}

describe("spec critic at landing", () => {
  it("gives a cited blocker one repair, then lands the fixed feature", async () => {
    let call = 0;
    const built = await build(() => JSON.stringify({ violations: (call += 1) === 1 ? [finding()] : [] }));
    expect(built.result.status).toBe("completed");
    expect(built.handoffs).toEqual(["task-alpha", "spec:feat-alpha"]);
    // Once per diff: the first one, and the repaired one.
    expect(built.asked).toHaveLength(2);
    expect(built.landed().replaceAll("\r", "")).toBe(GOOD);
    expect(built.events.find((event) => event.type === "build.feature_refused")?.payload).toMatchObject({
      featureId: "feat-alpha",
      reason: "spec_critic",
      findings: [{ recordId: "DEC-CASH", title: "Cash only", filePath: "src/alpha.ts" }],
    });
    expect(built.notes()).toEqual([]);
  });

  it("lands after the one repair even when the critic still objects, and keeps the finding", async () => {
    const built = await build(() => JSON.stringify({ violations: [finding({ evidence: "export function alpha" }), finding({ severity: "warning", summary: "wording" })] }));
    expect(built.result.status).toBe("completed");
    expect(built.handoffs.filter((id) => id.startsWith("spec:"))).toHaveLength(1);
    expect(built.notes().map((note) => note.subject).join("\n")).toContain("was added although it does not follow");
  });

  it("does not block when the critic cannot answer", async () => {
    const built = await build(() => "I could not decide.");
    expect(built.result.status).toBe("completed");
    expect(built.handoffs).toEqual(["task-alpha"]);
    expect(built.events.some((event) => event.payload?.reason === "spec_not_checked")).toBe(true);
    expect(built.landed()).toContain("card");
  });
});

describe("what the critic is shown and believed about", () => {
  const diff = cutDiff(
    new Map([
      ["docs/a.md", "diff --git a/docs/a.md b/docs/a.md\n+words\n"],
      ["pnpm-lock.yaml", "+lock\n"],
      [".ef-harness/x.json", "+x\n"],
      ["src/big.ts", `diff --git a/src/big.ts b/src/big.ts\n+${"x".repeat(30_000)}\n`],
      ["src/a.ts", "diff --git a/src/a.ts b/src/a.ts\n+const paid =\n+  'card';\n"],
    ]),
  );

  it("puts source first, cuts on file boundaries, names what is left out and skips generated files", () => {
    expect(diff.files).toEqual(["docs/a.md", "src/big.ts", "src/a.ts"]);
    expect(diff.text.indexOf("src/a.ts b/")).toBeLessThan(diff.text.indexOf("docs/a.md b/"));
    expect(diff.text).toContain("Not shown for length (1 files): src/big.ts");
    expect(diff.text).not.toContain("lock");
    expect(diff.text.length).toBeLessThanOrEqual(24_000);
  });

  it("drops invented evidence and files the feature did not change", () => {
    const violations = [
      finding({ filePath: "src/a.ts", evidence: "const paid = 'card';" }),
      finding({ filePath: "src/a.ts", evidence: "stripe.charges.create()" }),
      finding({ filePath: "src/other.ts", evidence: "const paid =" }),
    ] as never;
    expect(proven(violations, diff)).toHaveLength(1);
  });
});

describe("the critic's verdict", () => {
  it("is asked for once per diff, however many landing passes there are, and not at all with nothing to check against", async () => {
    const dir = tempProfile("ef-spec-cache-");
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@local.invalid", ...args], { encoding: "utf8" }).trim();
    git("init", "-q", "-b", "harness/integration");
    git("commit", "-qm", "start", "--allow-empty");
    git("checkout", "-qb", "harness/f/F");
    fs.writeFileSync(path.join(dir, "a.ts"), "export const paid = 'card';\n");
    git("add", "-A");
    git("commit", "-qm", "feature");
    const state = tempProfile("ef-spec-state-");
    const opened = openHarnessDatabases(globalDatabasePath(state), stateDatabasePath(state), "test");
    cleanups.push(() => {
      opened.broker.close();
      opened.project.close();
      opened.telemetry.close();
      opened.readers.closeAll();
      assertNothingOpenIn(dir, state);
      for (const folder of [dir, state]) fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
    });
    let calls = 0;
    const self = {
      opts: {
        modelGateway: {
          adapterForRole: () => ({
            completeTurn: async () => ((calls += 1), { text: "", parsed: { violations: [finding({ severity: "warning", filePath: "a.ts", evidence: "paid = 'card'" })] } }),
          }),
        },
      },
      emit: () => undefined,
      now: () => 1,
      stopSignal: () => new AbortController().signal,
      checkProjectSpendCap: () => ({ allowed: true }),
      checkGlobalDailySpendCap: () => ({ allowed: true }),
    };
    const workspace = { repo: dir, head: (ref: string) => git("rev-parse", ref) };
    const request = { snapshot: { checks: [] } };
    const gate = () => specGate(self as never, { stateDb: opened.project } as never, workspace as never, "F", [], [], request as never);

    expect(await gate()).toBe(request);
    expect(calls).toBe(0);

    opened.project.writer.prepare("INSERT INTO change_sets(id, rev, origin, author, created_at, summary) VALUES ('cs', 1, 'planner', 'planner', 1, 's')").run([]);
    opened.project.writer
      .prepare(
        `INSERT INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
         VALUES ('DEC-CASH', 'decision', 1, 'h', 'Cash only', 'No card payments.', '{"basis":"explicit"}', 'active', 'cs', 1, 1)`,
      )
      .run([]);
    expect(await gate()).toBe(request);
    expect(await gate()).toBe(request);
    expect(calls).toBe(1);
  });
});
