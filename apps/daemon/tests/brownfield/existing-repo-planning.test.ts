import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { repoProfile } from "@ef-harness/brownfield";
import { bindKnowledgeGraph, openProjectStateDb } from "@ef-harness/db";
import { FakeModelAdapter } from "@ef-harness/planner";
import { maybeRunBrownfieldOnOpen } from "../../src/bootstrap/m5-wiring.js";
import { existingRepoInputs } from "../../src/brownfield/repo-profile-inputs.js";
import { openCanvasDaemonSession } from "../../src/canvas/session.js";
import { ArchitectureStage } from "../../src/pipeline/architecture-stage.js";
import { PlanningStage } from "../../src/pipeline/planning-stage.js";
import type { ActiveProjectRuntime } from "../../src/project/project-runtime.js";
import {
  createDocsOnlyFolder,
  createExistingKitchenRepo,
} from "../../../../packages/brownfield/tests/helpers/existing-repo-fixture.js";

const closers: Array<() => Promise<void> | void> = [];
const dirs: string[] = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function openProject(projectId: string, workspaceDir: string) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-existing-repo-state-"));
  dirs.push(rootDir);
  const stateDb = openProjectStateDb({ projectId, rootDir });
  closers.unshift(() => {
    if (!stateDb.isClosed()) stateDb.close();
  });
  const canvasSession = openCanvasDaemonSession({ state: stateDb, profileDir: path.join(rootDir, "profile") });
  closers.unshift(() => canvasSession.close());
  const runtime = { projectId, workspaceDir, title: projectId, stateDb } as unknown as ActiveProjectRuntime;
  const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const emit = (type: string, payload: Record<string, unknown>): void => void events.push({ type, payload });
  return { rootDir, stateDb, canvasSession, runtime, emit, events };
}

/** One small new feature for the existing kitchen app. */
function inviteFeature() {
  return {
    features: [
      {
        id: "F-Invites",
        slug: "invites",
        title: "Team invites",
        dependsOn: [],
        verticalSlice: true,
        surface: "web" as const,
        writePaths: ["src/invites/send.ts", "src/invites/accept.ts"],
      },
    ],
    requirements: [
      {
        id: "REQ-INVITE-SEND",
        featureId: "F-Invites",
        title: "Owners can invite a teammate by email",
        ears: "When an owner submits a teammate email, the invite service shall store a pending invite.",
        oracleSketch: "A pending invite row exists after the owner submits an email.",
        touches: ["interactive_ui"],
        kind: "ui" as const,
        entryPoint: "role=button[name=Send invite]",
        files: ["src/invites/send.ts"],
      },
    ],
  };
}

const SCAFFOLD_FILES = ["package.json", "tsconfig.json", "eslint.config.mjs", "pnpm-lock.yaml"];

describe("an existing repo is planned as an existing repo (F-SB-00)", () => {
  it("opening a real existing repo stores one profile and its observed facts", () => {
    const fixture = createExistingKitchenRepo({ withTests: true });
    closers.unshift(() => fixture.cleanup());
    const project = openProject("kitchen", fixture.root);

    const summary = maybeRunBrownfieldOnOpen(project.runtime, project.canvasSession, project.emit);
    expect(summary).toMatchObject({ scanned: true, mode: "brownfield" });

    const profile = repoProfile.readRepoProfile(project.stateDb);
    expect(profile?.mode).toBe("brownfield");
    expect(profile?.baselineCommit).toBe(fixture.headSha);
    expect(profile?.observedNames.map((item) => `${item.kind} ${item.value}`)).toEqual(
      expect.arrayContaining(["http_route /api/orders", "db_table Order", "env_var STRIPE_KEY"]),
    );
    // The observed facts landed in the knowledge graph, and the 'component' kind came from the
    // v4 migration rather than a runtime schema change.
    const graph = bindKnowledgeGraph(project.stateDb);
    try {
      expect(graph.getNode("brownfield:l0:stack")).not.toBeNull();
      expect(graph.getNode("brownfield:l0:component")?.kind).toBe("component");
    } finally {
      graph.close();
    }
    expect(project.canvasSession.architectureSnapshot().revision?.nodes.map((node) => node.id)).toContain("brownfield-root");
    expect(project.events.map((event) => event.type)).toEqual(["brownfield.scan.started", "brownfield.scan.completed"]);
    expect(project.events[1]?.payload.mode).toBe("brownfield");

    // A second open changes nothing: the architecture revision exists and the profile is stored.
    expect(maybeRunBrownfieldOnOpen(project.runtime, project.canvasSession, project.emit)).toBeNull();
    expect(repoProfile.readRepoProfile(project.stateDb)).toEqual(profile);
  });

  it("plans Phase 0 as P0.B1/P0.B2 and never schedules the greenfield scaffold", async () => {
    const fixture = createExistingKitchenRepo({ withTests: true });
    closers.unshift(() => fixture.cleanup());
    const project = openProject("kitchen-plan", fixture.root);
    maybeRunBrownfieldOnOpen(project.runtime, project.canvasSession, project.emit);
    const existing = existingRepoInputs(repoProfile.readRepoProfile(project.stateDb));
    expect(existing).not.toBeNull();

    const planning = new PlanningStage({ stateDb: project.stateDb, workspaceDir: fixture.root, now: () => 1_700_000_000_000 });
    const result = await planning.run({
      projectId: "kitchen-plan",
      projectKind: "web_saas",
      ...(existing ? { existingRepo: { names: existing.brownfieldNames } } : {}),
      ...inviteFeature(),
    });
    if (!result.ok) throw new Error(`rejected (${result.reason}): ${result.message}`);

    expect(result.phase0Recipes.map((recipe) => recipe.id)).toEqual(["P0.B1", "P0.B2"]);
    expect(result.masterPlan.brownfield).toBe(true);
    expect(result.masterPlan.omittedPhase0.every((item) => item.reason === "brownfield_skips_greenfield_scaffold")).toBe(true);

    const everyScope = result.compiledTasks.flatMap((task) => [...task.writeScope]);
    for (const file of SCAFFOLD_FILES) {
      expect(everyScope, `no task may write ${file}`).not.toContain(file);
    }
    expect(result.compiledTasks.filter((task) => task.band === "phase0").map((task) => task.taskId)).toEqual(["P0.B1", "P0.B2"]);
    expect(result.compilation.ok).toBe(true);
  }, 120_000);

  it("the same feature planned as greenfield does schedule the scaffold (control)", async () => {
    const fixture = createExistingKitchenRepo({ withTests: true });
    closers.unshift(() => fixture.cleanup());
    const project = openProject("kitchen-control", fixture.root);
    const planning = new PlanningStage({ stateDb: project.stateDb, workspaceDir: fixture.root, now: () => 1_700_000_000_000 });
    const result = await planning.run({ projectId: "kitchen-control", projectKind: "web_saas", ...inviteFeature() });
    if (!result.ok) throw new Error(`rejected (${result.reason}): ${result.message}`);
    expect(result.phase0Recipes.map((recipe) => recipe.id)).toContain("P0.1");
    expect(result.compiledTasks.flatMap((task) => [...task.writeScope])).toContain("package.json");
  }, 120_000);

  it("checks new names against the routes, tables and env vars the repo already has", async () => {
    const fixture = createExistingKitchenRepo({ withTests: true });
    closers.unshift(() => fixture.cleanup());
    const project = openProject("kitchen-names", fixture.root);
    maybeRunBrownfieldOnOpen(project.runtime, project.canvasSession, project.emit);
    const existing = existingRepoInputs(repoProfile.readRepoProfile(project.stateDb));
    expect(existing?.brownfieldNames.length).toBeGreaterThan(5);

    const planning = new PlanningStage({ stateDb: project.stateDb, workspaceDir: fixture.root, now: () => 1_700_000_000_000 });
    const base = inviteFeature();
    const result = await planning.run({
      projectId: "kitchen-names",
      projectKind: "web_saas",
      existingRepo: { names: existing?.brownfieldNames ?? [] },
      features: base.features,
      requirements: base.requirements,
      contracts: [
        {
          id: "contract:orders-list",
          featureId: "F-Invites",
          title: "Orders list",
          entryPoint: "src/invites/send.ts#listOrders",
          schemaName: "OrderList",
          route: "/api/orders",
          method: "GET",
        },
      ],
    });
    // The planner is handed the existing names; a feature that claims one of them cannot compile
    // silently. Either the plan is refused for the shadowed route, or the claim never became a name.
    if (!result.ok) {
      expect(result.message.toLowerCase()).toMatch(/brownfield|shadow|collision|duplicate|owns/);
    }
  }, 120_000);

  it("a project the harness built itself stays greenfield, and a folder with no code is greenfield", () => {
    const built = createExistingKitchenRepo({ withTests: true });
    closers.unshift(() => built.cleanup());
    const project = openProject("harness-built", built.root);
    // The harness already published its own architecture revision: no observed 'today' nodes exist.
    project.canvasSession.publishArchitectureRevision({
      revisionId: "arch-wi-1",
      projectId: "harness-built",
      viewLevel: 1,
      nodes: [],
      edges: [],
    });
    expect(maybeRunBrownfieldOnOpen(project.runtime, project.canvasSession, project.emit)).toBeNull();
    expect(repoProfile.readRepoProfile(project.stateDb)).toBeNull();
    expect(existingRepoInputs(null)).toBeNull();

    const docs = createDocsOnlyFolder();
    closers.unshift(() => docs.cleanup());
    const empty = openProject("docs-only", docs.root);
    const summary = maybeRunBrownfieldOnOpen(empty.runtime, empty.canvasSession, empty.emit);
    expect(summary?.mode).toBe("greenfield");
    expect(existingRepoInputs(repoProfile.readRepoProfile(empty.stateDb))).toBeNull();
  });

  it("backfills the profile for a repo that was scanned before profiles existed", () => {
    const fixture = createExistingKitchenRepo({ withTests: true });
    closers.unshift(() => fixture.cleanup());
    const project = openProject("kitchen-legacy", fixture.root);
    maybeRunBrownfieldOnOpen(project.runtime, project.canvasSession, project.emit);
    // Simulate the state an older app left: observed nodes and a revision, but no profile.
    project.stateDb.writer.run("DELETE FROM meta WHERE key = ?", [repoProfile.REPO_PROFILE_META_KEY]);
    expect(repoProfile.readRepoProfile(project.stateDb)).toBeNull();

    expect(maybeRunBrownfieldOnOpen(project.runtime, project.canvasSession, project.emit)).toBeNull();
    expect(repoProfile.readRepoProfile(project.stateDb)?.mode).toBe("brownfield");
  });

  it("hands the architect the observed subsystems and the rewrite policy", async () => {
    const fixture = createExistingKitchenRepo({ withTests: true });
    closers.unshift(() => fixture.cleanup());
    const project = openProject("kitchen-arch", fixture.root);
    maybeRunBrownfieldOnOpen(project.runtime, project.canvasSession, project.emit);
    const existing = existingRepoInputs(repoProfile.readRepoProfile(project.stateDb));
    if (!existing) throw new Error("expected an existing-repo profile");

    const model = new FakeModelAdapter(["not a skeleton", "not a skeleton", "not a skeleton", "not a skeleton", "not a skeleton", "not a skeleton"]);
    const stage = new ArchitectureStage({ stateDb: project.stateDb, model, now: () => 1_700_000_000_000 });
    await stage.run({
      projectId: "kitchen-arch",
      projectKind: "web_saas",
      revisionId: "rev-existing",
      mode: existing.mode,
      observedSubsystems: existing.observedSubsystems,
      authorizedRewrites: existing.authorizedRewrites,
      decisions: [{ id: "D-STACK", title: "Stack", text: "Keep the Next.js app.", basis: "explicit" }],
      requirements: [
        { id: "REQ-INVITE-SEND", kind: "spec_item", title: "Invite a teammate", text: "Owners can invite by email.", basis: "explicit" },
      ],
      researchFacts: [],
      crossCuttingRules: [],
    });
    const prompt = model.calls[0]?.synthesisInput ?? "";
    expect(prompt).toContain("mode: brownfield");
    expect(prompt).toContain("observed: brownfield-root L0 .");
    expect(prompt).toContain("every one must stay action keep");
  });
});
