import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { bindKnowledgeGraph, openProjectStateDb } from "@ef-harness/db";
import {
  loadCorpusPacks,
  parseProjectLocalCriticOutput,
  repositoryCorpusRoot,
} from "@ef-harness/discovery";
import {
  FakeModelAdapter,
  type SystemSkeleton,
} from "@ef-harness/planner";
import { NormalizedModelError, OpenAICompatibleChatAdapter } from "@ef-harness/worker-loop";
import {
  ApprovalGateStore,
} from "../../src/pipeline/approval-gate.js";
import {
  ArchitectureStage,
} from "../../src/pipeline/architecture-stage.js";
import {
  buildPlanningInputs,
} from "../../src/pipeline/pipeline-orchestrator.js";
import {
  PlanningStage,
} from "../../src/pipeline/planning-stage.js";
import {
  ResearchStage,
} from "../../src/pipeline/research-stage.js";
import {
  classifyEntryPoint,
  createCheckSandbox,
  deriveStubPath,
  materializeContractStubs,
  proveRedBeforeGreen,
  type AcceptanceCheckSpec,
} from "../../src/execution/acceptance-checks.js";
import { openCanvasDaemonSession } from "../../src/canvas/session.js";
import { createHarnessDaemon } from "../../src/bootstrap/daemon-server.js";
import { readSessionToken } from "../../src/bootstrap/session-token.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";
import { PipeClient, tempProfile, uniquePipe } from "../bootstrap/support.js";

const cleanups: Array<() => Promise<void> | void> = [];
const tempDirs: string[] = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) {
    await fn();
  }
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
    stack: [{ name: "Next.js", version: "15", boundary: "SSR storefront & API routes" }],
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
  };
}

describe("Zero-token Offline Lifecycle E2E Replay (Workstreams 1-5)", () => {
  it("Workstream 1: preserves colliding project-local critic questions and loads real rules-seams corpus without warnings", () => {
    const rawCriticJson = JSON.stringify({
      questions: [
        {
          criterion_id: "project.shopswipe",
          question_id: "Q-PROJ-1",
          title: "Product supply model",
          question: "Who supplies products in the SwipeMatch deck?",
          why_it_matters: "Determines seller onboarding vs seeded catalog.",
          risk_tier: "high",
          options: [
            { id: "curated", label: "Admin-curated catalog", consequence: "Single vendor feed", recommended: true },
            { id: "sellers", label: "Third-party sellers", consequence: "Requires seller onboarding", recommended: false },
          ],
        },
        {
          criterion_id: "project.shopswipe",
          question_id: "Q-PROJ-2",
          title: "Over-budget swipe behavior",
          question: "What happens when a user swipes right on an over-budget item?",
          why_it_matters: "Core game loop and price secrecy rule.",
          risk_tier: "critical",
          options: [
            { id: "toast", label: "Show over-budget toast without exact price", consequence: "Instant feedback", recommended: true },
            { id: "silent", label: "Silently drop", consequence: "Keeps price hidden", recommended: false },
          ],
        },
        {
          criterion_id: "project.shopswipe",
          question_id: "Q-PROJ-3",
          title: "Server-side price stripping",
          question: "Should product prices be stripped from swipe API responses?",
          why_it_matters: "Prevents devtools price leak.",
          risk_tier: "critical",
          options: [
            { id: "server_strip", label: "Strip price on server DTO", consequence: "True secrecy", recommended: true },
            { id: "client_hide", label: "Hide in UI only", consequence: "Faster but inspectable", recommended: false },
          ],
        },
      ],
    });
    const drops: string[] = [];
    const parsed = parseProjectLocalCriticOutput(
      JSON.parse(rawCriticJson),
      new Set(["product.purpose", "auth.needed"]),
      [],
      (drop) => drops.push(drop.reason),
    );
    expect(parsed.questions.length).toBe(3);
    expect(new Set(parsed.questions.map((q) => q.criterion_id)).size).toBe(3);
    expect(drops).toEqual([]);

    const loaded = loadCorpusPacks(repositoryCorpusRoot());
    expect(loaded.seams.length).toBeGreaterThan(0);
    expect(loaded.rules.length).toBeGreaterThan(0);
  });

  it("classifies stream_terminated and retries architecture at deepseek-flash without dropping max", async () => {
    const adapter = new OpenAICompatibleChatAdapter();
    let fetchAttempt = 0;
    const streamDropFetch: typeof fetch = async () => {
      fetchAttempt += 1;
      if (fetchAttempt === 1) {
        const encoder = new TextEncoder();
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"reasoning_content":"planning..."}}]}\n\n'));
            controller.error(new TypeError("terminated"));
          },
        });
        return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
      }
      const sse = [
        'data: {"choices":[{"delta":{"content":"{\\"ok\\":true}"}}]}\n\n',
        'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":5}}\n\n',
        "data: [DONE]\n\n",
      ].join("");
      return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
    };

    let caughtKind: string | null = null;
    try {
      for await (const ev of adapter.stream(
        {
          model: "deepseek-flash",
          profile: {
            id: "deepseek-flash",
            provider: "deepseek",
            family: "deepseek",
            contextWindow: 128_000,
            maxOutputTokens: 393_216,
            editFormat: "whole_file",
            supportsParallelToolCalls: false,
            supportsReasoningReplay: false,
            supportsStreamingToolArgs: true,
            toolCallReliabilityTier: "medium",
            supportsPromptCaching: true,
            supportsToolCalling: true,
            smallContext: false,
            routeConstraints: {
              protocol: "openai_compatible_chat",
              allowedRoutes: ["api_key"],
              requiresStoreFalse: false,
              requiresStreamTrue: true,
              omitPreviousResponseId: true,
              omitMaxOutputTokens: false,
              omitTemperature: true,
              functionToolsOnly: true,
              hostedToolsForbidden: true,
            },
          },
          route: "api_key",
          prefix: { zone1: "sys", zone2: "z2" },
          messages: [{ role: "user", text: "hi" }],
          tools: [],
          replayItems: [],
          reservedOutputTokens: 1_024,
          clientRequestId: "req-1",
          idempotencyKey: "idem-1",
          store: false,
          reasoningEffort: "max",
        },
        {
          baseUrl: "https://api.deepseek.com/v1",
          apiKey: "sk-test",
          idleTimeoutMs: 5_000,
          signal: new AbortController().signal,
          fetchImpl: streamDropFetch,
        },
      )) {
        if (ev.type === "error") caughtKind = ev.error.kind;
      }
    } catch (error) {
      if (error instanceof NormalizedModelError) caughtKind = error.kind;
    }
    expect(caughtKind).toBe("stream_terminated");

    const gwEfforts: string[] = [];
    const gwFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as { reasoning_effort?: string };
      gwEfforts.push(String(body.reasoning_effort ?? "unset"));
      if (gwEfforts.length === 1) {
        const encoder = new TextEncoder();
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"reasoning_content":"planning..."}}]}\n\n'));
            controller.error(new TypeError("terminated"));
          },
        });
        return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
      }
      const sseOk = [
        `data: ${JSON.stringify({ choices: [{ delta: { content: JSON.stringify(twoWaveSkeleton()) } }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [{ finish_reason: "stop", delta: {} }], usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 } })}\n\n`,
        "data: [DONE]\n\n",
      ].join("");
      return new Response(sseOk, { status: 200, headers: { "content-type": "text/event-stream" } });
    };
    const gw = createModelGateway({
      providerOverride: { provider: "deepseek", apiKey: "sk-test-gw" },
      fetchImpl: gwFetch,
    });
    const turn = await gw.completeRoleTurn("planner", {
      zone2: "Return JSON",
      messages: [{ role: "user", text: "Architect SwipeMatch" }],
      expectJson: true,
      taskProfile: { kind: "architecture", criticality: "critical" },
    });
    expect(gwEfforts).toEqual(["max", "max"]);
    expect(turn.parsed).toBeTruthy();

    // ResearchStage: Firebase curated URL (not nodejs.org/api/firebase) + 0 LLM calls when fetches 404
    const profileDir = makeTempDir("research-prof");
    const wsDir = makeTempDir("research-ws");
    const runtime = new ProjectRuntimeManager({ profileDir });
    cleanups.push(() => runtime.close());
    const proj = await runtime.createProject({ workspaceDir: wsDir, title: "SwipeMatch", workItemId: "WI-SM" });
    bindKnowledgeGraph(proj.stateDb);

    const fetchedUrls: string[] = [];
    let researcherCalls = 0;
    const research = new ResearchStage({
      network: "enabled",
      fetcher: {
        async fetchDocs(url) {
          fetchedUrls.push(url);
          return { ok: false, code: "fetch_failed", reason: "http_404", url };
        },
        async fetchCleanDoc(url) {
          fetchedUrls.push(url);
          return { ok: false, code: "fetch_failed", reason: "http_404", url };
        },
      },
      model: {
        async complete() {
          researcherCalls += 1;
          return { text: "{}" };
        },
      },
    });
    await research.run({
      stateDb: proj.stateDb,
      workItemId: proj.workItemId,
      projectId: proj.projectId,
      expandedSpec: {
        workItemId: proj.workItemId,
        projectId: proj.projectId,
        title: "SwipeMatch",
        profile: "web_saas",
        decisions: [
          {
            id: "D-stack",
            criterionId: "constraints.stack_preferences",
            title: "Stack",
            value: "Next.js, Firebase Auth, Firestore, Stripe checkout",
            basis: "explicit",
            specNodeId: "D-stack",
          },
        ],
        requirements: [
          {
            id: "REQ-CHECKOUT",
            text: "Checkout with Stripe",
            earsText: "When a user clicks Buy Now, the system shall create a Stripe checkout session.",
            basis: "explicit",
          },
        ],
        cells: [],
        touches: ["route", "interactive_ui"],
      } as never,
      network: "enabled",
    });
    expect(fetchedUrls.some((u) => u.includes("firebase.google.com") || u.includes("stripe.com"))).toBe(true);
    expect(fetchedUrls.some((u) => u.includes("nodejs.org/api/firebase"))).toBe(false);
    expect(researcherCalls).toBe(0);
  });

  it("Workstream 3: synthesizes and plans BOTH Wave 1 and Wave 2 before ApprovalGate with rich writePaths", async () => {
    const rootDir = makeTempDir("multiwave-state");
    const wsDir = path.join(rootDir, "ws");
    const stateDb = openProjectStateDb({ projectId: "proj-multiwave", rootDir });
    cleanups.push(() => {
      if (!stateDb.isClosed()) stateDb.close();
    });
    const canvasSession = openCanvasDaemonSession({ state: stateDb, profileDir: path.join(rootDir, "profile") });
    cleanups.push(() => canvasSession.close());

    const skeleton = twoWaveSkeleton();
    const archStage = new ArchitectureStage({
      stateDb,
      canvasSession,
      model: new FakeModelAdapter([JSON.stringify(skeleton)]),
      now: () => 1_700_000_000_000,
    });
    const archRes = await archStage.run({
      projectId: "proj-multiwave",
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
      projectId: "proj-multiwave",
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
    const catalogSpec = inputs.features.find((f) => f.id === "F-Catalog");
    const checkoutSpec = inputs.features.find((f) => f.id === "F-Checkout");
    expect(catalogSpec?.writePaths).toContain("src/catalog/**");
    expect(catalogSpec?.endpoints?.[0]?.path).toBe("/api/catalog");
    expect(checkoutSpec?.dependsOn).toEqual(["F-Catalog"]);

    const planning = new PlanningStage({ stateDb, workspaceDir: wsDir, now: () => 1_700_000_000_200 });
    const planRes = await planning.run({
      projectId: "proj-multiwave",
      projectKind: "web_saas",
      architecture: archRes.lockedSkeleton,
      features: inputs.features,
      requirements: inputs.requirements,
      contracts: inputs.contracts,
      entities: inputs.entities,
      stackOverview: "Next.js + Firebase + Stripe",
    });
    if (!planRes.ok) {
      throw new Error(`Planning failed (${planRes.reason}): ${planRes.message}`);
    }
    expect(planRes.masterPlan.waves.length).toBeGreaterThanOrEqual(2);
    expect(planRes.compiledTasks.some((t) => t.featureId === "F-Catalog" && t.waveIndex === 1)).toBe(true);
    expect(planRes.compiledTasks.some((t) => t.featureId === "F-Checkout" && t.waveIndex === 2)).toBe(true);
    const masterPlanMd = fs.readFileSync(path.join(planRes.exportedFiles.plansDir, "master-plan.md"), "utf8");
    expect(masterPlanMd).toContain("## Wave 1 Compiled Tasks");
    expect(masterPlanMd).toContain("## Wave 2 Compiled Tasks");

    // Pre-code approval gate must block Start build until explicit approval
    const gate = new ApprovalGateStore(stateDb, () => 1_700_000_000_300);
    gate.prepareForPreview({
      planId: planRes.masterPlan.planId,
      workItemId: "WI-MW",
      estimatedCostMicroUsd: 100_000n,
      taskCount: planRes.compiledTasks.length,
    });
    expect(gate.canStartBuild().allowed).toBe(false);
  }, 60_000);

  it("Workstream 4: dispatches HTTP/UI checks cleanly without ENOENT/SyntaxError and exposes sandbox opt-in RPC", async () => {
    const apiSpec: AcceptanceCheckSpec = {
      checkId: "chk-api-checkout",
      checkVersion: 1,
      requirementId: "REQ-CHECKOUT",
      visibility: "visible",
      kind: "api",
      surface: "api",
      entryPoint: "POST /api/checkout",
      input: '{"amount":100}',
      expected: 201,
      assertion: "POST /api/checkout returns 201",
    };
    const uiSpec: AcceptanceCheckSpec = {
      checkId: "chk-ui-swipe",
      checkVersion: 1,
      requirementId: "REQ-CATALOG",
      visibility: "visible",
      kind: "ui",
      surface: "browser",
      entryPoint: "role=button[name=Like]",
      input: "click",
      expected: "Liked",
      assertion: "Button shows Liked",
    };
    expect(classifyEntryPoint(apiSpec.entryPoint, apiSpec.surface)).toBe("http_route");
    expect(classifyEntryPoint(uiSpec.entryPoint, uiSpec.surface)).toBe("ui_selector");

    const ws = makeTempDir("checks");
    const sandbox = createCheckSandbox({ dataDir: ws, projectId: "test", runUnsandboxed: true, unsandboxedOptIn: true });
    cleanups.push(() => sandbox.engine.close());
    const stubRel = deriveStubPath(apiSpec, ws);
    expect(stubRel).toBe("src/app/api/checkout/route.ts");

    const stubs = materializeContractStubs(ws, [apiSpec, uiSpec]);
    expect(stubs.length).toBe(2);
    const rbg = await proveRedBeforeGreen({
      checks: [apiSpec, uiSpec],
      runner: sandbox.runner,
      baseCheckoutPath: ws,
      attemptId: "att-ws4",
    });
    expect(rbg.ok).toBe(true);

    // Verify project.setSandboxOptIn RPC & snapshot section on real HarnessdServer
    const profile = tempProfile("sandbox-rpc");
    cleanups.push(() => fs.rmSync(profile, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }));
    const pipe = uniquePipe("sandbox-rpc");
    const daemon = createHarnessDaemon({
      profileDir: profile,
      pipePath: pipe,
      daemonVersion: "0.0.0",
      sandboxTier: "C",
      idleMs: 30_000,
      handshakeMs: 5_000,
      simTask: false,
      simStepMs: 40,
      diffNote: "sandbox opt-in rpc test",
      largeDiffBytes: 0,
    });
    await daemon.start();
    cleanups.push(() => daemon.shutdown("test"));
    const token = readSessionToken(path.join(profile, "session.token"));
    const client = await PipeClient.connect(pipe, token);
    cleanups.push(() => client.close());

    const optedIn = (await client.request("project.setSandboxOptIn", { enabled: true })) as {
      ok: boolean;
      unsandboxedOptIn: boolean;
    };
    expect(optedIn.ok).toBe(true);
    expect(optedIn.unsandboxedOptIn).toBe(true);

    const snap = (await client.request("snapshot.get", {})) as {
      sections?: { sandbox?: { unsandboxedOptIn?: boolean } };
    };
    expect(snap.sections?.sandbox?.unsandboxedOptIn).toBe(true);
  });
});
