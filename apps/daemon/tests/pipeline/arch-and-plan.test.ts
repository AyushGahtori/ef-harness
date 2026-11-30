import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { bindKnowledgeGraph, openProjectStateDb } from "@ef-harness/db";
import {
  ArchitectureStore,
  DeterministicArchConsistencyGate,
  FakeModelAdapter,
  MasterPlanStore,
  openArchitectureStore,
  type SystemSkeleton,
} from "@ef-harness/planner";
import {
  dispatchCanvasDaemon,
  openCanvasDaemonSession,
} from "../../src/canvas/session.js";
import { ArchitectureStage } from "../../src/pipeline/architecture-stage.js";
import { DEFAULT_MAX_LEAF_TASKS_PER_FEATURE, PlanningStage } from "../../src/pipeline/planning-stage.js";

const closers: Array<() => Promise<void> | void> = [];
const dirs: string[] = [];

afterEach(async () => {
  for (const close of closers.splice(0)) {
    await close();
  }
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

function createHorseTinderSkeleton(overrides: {
  readonly omitRequirements?: readonly string[];
  readonly cyclic?: boolean;
} = {}): SystemSkeleton {
  const omitted = new Set(overrides.omitRequirements ?? []);
  const keep = (ids: readonly string[]) => ids.filter((id) => !omitted.has(id));
  return {
    components: [
      {
        id: "component:web-ui",
        name: "web-ui",
        boundary: "Mobile-first Horse Tinder React swipe and profile interface.",
        action: "keep",
      },
      {
        id: "component:local-store",
        name: "local-store",
        boundary: "Browser localStorage persistence for Buttercup, Duke, swipes, and matches.",
        action: "keep",
      },
    ],
    entities: [
      {
        id: "entity:HorseProfile",
        table: "horse_profiles",
        owner: "F-Profiles",
        fields: [
          { name: "id", type: "text", nullable: false },
          { name: "name", type: "text", nullable: false },
          { name: "breed", type: "text", nullable: false },
        ],
        relations: [],
      },
      {
        id: "entity:SwipeDecision",
        table: "swipe_decisions",
        owner: "F-Swipe",
        fields: [
          { name: "horse_id", type: "text", nullable: false },
          { name: "direction", type: "text", nullable: false },
        ],
        relations: [{ target: "entity:HorseProfile", kind: "references" }],
      },
      {
        id: "entity:HorseMatch",
        table: "horse_matches",
        owner: "F-Matches",
        fields: [
          { name: "match_id", type: "text", nullable: false },
          { name: "horse_id", type: "text", nullable: false },
        ],
        relations: [{ target: "entity:HorseProfile", kind: "references" }],
      },
    ],
    contracts: [
      {
        id: "contract:horse-feed",
        producer: "F-Profiles",
        consumers: ["F-Swipe", "F-Matches"],
        schema: "HorseProfile[] seeded with Buttercup and Duke.",
      },
      {
        id: "contract:swipe-recorded",
        producer: "F-Swipe",
        consumers: ["F-Matches"],
        schema: "{ horseId: string, direction: 'left' | 'right' }",
      },
    ],
    rules: [
      {
        id: "X-UI-01",
        text: "All swipe and profile controls have accessible names and 44px touch targets.",
        scope_predicate: { any: ["interactive_ui"], all: [] },
        check_kind: "keyboard",
      },
    ],
    conventions: [
      "LocalStorage keys are namespaced under horse-tinder.",
      "Swipe gestures also support keyboard and button controls.",
    ],
    env_manifest: [],
    risks: [
      {
        id: "risk:storage-quota",
        text: "Corrupt localStorage payloads fall back cleanly to Buttercup and Duke seed data.",
      },
    ],
    topology: {
      directories: ["src/profiles", "src/swipe", "src/matches", "src/domain"],
      packages: [{ name: "horse-tinder-web", path: ".", runtime: "browser" }],
    },
    stack: [
      { name: "TypeScript", version: "5", boundary: "Application code." },
      { name: "React", version: "19", boundary: "Mobile-first UI." },
    ],
    auth: {
      model: "local-profile",
      tenant: "single-browser",
      session: "LocalStorage session state without remote login.",
      contract_id: "contract:auth-session",
    },
    feature_map: [
      {
        id: "F-Profiles",
        title: "Horse Profiles",
        depends_on: overrides.cyclic ? ["F-Swipe"] : [],
        requirements: keep(["REQ-PROFILES"]),
        owns: ["entity:HorseProfile"],
      },
      {
        id: "F-Swipe",
        title: "Swipe Deck",
        depends_on: ["F-Profiles"],
        requirements: keep(["REQ-SWIPE"]),
        owns: ["entity:SwipeDecision"],
      },
      {
        id: "F-Matches",
        title: "Matches List",
        depends_on: ["F-Swipe"],
        requirements: keep(["REQ-MATCHES"]),
        owns: ["entity:HorseMatch"],
      },
    ],
    seams: [
      {
        id: "seam:profiles-swipe",
        from: "F-Profiles",
        to: "F-Swipe",
        contract_id: "contract:horse-feed",
      },
      {
        id: "seam:swipe-matches",
        from: "F-Swipe",
        to: "F-Matches",
        contract_id: "contract:swipe-recorded",
      },
    ],
    diagrams: [
      {
        id: "diagram:context",
        kind: "context",
        source: "flowchart LR\n  Owner[Horse Owner] --> WebUI[Horse Tinder Web]\n  WebUI --> LocalStore[(LocalStorage)]",
      },
      {
        id: "diagram:data-flow",
        kind: "data_flow",
        source: "flowchart TD\n  Profiles[F-Profiles] --> Swipe[F-Swipe]\n  Swipe --> Matches[F-Matches]",
      },
    ],
    adrs: [
      {
        id: "adr:local-storage",
        title: "Browser LocalStorage Persistence",
        choice: "Persist Buttercup, Duke, and swipe state in window.localStorage.",
        justified_by: ["D-STACK", "RF-LOCAL"],
      },
    ],
    events: [
      { id: "event:horse.matched", name: "horse.matched", owner: "F-Matches" },
    ],
    routes: [
      { kind: "page_route", value: "/", owner: "F-Swipe" },
      { kind: "page_route", value: "/matches", owner: "F-Matches" },
    ],
    error_envelope: "UI boundary catches storage errors and surfaces a reset action.",
    response_convention: "Domain stores return typed { ok, data } results.",
    rewrites: [],
  };
}

function horseTinderStageInputs() {
  return {
    decisions: [
      {
        id: "D-STACK",
        title: "Browser Web App with LocalStorage",
        text: "Simple mobile-first React website opened in a browser using localStorage.",
        basis: "delegated" as const,
      },
    ],
    requirements: [
      {
        id: "REQ-PROFILES",
        kind: "spec_item" as const,
        title: "Seed Buttercup and Duke profiles",
        text: "When the app loads with empty storage, display Buttercup and Duke horse profiles.",
        basis: "explicit" as const,
      },
      {
        id: "REQ-SWIPE",
        kind: "spec_item" as const,
        title: "Swipe left or right on horses",
        text: "When the user taps pass or like on a horse card, record the swipe and advance the deck.",
        basis: "explicit" as const,
      },
      {
        id: "REQ-MATCHES",
        kind: "spec_item" as const,
        title: "View matched horses",
        text: "When a right swipe matches a horse, show it in the Matches view.",
        basis: "explicit" as const,
      },
    ],
    researchFacts: [
      {
        id: "RF-LOCAL",
        title: "LocalStorage quota and JSON safety",
        text: "Guard JSON.parse against malformed storage and seed deterministic initial horses.",
      },
    ],
    crossCuttingRules: [
      {
        id: "X-UI-01",
        text: "All swipe and profile controls have accessible names and 44px touch targets.",
        scope: { any: ["interactive_ui"], all: [] },
        checkKind: "keyboard",
      },
    ],
  };
}

function horseTinderPlanningFeatures() {
  return {
    features: [
      {
        id: "F-Profiles",
        slug: "profiles",
        title: "Horse Profiles",
        dependsOn: [],
        verticalSlice: true,
        surface: "web" as const,
        writePaths: ["src/profiles/store.ts", "src/profiles/seed.ts"],
      },
      {
        id: "F-Swipe",
        slug: "swipe",
        title: "Swipe Deck",
        dependsOn: ["F-Profiles"],
        surface: "web" as const,
        writePaths: ["src/swipe/deck.ts"],
      },
      {
        id: "F-Matches",
        slug: "matches",
        title: "Matches List",
        dependsOn: ["F-Swipe"],
        surface: "web" as const,
        writePaths: ["src/matches/list.ts"],
      },
    ],
    requirements: [
      {
        id: "REQ-PROFILES",
        featureId: "F-Profiles",
        title: "Seed Buttercup and Duke profiles",
        ears: "When the app opens with empty storage, the profile store shall seed Buttercup and Duke.",
        oracleSketch: "Initial render displays Buttercup and Duke cards.",
        touches: ["interactive_ui"],
        kind: "ui" as const,
        entryPoint: "role=main[name=Profiles]",
        files: ["src/profiles/seed.ts"],
      },
      {
        id: "REQ-SWIPE",
        featureId: "F-Swipe",
        title: "Swipe left or right on horses",
        ears: "When the user clicks Like or Pass, the deck shall record the decision and show the next horse.",
        oracleSketch: "Clicking Like advances from Buttercup to Duke.",
        touches: ["interactive_ui", "form_input"],
        kind: "ui" as const,
        entryPoint: "role=button[name=Like]",
        files: ["src/swipe/deck.ts"],
      },
      {
        id: "REQ-MATCHES",
        featureId: "F-Matches",
        title: "View matched horses",
        ears: "When a horse is liked and matched, the Matches list shall render that horse profile.",
        oracleSketch: "Matched horse appears in the Matches list.",
        touches: ["interactive_ui"],
        kind: "ui" as const,
        entryPoint: "role=list[name=Matches]",
        files: ["src/matches/list.ts"],
      },
    ],
    contracts: [
      {
        id: "contract:horse-feed",
        featureId: "F-Profiles",
        title: "Horse Profile Feed",
        entryPoint: "src/profiles/seed.ts#getSeededHorses",
        schemaName: "HorseProfile",
        route: "/api/horses",
      },
    ],
    entities: [
      {
        id: "entity:HorseProfile",
        featureId: "F-Profiles",
        title: "HorseProfile",
        touches: ["interactive_ui"],
      },
    ],
  };
}

/**
 * The settled-interview shape measured in the field: spec expansion matrix cells materialize ~200
 * requirement specs, and one feature owns nearly all of them. Historically every spec became its
 * own leaf task (and its own documentation shard), so this fixture is what pins the leaf bound.
 */
function bulkProfilePlanningSpecs(count: number) {
  const features = [
    {
      id: "F-Profiles",
      slug: "profiles",
      title: "Horse Profiles",
      dependsOn: [],
      verticalSlice: true,
      surface: "web" as const,
      writePaths: ["src/profiles/store.ts", "src/profiles/seed.ts"],
    },
  ];
  const requirements = Array.from({ length: count }, (_, index) => {
    const ordinal = String(index + 1).padStart(3, "0");
    return {
      id: `REQ-BULK-${ordinal}`,
      featureId: "F-Profiles",
      title: `Bulk profile behavior ${ordinal}`,
      ears: `When bulk profile behavior ${ordinal} runs, the profile store shall persist outcome ${ordinal}.`,
      oracleSketch: `Outcome ${ordinal} is observable after the behavior runs.`,
      touches: ["interactive_ui"],
      kind: "ui" as const,
      entryPoint: "role=main[name=Profiles]",
      files: [`src/profiles/bulk-${ordinal}.ts`],
    };
  });
  return { features, requirements };
}

describe("Phases 7 & 8: ArchitectureStage + Canvas + PlanningStage", () => {
  it("synthesizes system architecture into SQLite and publishes clickable nodes/edges to CanvasDaemonSession", async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-arch-stage-"));
    dirs.push(rootDir);
    const stateDb = openProjectStateDb({ projectId: "horse-tinder", rootDir });
    closers.unshift(() => {
      if (!stateDb.isClosed()) stateDb.close();
    });
    const canvasSession = openCanvasDaemonSession({
      state: stateDb,
      profileDir: path.join(rootDir, "profile"),
    });
    closers.unshift(() => canvasSession.close());

    const model = new FakeModelAdapter([JSON.stringify(createHorseTinderSkeleton())]);
    const stage = new ArchitectureStage({
      stateDb,
      canvasSession,
      model,
      now: () => 1_700_000_000_000,
    });

    const result = await stage.run({
      projectId: "horse-tinder",
      projectKind: "mobile_web",
      revisionId: "rev-horse-1",
      ...horseTinderStageInputs(),
    });

    expect(result.status).toBe("accepted");
    expect(result.accepted).toBe(true);
    if (result.status !== "accepted") return;

    expect(result.gateReport.blocking).toEqual([]);
    expect(result.lockedSkeleton.locked).toBe(true);
    expect(result.lockedSkeleton.featureIds).toEqual(["F-Matches", "F-Profiles", "F-Swipe"]);

    const kg = bindKnowledgeGraph(stateDb);
    expect(kg.getNode("component:web-ui")).not.toBeNull();
    expect(kg.getNode("entity:HorseProfile")).not.toBeNull();
    expect(kg.getNode("contract:horse-feed")).not.toBeNull();
    expect(kg.getNode("F-Swipe")).not.toBeNull();
    expect(stateDb.getMeta("skeleton_locked")).toBe("true");

    const dbEdges = stateDb.writer.all(
      "SELECT src, type, dst FROM edges WHERE valid_to_rev IS NULL",
    ) as readonly { src: string; type: string; dst: string }[];
    expect(dbEdges).toContainEqual({ src: "F-Swipe", type: "depends_on", dst: "F-Profiles" });
    expect(dbEdges).toContainEqual({ src: "F-Swipe", type: "implements", dst: "REQ-SWIPE" });

    expect(result.canvasRevision).not.toBeNull();
    expect(result.canvasRevision?.revisionId).toBe("rev-horse-1");
    const canvasNodeIds = result.canvasRevision?.nodes.map((n) => n.id) ?? [];
    expect(canvasNodeIds).toEqual(
      expect.arrayContaining(["F-Profiles", "F-Swipe", "F-Matches", "component:web-ui", "entity:HorseProfile", "contract:horse-feed"]),
    );
    expect(result.canvasRevision?.knowledgeGraphLinks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ canvasNodeId: "F-Swipe", knowledgeGraphNodeId: "F-Swipe" }),
        expect.objectContaining({ canvasNodeId: "entity:HorseProfile", knowledgeGraphNodeId: "entity:HorseProfile" }),
      ]),
    );

    const layoutRows = canvasSession.load(1);
    expect(layoutRows.length).toBeGreaterThan(0);

    const snapshotRpc = dispatchCanvasDaemon(canvasSession, "canvas.architecture.snapshot", { viewLevel: 1 });
    expect(snapshotRpc.handled).toBe(true);
    if (!snapshotRpc.handled) return;
    const snap = snapshotRpc.result as {
      revision: { revisionId: string; nodes: { id: string }[]; edges: { src: string; type: string; dst: string }[] } | null;
      layout: readonly unknown[];
    };
    expect(snap.revision?.revisionId).toBe("rev-horse-1");
    expect(snap.revision?.edges).toContainEqual({ src: "F-Swipe", type: "depends_on", dst: "F-Profiles" });
    expect(snap.layout.length).toBeGreaterThan(0);
  }, 60_000);

  it("rejects inconsistent graphs via DeterministicArchConsistencyGate and reopens discovery on missing decisions", async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-arch-reject-"));
    dirs.push(rootDir);
    const stateDb = openProjectStateDb({ projectId: "horse-tinder-bad", rootDir });
    closers.unshift(() => {
      if (!stateDb.isClosed()) stateDb.close();
    });
    const canvasSession = openCanvasDaemonSession({
      state: stateDb,
      profileDir: path.join(rootDir, "profile"),
    });
    closers.unshift(() => canvasSession.close());

    const badSkeleton = createHorseTinderSkeleton({
      omitRequirements: ["REQ-SWIPE"],
      cyclic: true,
    });
    const badJson = JSON.stringify(badSkeleton);
    const model = new FakeModelAdapter([badJson, badJson, badJson]);
    const stage = new ArchitectureStage({
      stateDb,
      canvasSession,
      model,
      now: () => 1_700_000_000_000,
    });

    const rejected = await stage.run({
      projectId: "horse-tinder-bad",
      ...horseTinderStageInputs(),
    });

    expect(rejected.status).toBe("reopen_discovery");
    expect(rejected.accepted).toBe(false);
    expect(rejected.canvasRevision).toBeNull();
    if (rejected.status !== "reopen_discovery") return;
    expect(rejected.issues.length).toBeGreaterThan(0);
    const codes = rejected.issues.map((i) => i.code);
    expect(codes).toContain("feature_cycle");
    expect(codes).toContain("orphan_requirements");
    expect(canvasSession.latestArchitectureRevision()).toBeNull();

    // Direct gate verification on ArchitectureStore
    const directStore: ArchitectureStore = openArchitectureStore();
    closers.unshift(() => directStore.close());
    directStore.commitChangeSet({
      author: "tester",
      summary: "orphan requirement",
      nodes: [
        {
          id: "REQ-ORPHAN",
          kind: "spec_item",
          title: "Unwired req",
          text: "No feature implements this requirement.",
          fields: { basis: "explicit" },
        },
      ],
    });
    const gateReport = await new DeterministicArchConsistencyGate().run(directStore);
    expect(gateReport.blocking.map((v) => v.code)).toContain("orphan_requirements");

    // Unsettled must_ask decision triggers reopen_discovery before synthesis
    bindKnowledgeGraph(stateDb).commitChangeSet({
      origin: "chat",
      author: "harness",
      summary: "unsettled must_ask decision",
      nodes: [
        {
          op: "create",
          id: "DEC-AUTH-REQUIRED",
          kind: "decision",
          title: "Authentication strategy",
          text: "",
          status: "draft",
          fields: { must_ask: 1, status: "open" },
        },
      ],
    });
    const missingDecision = await stage.run({
      projectId: "horse-tinder-bad",
      ...horseTinderStageInputs(),
    });
    expect(missingDecision.status).toBe("reopen_discovery");
    if (missingDecision.status === "reopen_discovery") {
      expect(missingDecision.reason).toBe("missing_decision");
      expect(missingDecision.issues[0]?.ids).toContain("DEC-AUTH-REQUIRED");
    }
  }, 60_000);

  it("refuses a plan when TraceabilitySqlGate detects a requirement lacking a check", async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-plan-trace-reject-"));
    dirs.push(rootDir);
    const workspaceDir = path.join(rootDir, "workspace");
    const stateDb = openProjectStateDb({ projectId: "horse-tinder-trace", rootDir });
    closers.unshift(() => {
      if (!stateDb.isClosed()) stateDb.close();
    });

    const planning = new PlanningStage({
      stateDb,
      workspaceDir,
      now: () => 1_700_000_000_000,
    });
    const ht = horseTinderPlanningFeatures();
    const result = await planning.run({
      projectId: "horse-tinder-trace",
      projectKind: "mobile_web",
      ...ht,
      omitChecksForRequirementIds: ["REQ-PROFILES"],
    });

    expect(result.ok).toBe(false);
    expect(result.status).toBe("rejected");
    if (result.ok) return;
    expect(result.reason).toBe("traceability_gate_failed");
    expect(result.traceability?.passed).toBe(false);
    expect(result.traceability?.unverifiedRequirements).toContain("REQ-PROFILES");
    expect(result.compilation?.ok).toBe(false);
    expect(fs.existsSync(path.join(workspaceDir, ".ef-harness", "plans"))).toBe(false);
  }, 60_000);

  it("enforces the paperwork budget cap on PlanningStage", async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-plan-budget-reject-"));
    dirs.push(rootDir);
    const workspaceDir = path.join(rootDir, "workspace");
    const stateDb = openProjectStateDb({ projectId: "horse-tinder-budget", rootDir });
    closers.unshift(() => {
      if (!stateDb.isClosed()) stateDb.close();
    });

    const planning = new PlanningStage({
      stateDb,
      workspaceDir,
      now: () => 1_700_000_000_000,
    });
    const ht = horseTinderPlanningFeatures();
    const result = await planning.run({
      projectId: "horse-tinder-budget",
      projectKind: "mobile_web",
      ...ht,
      totalBudgetUnits: 1_000n,
      plannedPaperworkUnits: 500_000n,
    });

    expect(result.ok).toBe(false);
    expect(result.status).toBe("rejected");
    if (result.ok) return;
    expect(result.reason).toBe("paperwork_budget_exceeded");
  }, 60_000);

  it("bounds wave-1 leaf tasks per feature by grouping expanded requirement specs without losing traceability", async () => {
    expect(DEFAULT_MAX_LEAF_TASKS_PER_FEATURE).toBe(40);
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-plan-leaf-bound-"));
    dirs.push(rootDir);
    const workspaceDir = path.join(rootDir, "workspace");
    const stateDb = openProjectStateDb({ projectId: "horse-tinder-leaf-bound", rootDir });
    closers.unshift(() => {
      if (!stateDb.isClosed()) stateDb.close();
    });

    const bulk = bulkProfilePlanningSpecs(209);
    const planning = new PlanningStage({
      stateDb,
      workspaceDir,
      now: () => 1_700_000_000_000,
    });
    const planResult = await planning.run({
      projectId: "horse-tinder-leaf-bound",
      projectKind: "mobile_web",
      features: bulk.features,
      requirements: bulk.requirements,
    });

    if (!planResult.ok) {
      throw new Error(
        `PlanningStage rejected (${planResult.reason}): ${planResult.message} | ${planResult.errors.join("; ")}`,
      );
    }
    const leaves = planResult.compiledTasks.filter(
      (task) => task.band === "wave1" && !task.taskId.startsWith("integration-"),
    );
    expect(leaves.length).toBeGreaterThan(0);
    expect(leaves.length).toBeLessThanOrEqual(DEFAULT_MAX_LEAF_TASKS_PER_FEATURE);
    // Grouping, not dropping: each leaf carries several requirement specs.
    expect(leaves.some((task) => task.implementsRequirementIds.length > 1)).toBe(true);
    const implemented = leaves.flatMap((task) => [...task.implementsRequirementIds]).sort();
    expect(implemented).toEqual(bulk.requirements.map((requirement) => requirement.id).sort());
    expect(planResult.traceability.passed).toBe(true);
    expect(planResult.traceability.unimplementedRequirements).toEqual([]);
    expect(planResult.traceability.unverifiedRequirements).toEqual([]);
    expect(planResult.compilation.ok).toBe(true);
  }, 300_000);

  it("honours an explicit maxLeafTasksPerFeature from stage options and from run input", async () => {
    const runBound = async (args: {
      readonly projectId: string;
      readonly dirPrefix: string;
      readonly stageOption?: number;
      readonly runInput?: number;
    }) => {
      const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), args.dirPrefix));
      dirs.push(rootDir);
      const stateDb = openProjectStateDb({ projectId: args.projectId, rootDir });
      closers.unshift(() => {
        if (!stateDb.isClosed()) stateDb.close();
      });
      const planning = new PlanningStage({
        stateDb,
        workspaceDir: path.join(rootDir, "workspace"),
        now: () => 1_700_000_000_000,
        ...(args.stageOption !== undefined ? { maxLeafTasksPerFeature: args.stageOption } : {}),
      });
      const bulk = bulkProfilePlanningSpecs(24);
      const result = await planning.run({
        projectId: args.projectId,
        projectKind: "mobile_web",
        features: bulk.features,
        requirements: bulk.requirements,
        ...(args.runInput !== undefined ? { maxLeafTasksPerFeature: args.runInput } : {}),
      });
      if (!result.ok) {
        throw new Error(`PlanningStage rejected (${result.reason}): ${result.message}`);
      }
      return {
        leaves: result.compiledTasks.filter(
          (task) => task.band === "wave1" && !task.taskId.startsWith("integration-"),
        ),
        requirementIds: bulk.requirements.map((requirement) => requirement.id).sort(),
        traceability: result.traceability,
      };
    };

    const viaOptions = await runBound({
      projectId: "horse-tinder-bound-options",
      dirPrefix: "ef-plan-leaf-bound-options-",
      stageOption: 6,
    });
    expect(viaOptions.leaves.length).toBeGreaterThan(0);
    expect(viaOptions.leaves.length).toBeLessThanOrEqual(6);
    expect(viaOptions.leaves.flatMap((task) => [...task.implementsRequirementIds]).sort()).toEqual(
      viaOptions.requirementIds,
    );
    expect(viaOptions.traceability.passed).toBe(true);

    const viaInput = await runBound({
      projectId: "horse-tinder-bound-input",
      dirPrefix: "ef-plan-leaf-bound-input-",
      stageOption: 12,
      runInput: 4,
    });
    expect(viaInput.leaves.length).toBeGreaterThan(0);
    // The run input overrides the stage-wide default so one project can plan a large feature tighter.
    expect(viaInput.leaves.length).toBeLessThanOrEqual(4);
    expect(viaInput.leaves.flatMap((task) => [...task.implementsRequirementIds]).sort()).toEqual(
      viaInput.requirementIds,
    );
    expect(viaInput.traceability.passed).toBe(true);
  }, 180_000);

  it("succeeds end-to-end for Horse Tinder, storing compiled briefs in state.db and exporting Markdown & Mermaid files", async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-horse-e2e-"));
    dirs.push(rootDir);
    const workspaceDir = path.join(rootDir, "workspace");
    const stateDb = openProjectStateDb({ projectId: "horse-tinder-e2e", rootDir });
    closers.unshift(() => {
      if (!stateDb.isClosed()) stateDb.close();
    });
    const canvasSession = openCanvasDaemonSession({
      state: stateDb,
      profileDir: path.join(rootDir, "profile"),
    });
    closers.unshift(() => canvasSession.close());

    const archStage = new ArchitectureStage({
      stateDb,
      canvasSession,
      model: new FakeModelAdapter([JSON.stringify(createHorseTinderSkeleton())]),
      now: () => 1_700_000_000_000,
    });
    const archResult = await archStage.run({
      projectId: "horse-tinder-e2e",
      projectKind: "mobile_web",
      revisionId: "rev-ht-e2e",
      ...horseTinderStageInputs(),
    });
    expect(archResult.status).toBe("accepted");
    if (archResult.status !== "accepted") return;

    const planning = new PlanningStage({
      stateDb,
      workspaceDir,
      now: () => 1_700_000_000_100,
    });
    const ht = horseTinderPlanningFeatures();
    const planResult = await planning.run({
      projectId: "horse-tinder-e2e",
      projectKind: "mobile_web",
      architecture: archResult.lockedSkeleton,
      ...ht,
      stackOverview: "TypeScript + React 19 mobile-first Horse Tinder web app with localStorage.",
      universalRules: ["X-UI-01: Accessible swipe and profile controls."],
    });

    if (!planResult.ok) {
      throw new Error(`PlanningStage rejected (${planResult.reason}): ${planResult.message} | ${planResult.errors.join("; ")}`);
    }
    expect(planResult.ok).toBe(true);
    expect(planResult.status).toBe("accepted");

    // Phase 0 recipes include scaffold, shared types, test harness, design tokens
    const phase0Ids = planResult.phase0Recipes.map((r) => r.id);
    expect(phase0Ids).toEqual(expect.arrayContaining(["P0.1", "P0.4", "P0.5", "P0.6"]));

    // Traceability & Compiler passed
    expect(planResult.traceability.passed).toBe(true);
    expect(planResult.traceability.unverifiedRequirements).toEqual([]);
    expect(planResult.traceability.unimplementedRequirements).toEqual([]);
    expect(planResult.traceability.sealedCheckCount).toBeGreaterThan(0);
    expect(planResult.traceability.visibleCheckCount).toBeGreaterThan(0);
    expect(planResult.compilation.ok).toBe(true);

    // MasterPlan persisted & readable via MasterPlanStore
    const reloadedPlan = MasterPlanStore.fromState(stateDb).loadLatest("horse-tinder-e2e");
    expect(reloadedPlan).not.toBeNull();
    expect(reloadedPlan?.walkingSkeletonFeatureId).toBe("F-Profiles");

    // Compiled task briefs stored in state.db and marked READY
    const wave1Tasks = planResult.compiledTasks.filter((t) => t.band === "wave1");
    expect(wave1Tasks.length).toBeGreaterThan(0);
    for (const task of wave1Tasks) {
      expect(task.sliceSha256.length).toBeGreaterThan(0);
      expect(task.briefText.length).toBeGreaterThan(0);
      const dbNode = bindKnowledgeGraph(stateDb).getNode(task.taskId);
      expect(dbNode).not.toBeNull();
      const fields = dbNode?.fields as Record<string, unknown>;
      expect(fields.compiled_slice_sha256).toBe(task.sliceSha256);
      expect(typeof fields.compiled_brief_text).toBe("string");
      const rt = stateDb.writer.get("SELECT state FROM task_runtime WHERE task = ?", [task.taskId]) as
        | { state?: string }
        | undefined;
      expect(rt?.state).toBe("READY");
    }

    // Plan preview summary data populated
    expect(planResult.planPreview.peakWorkers).toBeGreaterThan(0);
    expect(planResult.planPreview.plannedCostLabel.length).toBeGreaterThan(0);
    expect(planResult.planPreview.wallClockLabel.length).toBeGreaterThan(0);
    expect(planResult.planPreview.paperworkCapPercent).toBe(20);

    // Real readable Markdown & Mermaid files exported on disk via views-export
    expect(planResult.exportedFiles.markdown.length).toBeGreaterThan(0);
    expect(planResult.exportedFiles.mermaid.length).toBeGreaterThan(0);
    for (const filePath of planResult.exportedFiles.all) {
      expect(fs.existsSync(filePath)).toBe(true);
    }

    const summaryMd = path.join(planResult.exportedFiles.plansDir, "master-plan.md");
    expect(fs.readFileSync(summaryMd, "utf8")).toContain("Master Plan");
    const viewsOverviewMmd = path.join(planResult.exportedFiles.viewsDir, "overview.mmd");
    expect(fs.readFileSync(viewsOverviewMmd, "utf8")).toContain("flowchart LR");
    const depMmd = path.join(planResult.exportedFiles.plansDir, "dependency-graph.mmd");
    expect(fs.readFileSync(depMmd, "utf8")).toContain("F_Swipe -->|depends_on| F_Profiles");
  }, 60_000);
});
