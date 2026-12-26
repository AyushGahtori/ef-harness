// covers: AREA-PLAN — offline multi-wave planning (system tier)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { closeOpenProjectStateDbs } from "@ef-harness/db";
import { FakeModelAdapter, type SystemSkeleton } from "@ef-harness/planner";
import { ApprovalGateStore } from "../../src/pipeline/approval-gate.js";
import { ArchitectureStage } from "../../src/pipeline/architecture-stage.js";
import { buildPlanningInputs } from "../../src/pipeline/pipeline-orchestrator.js";
import { PlanningStage } from "../../src/pipeline/planning-stage.js";
import { openCanvasDaemonSession } from "../../src/canvas/session.js";
import { installMigratedStateDbTemplate } from "./state-db-template.js";

const stateDbPool = installMigratedStateDbTemplate("offline-lifecycle-ws3");

const FAST_PLANNING = {
  skipTaskAuthor: true as const,
  parallelism: { hardwareSlots: 1, providerSlots: 1 },
};

const cleanups: Array<() => Promise<void> | void> = [];
const tempDirs: string[] = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  closeOpenProjectStateDbs();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
  }
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `ef-e2e-${prefix}-`));
  tempDirs.push(dir);
  return dir;
}

function twoWaveSkeleton(): SystemSkeleton {
  return {
    components: [
      { id: "component:web-ui", name: "web-ui", boundary: "Next.js swipe & checkout storefront", action: "keep" },
      { id: "component:api", name: "api", boundary: "Catalog, swipe & checkout API routes", action: "keep" },
    ],
    entities: [
      {
        id: "entity:Product",
        table: "products",
        first_row: "start: the app saves a first one when it first starts",
        owner: "F-Catalog",
        fields: [
          { name: "id", type: "text", nullable: false },
          { name: "title", type: "text", nullable: false },
        ],
        relations: [],
      },
      {
        id: "entity:CheckoutOrder",
        table: "checkout_orders",
        first_row: "start: the app saves a first one when it first starts",
        owner: "F-Checkout",
        fields: [
          { name: "id", type: "text", nullable: false },
          { name: "product_id", type: "text", nullable: false },
        ],
        relations: [{ target: "entity:Product", kind: "references" }],
      },
    ],
    contracts: [
      {
        id: "contract:catalog-feed",
        producer: "F-Catalog",
        consumers: ["F-Checkout"],
        schema: "{ products: Array<{ id: string; title: string }> }",
      },
    ],
    rules: [
      {
        id: "X-PRICE-01",
        text: "Hide product price during swiping until matched.",
        scope_predicate: { any: ["interactive_ui"], all: [] },
        check_kind: "contract",
      },
    ],
    conventions: ["Products omit price in public deck DTO."],
    env_manifest: [{ name: "STRIPE_SECRET_KEY", required: true, description: "Stripe secret key" }],
    risks: [{ id: "risk:price-leak", text: "Exclude price until matched" }],
    topology: {
      directories: ["src/catalog", "src/checkout", "app/api/catalog", "app/api/checkout"],
      packages: [{ name: "web", path: ".", runtime: "browser" }],
    },
    // Not Next.js: its routes need route files, which the built-in offline planner does not write.
    stack: [{ name: "TypeScript", version: "5", boundary: "Storefront and API routes" }],
    auth: {
      model: "firebase_auth",
      tenant: "consumer",
      session: "cookie",
      contract_id: "contract:auth-session",
    },
    feature_map: [
      {
        id: "F-Catalog",
        title: "Catalog & Swipe Deck",
        depends_on: [],
        requirements: ["REQ-CATALOG"],
        owns: ["entity:Product"],
      },
      {
        id: "F-Checkout",
        title: "Matched Checkout",
        depends_on: ["F-Catalog"],
        requirements: ["REQ-CHECKOUT"],
        owns: ["entity:CheckoutOrder"],
      },
    ],
    seams: [{ id: "seam:catalog-checkout", from: "F-Catalog", to: "F-Checkout", contract_id: "contract:catalog-feed" }],
    diagrams: [
      { id: "diagram:context", kind: "context", source: "flowchart LR\n  Buyer[\"Buyer (Mobile)\"] --> Web[\"SwipeMatch App\"]" },
      { id: "diagram:data-flow", kind: "data_flow", source: "flowchart LR\n  Deck[\"Swipe Deck\"] --> Checkout[\"Matched Checkout\"]" },
    ],
    adrs: [{ id: "adr:price", title: "Omit price from feed DTO", choice: "Exclude price until matched", justified_by: ["D-1"] }],
    events: [{ id: "evt:swipe", name: "product.matched", owner: "F-Checkout" }],
    routes: [
      { kind: "http_route", value: "GET /api/catalog", owner: "F-Catalog" },
      { kind: "http_route", value: "POST /api/checkout", owner: "F-Checkout" },
    ],
    error_envelope: "problem_json",
    response_convention: "camelCase",
    rewrites: [],
    // The sections a new plan must carry: without them the synthesizer asks the model to repair the draft.
    product: {
      problem: "Buyers want to judge products without seeing the price first.",
      users: "Shoppers on their phones.",
      non_goals: ["Seller accounts"],
    },
    quality_targets: [{ name: "Swipe response", value: "under 100 ms", proved_by: "browser test" }],
    screens: [
      { route: "/", purpose: "Swipe through products.", states: ["loading", "empty", "error", "ready"], calls: ["contract:catalog-feed"], owner: "F-Catalog" },
    ],
    operations: {
      environments: ["production"],
      deploy: "A web host that runs Next.js.",
      logging: "Server logs.",
      backup: "Daily database backup.",
      rollback: "Publish the previous build.",
    },
    open_questions: [{ question: "Should matches be shareable?", default: "Not in this release." }],
  };
}

describe("Zero-token Offline Lifecycle system integration", () => {
  it("Workstream 3: synthesizes and plans BOTH Wave 1 and Wave 2 before ApprovalGate with rich writePaths", async () => {
    const rootDir = makeTempDir("multiwave-state");
    const wsDir = path.join(rootDir, "ws");
    const { stateDb, projectId } = stateDbPool.open();
    const canvasSession = openCanvasDaemonSession({
      state: stateDb,
      profileDir: stateDbPool.profileDir(projectId),
    });
    cleanups.push(() => canvasSession.close());

    const skeletonJson = JSON.stringify(twoWaveSkeleton());
    const archStage = new ArchitectureStage({
      stateDb,
      canvasSession,
      model: new FakeModelAdapter([skeletonJson]),
      now: () => 1_700_000_000_000,
    });
    const archRes = await archStage.run({
      projectId,
      projectKind: "web_saas",
      revisionId: "rev-mw",
      decisions: [{ id: "D-1", title: "Purpose", text: "Blind swipe marketplace", basis: "explicit" }],
      requirements: [
        { id: "REQ-CATALOG", kind: "spec_item", title: "Catalog feed", text: "Hide price during swipe.", basis: "explicit" },
        { id: "REQ-CHECKOUT", kind: "spec_item", title: "Checkout", text: "Reveal price at matched checkout.", basis: "explicit" },
      ],
      researchFacts: [],
    });
    expect(archRes.status).toBe("accepted");
    if (archRes.status !== "accepted") return;

    const fakeExpanded = {
      workItemId: "WI-MW",
      projectId,
      title: "SwipeMatch",
      profile: "web_saas" as const,
      decisions: [{ id: "D-1", title: "Purpose", value: "Swipe", basis: "explicit" as const, criterionId: "product.purpose", specNodeId: "D-1" }],
      requirements: [
        { id: "REQ-CATALOG", text: "Catalog feed", earsText: "Hide price during swipe.", basis: "explicit" as const },
        { id: "REQ-CHECKOUT", text: "Checkout", earsText: "Reveal price at matched checkout.", basis: "explicit" as const },
      ],
      cells: [],
      touches: ["route" as const, "interactive_ui" as const],
    };
    const inputs = buildPlanningInputs(fakeExpanded as never, archRes);
    expect(inputs.features.find((f) => f.id === "F-Catalog")?.writePaths).toContain("src/catalog/**");
    expect(inputs.features.find((f) => f.id === "F-Checkout")?.dependsOn).toEqual(["F-Catalog"]);

    // An offline run: there is no planner model, so the built-in stand-in plan is allowed (never in a real run).
    const planning = new PlanningStage({ stateDb, workspaceDir: wsDir, now: () => 1_700_000_000_200, allowDeterministicFallback: true });
    const planRes = await planning.run({
      projectId,
      projectKind: "web_saas",
      architecture: archRes.lockedSkeleton,
      features: inputs.features,
      requirements: inputs.requirements,
      contracts: inputs.contracts,
      entities: inputs.entities,
      stackOverview: "TypeScript + Firebase + Stripe",
      ...FAST_PLANNING,
    });
    if (!planRes.ok) throw new Error(`Planning failed (${planRes.reason}): ${planRes.message}`);
    expect(planRes.masterPlan.waves.length).toBeGreaterThanOrEqual(2);
    const masterPlanMd = fs.readFileSync(path.join(planRes.exportedFiles.plansDir, "master-plan.md"), "utf8");
    expect(masterPlanMd).toContain("## Wave 1 Compiled Tasks");
    expect(masterPlanMd).toContain("## Wave 2 Compiled Tasks");

    const gate = new ApprovalGateStore(stateDb, () => 1_700_000_000_300);
    gate.prepareForPreview({
      planId: planRes.masterPlan.planId,
      workItemId: "WI-MW",
      estimatedCostMicroUsd: 100_000n,
      taskCount: planRes.compiledTasks.length,
    });
    expect(gate.canStartBuild().allowed).toBe(false);
  });
});