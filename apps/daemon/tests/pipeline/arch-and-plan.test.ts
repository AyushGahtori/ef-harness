import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bindKnowledgeGraph, KnowledgeGraphRepo, openProjectStateDb } from "@ef-harness/db";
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
import { FlightRecorder } from "../../src/diagnostics/flight-recorder.js";
import { ArchitectureStage } from "../../src/pipeline/architecture-stage.js";
import { buildArchitectureRequirements, buildPlanningInputs } from "../../src/pipeline/pipeline-orchestrator.js";
import { DEFAULT_MAX_LEAF_TASKS_TOTAL, PlanningStage } from "../../src/pipeline/planning-stage.js";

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
 * requirement specs, and one feature owns nearly all of them. `slices` mimics cells that carry a
 * screen/flow key (one entry point per slice); with one slice the planner falls back to contiguous
 * chunks of the requirement list.
 */
function bulkProfilePlanningSpecs(count: number, options: { readonly slices?: number } = {}) {
  const sliceCount = Math.max(1, options.slices ?? 1);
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
    const slice = sliceCount === 1 ? "" : `-${String((index % sliceCount) + 1)}`;
    return {
      id: `REQ-BULK-${ordinal}`,
      featureId: "F-Profiles",
      title: `Bulk profile behavior ${ordinal}`,
      ears: `When bulk profile behavior ${ordinal} runs, the profile store shall persist outcome ${ordinal}.`,
      oracleSketch: `Outcome ${ordinal} is observable after the behavior runs.`,
      touches: ["interactive_ui"],
      kind: "ui" as const,
      entryPoint: `role=main[name=Profiles${slice}]`,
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
    // Initial draft plus MAX_REPAIR_PASSES (production policy stays 3).
    const model = new FakeModelAdapter([badJson, badJson, badJson, badJson]);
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
    expect(fs.existsSync(path.join(workspaceDir, ".ef-harness", "plans", "master-plan.md"))).toBe(false);
    expect(fs.readdirSync(path.join(workspaceDir, ".ef-harness", "plans", "features")).length).toBeGreaterThan(0);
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

  it("bounds wave-1 leaf tasks by slicing expanded requirement specs inside the global ceiling", async () => {
    expect(DEFAULT_MAX_LEAF_TASKS_TOTAL).toBe(16);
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
    expect(leaves.length).toBeLessThanOrEqual(DEFAULT_MAX_LEAF_TASKS_TOTAL);
    expect(planResult.leafPlan.leafTaskCount).toBe(leaves.length);
    expect(planResult.leafPlan.maxLeafTasksTotal).toBe(DEFAULT_MAX_LEAF_TASKS_TOTAL);
    expect(planResult.leafPlan.deadlineExceeded).toBe(false);
    expect(planResult.leafPlan.planningDeadlineMs).toBe(1_800_000);
    expect(planResult.leafPlan.warnings).toEqual([]);
    // Slicing, not dropping: each leaf carries several requirement specs and every spec keeps an
    // implementing task (the expanded `implementsRequirementIds` below is the proof of coverage).
    expect(leaves.some((task) => task.implementsRequirementIds.length > 1)).toBe(true);
    const implemented = leaves.flatMap((task) => [...task.implementsRequirementIds]).sort();
    expect(implemented).toEqual(bulk.requirements.map((requirement) => requirement.id).sort());
    expect(planResult.traceability.passed).toBe(true);
    expect(planResult.traceability.unimplementedRequirements).toEqual([]);
    expect(planResult.traceability.unverifiedRequirements).toEqual([]);
    expect(planResult.traceability.visibleCheckCount).toBeGreaterThanOrEqual(leaves.length);
    expect(planResult.traceability.sealedCheckCount).toBeGreaterThan(0);
    expect(planResult.compilation.ok).toBe(true);
  }, 120_000);

  it("honours the global leaf ceiling and an explicit per-feature override", async () => {
    const runBound = async (args: {
      readonly projectId: string;
      readonly dirPrefix: string;
      readonly totalCeiling?: number;
      readonly perFeature?: number;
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
        ...(args.totalCeiling !== undefined ? { maxLeafTasksTotal: args.totalCeiling } : {}),
      });
      // Three screen slices so slicing (not chunking) drives the first leaf count.
      const bulk = bulkProfilePlanningSpecs(24, { slices: 3 });
      const result = await planning.run({
        projectId: args.projectId,
        projectKind: "mobile_web",
        features: bulk.features,
        requirements: bulk.requirements,
        ...(args.perFeature !== undefined ? { maxLeafTasksPerFeature: args.perFeature } : {}),
      });
      if (!result.ok) {
        throw new Error(`PlanningStage rejected (${result.reason}): ${result.message}`);
      }
      return {
        leaves: result.compiledTasks.filter(
          (task) => task.band === "wave1" && !task.taskId.startsWith("integration-"),
        ),
        requirementIds: bulk.requirements.map((requirement) => requirement.id).sort(),
        leafPlan: result.leafPlan,
        traceability: result.traceability,
      };
    };

    const sliced = await runBound({
      projectId: "horse-tinder-bound-options",
      dirPrefix: "ef-plan-leaf-bound-options-",
      totalCeiling: 2,
    });
    expect(sliced.leaves.length).toBeGreaterThan(0);
    expect(sliced.leaves.length).toBeLessThanOrEqual(2);
    // Three screen slices were merged down to the wave ceiling, and the merge is reported.
    expect(sliced.leafPlan.features[0]?.sliceTaskCount).toBe(3);
    expect(sliced.leafPlan.leafTaskCount).toBe(2);
    expect(sliced.leafPlan.mergedLeafCount).toBeGreaterThanOrEqual(1);
    expect(sliced.leaves.flatMap((task) => [...task.implementsRequirementIds]).sort()).toEqual(
      sliced.requirementIds,
    );
    expect(sliced.traceability.passed).toBe(true);

    const overridden = await runBound({
      projectId: "horse-tinder-bound-input",
      dirPrefix: "ef-plan-leaf-bound-input-",
      totalCeiling: 2,
      perFeature: 1,
    });
    expect(overridden.leaves.length).toBe(1);
    expect(overridden.leaves.flatMap((task) => [...task.implementsRequirementIds]).sort()).toEqual(
      overridden.requirementIds,
    );
    expect(overridden.traceability.passed).toBe(true);
  }, 120_000);

  it("refuses instead of emitting an untraceable plan when the planning deadline is blown", async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-plan-deadline-"));
    dirs.push(rootDir);
    const workspaceDir = path.join(rootDir, "workspace");
    const stateDb = openProjectStateDb({ projectId: "horse-tinder-deadline", rootDir });
    closers.unshift(() => {
      if (!stateDb.isClosed()) stateDb.close();
    });

    const bulk = bulkProfilePlanningSpecs(12);
    const planning = new PlanningStage({
      stateDb,
      workspaceDir,
      now: () => 1_700_000_000_000,
      // A zero time-box is already blown before the plan is traceable, which must fail closed.
      planningDeadlineMs: 0,
    });
    const result = await planning.run({
      projectId: "horse-tinder-deadline",
      projectKind: "mobile_web",
      features: bulk.features,
      requirements: bulk.requirements,
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("planning_deadline_exceeded");
    expect(result.traceability).toBeNull();
    expect(result.compilation).toBeNull();
    expect(result.message).toContain("deadline");
    // Refusing means no plan preview is written, so nothing untraceable can be approved.
    expect(fs.existsSync(path.join(workspaceDir, ".ef-harness", "plans"))).toBe(false);
  }, 60_000);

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

  it("returns status failed instead of reopen_discovery when ArchitectureStage hits schema_invalid", async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-arch-schema-fail-"));
    dirs.push(rootDir);
    const stateDb = openProjectStateDb({ projectId: "horse-tinder-schema-fail", rootDir });
    closers.unshift(() => {
      if (!stateDb.isClosed()) stateDb.close();
    });
    const canvasSession = openCanvasDaemonSession({
      state: stateDb,
      profileDir: path.join(rootDir, "profile"),
    });
    closers.unshift(() => canvasSession.close());

    const wrongSchemaJson = JSON.stringify({
      components: [{ id: "C1", name: "Web", responsibility: "wrong_key" }],
      contracts: [],
    });
    // Initial draft plus MAX_REPAIR_PASSES (production policy stays 3).
    const model = new FakeModelAdapter([wrongSchemaJson, wrongSchemaJson, wrongSchemaJson, wrongSchemaJson]);
    const stage = new ArchitectureStage({
      stateDb,
      canvasSession,
      model,
      now: () => 1_700_000_000_200,
    });

    const result = await stage.run({
      projectId: "horse-tinder-schema-fail",
      ...horseTinderStageInputs(),
    });

    expect(result.status).toBe("failed");
    expect(result.accepted).toBe(false);
    expect(result.canvasRevision).toBeNull();
    if (result.status === "failed") {
      expect(result.reason).toBe("synthesis_schema_invalid");
      expect(result.message.length).toBeLessThanOrEqual(450);
      expect(result.violations.length).toBeGreaterThan(0);
    }
  });

  it("marks root features with dependsOn=[] as verticalSlice when F-Auth alphabetically precedes F-Core and compacts matrix cells", () => {
    const expandedSpec = {
      workItemId: "wi-alpha",
      projectId: "proj-alpha",
      title: "Horse Tinder",
      profile: "web_saas" as const,
      decisions: [],
      requirements: [
        { id: "REQ-CORE", text: "Show horse swipe deck", earsText: "When user opens deck, show horses.", basis: "explicit" as const },
        { id: "REQ-SUB", text: "Pay via Stripe", earsText: "When user pays subscription billing.", basis: "proposed" as const },
      ],
      cells: Array.from({ length: 120 }, (_, i) => ({
        cellId: `C-${i}`,
        matrixId: `M0${(i % 4) + 1}`,
        title: `M0${(i % 4) + 1} Subject${i % 6}: action${i}`,
        disposition: "filled" as const,
        earsText: `Rule for Subject${i % 6} action ${i}`,
        basis: "derived" as const,
      })),
      touches: ["interactive_ui" as const],
    };

    const compacted = buildArchitectureRequirements(expandedSpec as never, ["no_payments"]);
    expect(compacted.length).toBeLessThanOrEqual(40);
    expect(compacted.some((r) => /Stripe|subscription/i.test(r.text))).toBe(false);

    const arch = {
      status: "accepted" as const,
      accepted: true as const,
      projectId: "proj-alpha",
      revisionId: "rev-1",
      nodes: [
        { id: "F-Auth", kind: "feature" as const, title: "Authentication", text: "OTP login", status: "active" as const, fields: {} },
        { id: "F-Core", kind: "feature" as const, title: "Swipe Deck", text: "Core swipe deck", status: "active" as const, fields: {} },
      ],
      edges: [
        { src: "F-Auth", type: "depends_on" as const, dst: "F-Core" },
      ],
      owners: {},
      wordCount: 100,
      synthesis: {} as never,
      gateReport: {} as never,
      lockedSkeleton: {} as never,
      canvasRevision: null,
    };

    const inputs = buildPlanningInputs(expandedSpec as never, arch);
    const fAuth = inputs.features.find((f) => f.id === "F-Auth");
    const fCore = inputs.features.find((f) => f.id === "F-Core");
    expect(fAuth?.dependsOn).toEqual(["F-Core"]);
    expect(fAuth?.verticalSlice).toBe(false);
    expect(fCore?.verticalSlice).toBe(true);
  });
});

describe("architecture persistence replaces a previous skeleton", () => {
  it("lets a renamed architecture reclaim routes, tables, env vars, and events", async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-arch-reclaim-"));
    dirs.push(rootDir);
    const stateDb = openProjectStateDb({ projectId: "horse-tinder", rootDir });
    closers.unshift(() => {
      if (!stateDb.isClosed()) stateDb.close();
    });
    bindKnowledgeGraph(stateDb).commitChangeSet({
      origin: "chat",
      author: "tester",
      summary: "seed discovery",
      createdAt: 1,
      nodes: [
        {
          op: "create",
          id: "D-STACK",
          kind: "decision",
          title: "Browser Web App with LocalStorage",
          text: "Simple mobile-first React website.",
          fields: { basis: "delegated" },
        },
        {
          op: "create",
          id: "REQ-PROFILES",
          kind: "spec_item",
          title: "Seed profiles",
          text: "Seed Buttercup and Duke.",
          fields: { basis: "explicit" },
        },
        {
          op: "create",
          id: "REQ-SWIPE",
          kind: "spec_item",
          title: "Swipe",
          text: "Record a swipe.",
          fields: { basis: "explicit" },
        },
        {
          op: "create",
          id: "REQ-MATCHES",
          kind: "spec_item",
          title: "Matches",
          text: "Show matches.",
          fields: { basis: "explicit" },
        },
      ],
    });

    const first = createHorseTinderSkeleton();
    first.routes = [
      { kind: "page_route", value: "/onboarding", owner: "F-Profiles" },
      { kind: "http_route", value: "POST /api/swipe", owner: "F-Swipe" },
    ];
    first.env_manifest = [{ name: "APP_SECRET", required: true, description: "App secret" }];
    first.events = [{ id: "event:swipe.recorded", name: "swipe.recorded", owner: "F-Swipe" }];
    const firstResult = await runArchitecture(stateDb, first, "rev-arch-1");
    expect(firstResult.status).toBe("accepted");
    expect(nameOwner(stateDb, "page_route", "/onboarding")).toBe("F-Profiles");
    expect(nameOwner(stateDb, "http_route", "POST /api/swipe")).toBe("F-Swipe");
    expect(nameOwner(stateDb, "db_table", "horse_profiles")).toBe("entity:HorseProfile");
    expect(nameOwner(stateDb, "env_var", "APP_SECRET")).toBe("arch:env-manifest");
    expect(nameOwner(stateDb, "event", "swipe.recorded")).toBe("event:swipe.recorded");

    const second = createHorseTinderSkeleton();
    second.feature_map = [
      {
        id: "F-Onboarding",
        title: "Onboarding",
        depends_on: [],
        requirements: ["REQ-PROFILES"],
        owns: ["entity:ProfileRecord"],
      },
      {
        id: "F-Deck",
        title: "Deck",
        depends_on: ["F-Onboarding"],
        requirements: ["REQ-SWIPE", "REQ-MATCHES"],
        owns: ["entity:SwipeDecision", "entity:HorseMatch"],
      },
    ];
    second.entities = [
      {
        id: "entity:ProfileRecord",
        table: "horse_profiles",
        owner: "F-Onboarding",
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
        owner: "F-Deck",
        fields: [
          { name: "horse_id", type: "text", nullable: false },
          { name: "direction", type: "text", nullable: false },
        ],
        relations: [{ target: "entity:ProfileRecord", kind: "references" }],
      },
      {
        id: "entity:HorseMatch",
        table: "horse_matches",
        owner: "F-Deck",
        fields: [
          { name: "match_id", type: "text", nullable: false },
          { name: "horse_id", type: "text", nullable: false },
        ],
        relations: [{ target: "entity:ProfileRecord", kind: "references" }],
      },
    ];
    second.contracts = [
      {
        id: "contract:horse-feed",
        producer: "F-Onboarding",
        consumers: ["F-Deck"],
        schema: "Horse profiles for the deck.",
      },
      {
        id: "contract:swipe-recorded",
        producer: "F-Deck",
        consumers: ["F-Onboarding"],
        schema: "{ horseId: string, direction: 'left' | 'right' }",
      },
    ];
    second.seams = [
      {
        id: "seam:onboarding-deck",
        from: "F-Onboarding",
        to: "F-Deck",
        contract_id: "contract:horse-feed",
      },
    ];
    second.routes = [
      { kind: "page_route", value: "/onboarding", owner: "F-Onboarding" },
      { kind: "http_route", value: "POST /api/swipe", owner: "F-Deck" },
    ];
    second.env_manifest = [{ name: "APP_SECRET", required: true, description: "App secret" }];
    second.events = [{ id: "event:swipe.recorded", name: "swipe.recorded", owner: "F-Deck" }];
    const secondResult = await runArchitecture(stateDb, second, "rev-arch-2");
    expect(secondResult.status).toBe("accepted");
    expect(nodeStatus(stateDb, "F-Profiles")).toBe("superseded");
    expect(nodeStatus(stateDb, "F-Swipe")).toBe("superseded");
    expect(nodeStatus(stateDb, "F-Matches")).toBe("superseded");
    expect(nodeStatus(stateDb, "entity:HorseProfile")).toBe("superseded");
    expect(nodeStatus(stateDb, "F-Onboarding")).toBe("active");
    expect(nodeStatus(stateDb, "F-Deck")).toBe("active");
    expect(nameOwner(stateDb, "page_route", "/onboarding")).toBe("F-Onboarding");
    expect(nameOwner(stateDb, "http_route", "POST /api/swipe")).toBe("F-Deck");
    expect(nameOwner(stateDb, "db_table", "horse_profiles")).toBe("entity:ProfileRecord");
    expect(nameOwner(stateDb, "db_column", "horse_profiles.id")).toBe("entity:ProfileRecord");
    expect(nameOwner(stateDb, "env_var", "APP_SECRET")).toBe("arch:env-manifest");
    expect(nameOwner(stateDb, "event", "swipe.recorded")).toBe("event:swipe.recorded");
    expect(nodeStatus(stateDb, "D-STACK")).toBe("active");
    expect(nodeStatus(stateDb, "REQ-PROFILES")).toBe("active");
    expect(nodeStatus(stateDb, "REQ-SWIPE")).toBe("active");
    expect(nodeStatus(stateDb, "REQ-MATCHES")).toBe("active");
    const liveEdges = currentEdges(stateDb);
    expect(liveEdges.some((edge) => edge.src === "F-Profiles" && edge.type === "implements")).toBe(false);
  }, 60_000);

  it("swaps logical names between surviving feature ids", async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-arch-swap-"));
    dirs.push(rootDir);
    const stateDb = openProjectStateDb({ projectId: "horse-tinder", rootDir });
    closers.unshift(() => {
      if (!stateDb.isClosed()) stateDb.close();
    });
    const first = await runArchitecture(stateDb, swapSkeleton("/login", "/onboarding"), "rev-swap-1");
    expect(first.status).toBe("accepted");
    expect(nameOwner(stateDb, "page_route", "/login")).toBe("F-Auth");
    expect(nameOwner(stateDb, "page_route", "/onboarding")).toBe("F-UiShell");

    const second = await runArchitecture(stateDb, swapSkeleton("/onboarding", "/login"), "rev-swap-2");
    expect(second.status).toBe("accepted");
    expect(nodeStatus(stateDb, "F-Auth")).toBe("active");
    expect(nodeStatus(stateDb, "F-UiShell")).toBe("active");
    expect(nameOwner(stateDb, "page_route", "/onboarding")).toBe("F-Auth");
    expect(nameOwner(stateDb, "page_route", "/login")).toBe("F-UiShell");
  }, 60_000);

  it("returns the raw skeleton and writes a failure packet when persistence fails", async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-arch-packet-"));
    dirs.push(rootDir);
    const stateDb = openProjectStateDb({ projectId: "horse-tinder", rootDir });
    closers.unshift(() => {
      if (!stateDb.isClosed()) stateDb.close();
    });
    const original = KnowledgeGraphRepo.prototype.commitChangeSet;
    const spy = vi.spyOn(KnowledgeGraphRepo.prototype, "commitChangeSet").mockImplementation(function (
      this: KnowledgeGraphRepo,
      proposal,
    ) {
      if (proposal.summary === "system architecture synthesis") {
        throw new Error("forced architecture persist failure");
      }
      return original.call(this, proposal);
    });
    try {
      const stage = new ArchitectureStage({
        stateDb,
        model: new FakeModelAdapter([JSON.stringify(createHorseTinderSkeleton())]),
        flightRecorder: new FlightRecorder(rootDir),
        now: () => 1_700_000_000_000,
      });
      const result = await stage.run({
        projectId: "horse-tinder",
        projectKind: "mobile_web",
        revisionId: "rev-packet",
        ...horseTinderStageInputs(),
      });
      expect(result.status).toBe("failed");
      if (result.status !== "failed") return;
      expect(result.lastDraftRaw).toContain("F-Profiles");
      const packetDir = path.join(rootDir, "logs", "failures");
      const packetName = fs.readdirSync(packetDir)[0];
      expect(packetName).toBeTruthy();
      const packet = JSON.parse(fs.readFileSync(path.join(packetDir, packetName ?? ""), "utf8")) as {
        rawOutputHead: string;
        errorCode: string;
      };
      expect(packet.errorCode).toBe("architecture_persist_failed");
      expect(packet.rawOutputHead).toContain("F-Profiles");
    } finally {
      spy.mockRestore();
    }
  }, 60_000);
});

async function runArchitecture(
  stateDb: ReturnType<typeof openProjectStateDb>,
  skeleton: SystemSkeleton,
  revisionId: string,
) {
  const stage = new ArchitectureStage({
    stateDb,
    model: new FakeModelAdapter([JSON.stringify(skeleton)]),
    now: () => 1_700_000_000_000,
  });
  return stage.run({
    projectId: "horse-tinder",
    projectKind: "mobile_web",
    revisionId,
    ...horseTinderStageInputs(),
  });
}

function swapSkeleton(authRoute: string, shellRoute: string): SystemSkeleton {
  const skeleton = createHorseTinderSkeleton();
  skeleton.feature_map = [
    {
      id: "F-Auth",
      title: "Auth",
      depends_on: [],
      requirements: ["REQ-PROFILES"],
      owns: [],
    },
    {
      id: "F-UiShell",
      title: "Shell",
      depends_on: ["F-Auth"],
      requirements: ["REQ-SWIPE", "REQ-MATCHES"],
      owns: ["entity:HorseProfile", "entity:SwipeDecision", "entity:HorseMatch"],
    },
  ];
  skeleton.entities = skeleton.entities.map((entity) => ({ ...entity, owner: "F-UiShell" }));
  skeleton.contracts = [
    {
      id: "contract:horse-feed",
      producer: "F-UiShell",
      consumers: ["F-Auth"],
      schema: "Profiles rendered by the shell.",
    },
  ];
  skeleton.seams = [
    { id: "seam:auth-shell", from: "F-Auth", to: "F-UiShell", contract_id: "contract:horse-feed" },
  ];
  skeleton.routes = [
    { kind: "page_route", value: authRoute, owner: "F-Auth" },
    { kind: "page_route", value: shellRoute, owner: "F-UiShell" },
  ];
  skeleton.events = [{ id: "event:swipe.recorded", name: "swipe.recorded", owner: "F-UiShell" }];
  return skeleton;
}

function nameOwner(stateDb: ReturnType<typeof openProjectStateDb>, kind: string, value: string): string | null {
  const rows = stateDb.writer.all("SELECT kind, value, owner_node FROM names") as readonly {
    kind: string;
    value: string;
    owner_node: string;
  }[];
  return rows.find((row) => row.kind === kind && row.value === value)?.owner_node ?? null;
}

function nodeStatus(stateDb: ReturnType<typeof openProjectStateDb>, id: string): string | null {
  const rows = stateDb.writer.all("SELECT id, status FROM nodes") as readonly { id: string; status: string }[];
  return rows.find((row) => row.id === id)?.status ?? null;
}

function currentEdges(stateDb: ReturnType<typeof openProjectStateDb>): readonly { src: string; type: string; dst: string }[] {
  return stateDb.writer.all(
    "SELECT src, type, dst FROM edges WHERE valid_to_rev IS NULL",
  ) as readonly { src: string; type: string; dst: string }[];
}

describe("ArchitectureStage conversation and patch repair", () => {
  it("repairs by patch inside one persisted session whose repair request starts with the first request's bytes", async () => {
    const { ModelSessions } = await import("../../src/models/model-session.js");
    const { layoutToTurn } = await import("../../src/models/prompt-layout.js");
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-arch-session-"));
    dirs.push(rootDir);
    const stateDb = openProjectStateDb({ projectId: "horse-tinder", rootDir });
    closers.unshift(() => {
      if (!stateDb.isClosed()) stateDb.close();
    });

    const broken = createHorseTinderSkeleton({ omitRequirements: ["REQ-SWIPE"] });
    const swipeIndex = broken.feature_map.findIndex((entry) => entry.id === "F-Swipe");
    const script = [
      JSON.stringify(broken),
      JSON.stringify({
        patch: [{ op: "add", path: `/feature_map/${String(swipeIndex)}/requirements/-`, value: "REQ-SWIPE" }],
      }),
    ];
    const seen: Array<{ role: string; input: { layout?: { role: string; history: unknown[] }; taskProfile?: { kind: string } } }> = [];
    const gateway = {
      adapterForRole: () => ({ completeTurn: () => Promise.reject(new Error("sessions must be used")) }),
      sessions: (store: ConstructorParameters<typeof ModelSessions>[1]) =>
        new ModelSessions(
          {
            async completeRoleTurn(role, input) {
              seen.push({ role, input: input as never });
              const text = script[seen.length - 1] ?? "{}";
              return {
                role,
                provider: "deepseek",
                model: "fake",
                text,
                parsed: JSON.parse(text) as Record<string, unknown>,
                usage: {
                  inputTokens: 100,
                  outputTokens: 10,
                  cacheCreationInputTokens: 0,
                  cacheReadInputTokens: seen.length === 1 ? 0 : 80,
                  reasoningTokens: 0,
                  totalTokens: 110,
                  costMicroUsd: 1,
                },
                costMicroUsd: 1,
              } as never;
            },
          },
          store,
        ),
    };
    const stage = new ArchitectureStage({
      stateDb,
      modelGateway: gateway as never,
      now: () => 1_700_000_000_000,
    });

    const result = await stage.run({ projectId: "horse-tinder", revisionId: "rev-sess", ...horseTinderStageInputs() });
    expect(result.status).toBe("accepted");
    // Q08: after the lock the narrative writer asks on its own sessions and its own role.
    expect(seen.slice(2).every((call) => call.role === "narrativeWriter")).toBe(true);
    expect(seen.slice(0, 2).every((call) => call.role === "architect")).toBe(true);
    expect(seen[1]?.input.taskProfile).toEqual({ kind: "patch_repair" });

    // The repair request's messages start with the first request's messages plus the draft.
    const firstTurn = layoutToTurn(seen[0]!.input.layout as never);
    const repairTurn = layoutToTurn(seen[1]!.input.layout as never);
    expect(repairTurn.systemPrompt).toBe(firstTurn.systemPrompt);
    // (role message, the instruction that was volatile, then the draft and the patch note).
    expect(repairTurn.zone2).toBe(firstTurn.zone2);
    expect(repairTurn.messages.slice(0, firstTurn.messages.length)).toEqual(firstTurn.messages);
    expect(repairTurn.messages[firstTurn.messages.length]).toEqual({ role: "assistant", text: script[0] });
    expect(repairTurn.messages).toHaveLength(firstTurn.messages.length + 2);
    expect(repairTurn.messages.at(-1)?.text).toContain("RFC 6902");
    expect(repairTurn.messages.map((m) => m.text).join("\n")).not.toContain("previous architecture JSON below");

    // The conversation is on disk, with the cache numbers of the repair turn.
    const turns = stateDb.writer.all(
      `SELECT t.seq, t.role, t.cache_hit_tokens, t.cache_miss_tokens FROM model_session_turns t
         JOIN model_sessions s ON s.id = t.session_id WHERE s.stage = 'architecture' ORDER BY t.seq`,
    ) as Array<{ seq: number; role: string; cache_hit_tokens: number | null; cache_miss_tokens: number | null }>;
    expect(turns.map((turn) => turn.role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(turns[3]).toMatchObject({ cache_hit_tokens: 80, cache_miss_tokens: 20 });
    const sessionRows = stateDb.writer.all("SELECT stage, key, revision FROM model_sessions WHERE stage = 'architecture'") as Array<Record<string, unknown>>;
    expect(sessionRows).toEqual([{ stage: "architecture", key: "system", revision: "rev-sess" }]);
  });
});
