import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openProjectStateDb } from "@ef-harness/db";
import { DepthSession, type DepthCatalogEntry } from "@ef-harness/discovery";
import {
  deterministicFeaturePlan,
  deterministicOracle,
  type PlannerOracleModel,
} from "@ef-harness/planner";
import type { DocFetchOutcome, FeatureResearcherModel, SecureDocFetcherPort } from "@ef-harness/research-engine";
import { LiveActivityBuffer } from "../../src/diagnostics/live-activity.js";
import {
  acceptRecommendedNotice,
  shouldInvokeClarify,
} from "../../src/discovery/discovery-controller.js";
import { startProviderRelay, type ProviderRelay } from "../../src/models/provider-relay.js";
import { PlanningStage } from "../../src/pipeline/planning-stage.js";
import { FEATURE_RESEARCHER_SCHEMA_GUIDE, ResearchStage } from "../../src/pipeline/research-stage.js";
import type { ExpandedSpecArtifact } from "../../src/pipeline/spec-expansion-stage.js";

const closers: Array<() => void> = [];
const dirs: string[] = [];
const relays: ProviderRelay[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) close();
  for (const relay of relays.splice(0)) void relay.close();
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

describe("zero-token full lifecycle simulation", () => {
  it("delegates four recommended must-ask questions and skips clarify on Q-PROJ", () => {
    const questions = ["auth.roles", "product.workflow", "payments.collection", "privacy.retention"] as const;
    const catalog: DepthCatalogEntry[] = questions.map((criterionId, index) =>
      mustAskEntry(index === 2 ? "payments_side_effects" : "core_workflow", criterionId, `Question ${criterionId}`),
    );
    catalog.push(conflictEntry("product.conflict", "Conflicting requirement"));
    const session = new DepthSession({ catalog, stage: "mvp", title: "SwipeMatch" });
    closers.push(() => session.close());

    const heldByDefault = session.acceptAllRecommended({
      scope: "batch",
      criterionIds: [...questions],
    });
    expect(heldByDefault.delegatedCriterionIds).toEqual([]);
    expect(heldByDefault.held).toHaveLength(4);

    const accepted = session.acceptAllRecommended({
      scope: "batch",
      criterionIds: [...questions, "product.conflict"],
      includeMustAsk: true,
    });
    expect(accepted.delegatedCriterionIds.sort()).toEqual([...questions].sort());
    expect(accepted.held.map((item) => item.criterionId)).toEqual(["product.conflict"]);
    for (const criterionId of questions) {
      expect(session.decision(criterionId).basis).toBe("delegated");
      expect(session.decision(criterionId).status).toBe("settled");
    }
    expect(session.decision("product.conflict").basis).toBeUndefined();
    expect(acceptRecommendedNotice(0, accepted.held)).toBe(
      "1 conflict question(s) require your explicit choice before proceeding.",
    );
    expect(shouldInvokeClarify("Q-PROJ-swipe-1", true, true, true, true)).toBe(false);
    expect(shouldInvokeClarify("Q-CORE-auth", true, true, true, true)).toBe(true);
    expect(shouldInvokeClarify("Q-PAY-checkout", true, true, true, true)).toBe(true);
  });

  it("caps a 120 KB research document and logs an empty extraction", async () => {
    const quote = "Stripe PaymentIntents confirm a card payment and return a status.";
    const filler = "x".repeat(120_000);
    const html = `<article><p>${quote}</p>${filler}SENTINEL_PAST_CAP</article>`;
    expect(html.length).toBeGreaterThan(120_000);
    const prompts: string[] = [];
    const logs: string[] = [];
    const fetcher: SecureDocFetcherPort = {
      async fetchDocs(url): Promise<DocFetchOutcome> {
        return {
          ok: true,
          result: {
            url,
            finalUrl: url,
            fetchedAt: "2026-12-03T00:00:00.000Z",
            detectedVersion: "1.0.0",
            sha256: "doc",
            truncated: false,
            originalChars: html.length,
            markdown: html,
            wrappedDataBlock: html,
            fromCache: false,
            html,
          },
        };
      },
    };
    const model: FeatureResearcherModel = {
      async complete(prompt) {
        const serialized = JSON.stringify(prompt);
        prompts.push(serialized);
        return {
          tokens: 10,
          output: {
            id: "RS-stripe",
            topic: prompt.topic,
            claims: [
              {
                id: "RF-stripe",
                text: quote,
                source: {
                  url: "https://docs.stripe.com/api",
                  fetched: "2026-12-03",
                  quote,
                },
                confidence: "high",
              },
            ],
            constraints: [],
            edge_cases: [],
            failure_modes: [],
            open_contradictions: [],
          },
        };
      },
    };
    const root = tempDir("ef-research-sim-");
    const stateDb = openProjectStateDb({ projectId: "swipematch-research", rootDir: root });
    closers.push(() => {
      if (!stateDb.isClosed()) stateDb.close();
    });
    const stage = new ResearchStage({
      fetcher,
      model,
      now: () => Date.parse("2026-12-03T00:00:00.000Z"),
      onLog: (level, message) => logs.push(`${level}:${message}`),
    });
    const result = await stage.run({
      stateDb,
      workItemId: "WI-SWIPE",
      projectId: "swipematch-research",
      expandedSpec: stripeSpec(),
    });
    expect(result.status).toBe("complete");
    if (result.status !== "complete") return;
    expect(prompts.length).toBeGreaterThan(0);
    expect(prompts.every((prompt) => prompt.length <= 24 * 1024)).toBe(true);
    expect(prompts.every((prompt) => !prompt.includes("SENTINEL_PAST_CAP"))).toBe(true);
    expect(result.citations, JSON.stringify(result.diagnostics)).toHaveLength(1);
    expect(FEATURE_RESEARCHER_SCHEMA_GUIDE).toContain("verbatim");
    expect(FEATURE_RESEARCHER_SCHEMA_GUIDE).toContain("claims");

    const emptyRoot = tempDir("ef-research-empty-");
    const emptyDb = openProjectStateDb({ projectId: "swipematch-empty", rootDir: emptyRoot });
    closers.push(() => {
      if (!emptyDb.isClosed()) emptyDb.close();
    });
    const emptyStage = new ResearchStage({
      fetcher,
      model: { async complete() { return { tokens: 1, output: { nope: true } }; } },
      now: () => Date.parse("2026-12-03T00:00:00.000Z"),
      onLog: (level, message) => logs.push(`${level}:${message}`),
    });
    const empty = await emptyStage.run({
      stateDb: emptyDb,
      workItemId: "WI-SWIPE",
      projectId: "swipematch-empty",
      expandedSpec: stripeSpec(),
    });
    expect(empty.status).toBe("complete");
    if (empty.status === "complete") expect(empty.citations).toEqual([]);
    expect(logs).toContain("warn:research.extraction_empty");
  }, 60_000);

  it("keeps a rolling thinking tail, shows output progress, and stops the timer on failure or user wait", () => {
    const buffer = new LiveActivityBuffer({ now: () => 10_000 });
    buffer.applyEvent({
      type: "model.thinking.started",
      payload: {
        callId: "arch-1",
        projectId: "swipematch",
        stage: "architecture",
        role: "architect",
        feature: null,
        label: "Architecture",
        model: "deepseek-flash",
        reasoningEffort: "max",
        startedAt: 1_000,
      },
    });
    buffer.applyEvent({
      type: "model.thinking.delta",
      payload: {
        callId: "arch-1",
        projectId: "swipematch",
        stage: "architecture",
        textDelta: "r".repeat(200_000),
        elapsedMs: 68_000,
      },
    });
    let snap = buffer.snapshot("swipematch");
    expect(snap.thinkingBlocks[0]?.reasoningText).toHaveLength(32_000);
    expect(snap.thinkingBlocks[0]?.reasoningText.endsWith("r")).toBe(true);
    buffer.applyEvent({
      type: "model.thinking.delta",
      payload: {
        callId: "arch-1",
        projectId: "swipematch",
        stage: "architecture",
        textDelta: "z".repeat(100_000),
        elapsedMs: 90_000,
      },
    });
    buffer.applyEvent({
      type: "model.thinking.delta",
      payload: {
        callId: "arch-1",
        projectId: "swipematch",
        stage: "architecture",
        textDelta: "",
        outputChars: 40 * 1024,
        elapsedMs: 110_000,
      },
    });
    snap = buffer.snapshot("swipematch");
    expect(snap.thinkingBlocks[0]?.reasoningText).toHaveLength(32_000);
    expect(snap.thinkingBlocks[0]?.reasoningText.endsWith("z")).toBe(true);
    expect(snap.thinkingBlocks[0]?.outputChars).toBe(40 * 1024);
    expect(snap.isRunning).toBe(true);
    buffer.failRunning("swipematch");
    snap = buffer.snapshot("swipematch");
    expect(snap.isRunning).toBe(false);
    expect(snap.thinkingBlocks[0]?.status).toBe("failed");
  });

  it("repairs poisoned feature plans, colliding write scopes, and still emits the plan", async () => {
    const specs = swipeMatchSpecs();
    const repairNotes: string[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const model: PlannerOracleModel = {
      async complete(request) {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          await new Promise((resolve) => setTimeout(resolve, 20));
          const input = isRecord(request.input) ? request.input : {};
          if (typeof input.repairNote === "string") repairNotes.push(input.repairNote);
          const featureId = typeof input.featureId === "string" ? input.featureId : "";
          if (request.role === "feature-planner@1") {
            if (featureId === "F-Platform") return poisonPlan(input);
            const plan = deterministicFeaturePlan(request.input) as { tasks?: Record<string, unknown>[] };
            if ((featureId === "F-Feed" || featureId === "F-Chat") && plan.tasks?.[0]) {
              plan.tasks[0].files = ["src/shared/db.ts"];
              plan.tasks[0].write_scope = ["src/shared/db.ts"];
            }
            return plan;
          }
          if (featureId === "F-Platform") return poisonOracle();
          return deterministicOracle(request.input);
        } finally {
          inFlight -= 1;
        }
      },
    };
    const root = tempDir("ef-plan-sim-");
    const workspaceDir = path.join(root, "workspace");
    const stateDb = openProjectStateDb({ projectId: "swipematch", rootDir: root });
    closers.push(() => {
      if (!stateDb.isClosed()) stateDb.close();
    });
    const planning = new PlanningStage({
      stateDb,
      workspaceDir,
      now: () => 1_700_000_000_000,
      flightRecorder: undefined,
    });
    const result = await planning.run({
      projectId: "swipematch",
      projectKind: "web_saas",
      features: specs.features,
      requirements: specs.requirements,
      featureModel: model,
      maxLeafTasksTotal: 40,
    });
    if (!result.ok) {
      throw new Error(`Planning rejected (${result.reason}): ${result.message}`);
    }
    expect(result.featurePlans).toHaveLength(10);
    expect(result.traceability.passed).toBe(true);
    expect(result.compilation.ok).toBe(true);
    // Q04: a file outside the feature root is rejected while the plan is validated (and repaired), so
    // the colliding src/shared/db.ts never reaches graph compilation.
    expect(repairNotes.some((note) => note.includes("file_outside_feature_root") || note.includes("outside src/"))).toBe(true);
    expect(result.compiledTasks.length).toBeGreaterThan(0);
    expect(result.planPreview.preset.length).toBeGreaterThan(0);
    expect(fs.existsSync(result.exportedFiles.plansDir)).toBe(true);
    const shared = result.compiledTasks.filter((task) => task.writeScope.includes("src/shared/db.ts"));
    expect(shared).toEqual([]);
    expect(repairNotes.some((note) => note.includes("zero_assertions"))).toBe(true);
    expect(maxInFlight).toBeGreaterThanOrEqual(2);
  }, 120_000);

  it("Q04: the deterministic planner writes only under src/features/<slug>/", async () => {
    const specs = swipeMatchSpecs();
    const features = specs.features.map((feature) => ({ ...feature, writePaths: [`src/features/${feature.slug}/**`] }));
    const root = tempDir("ef-plan-roots-");
    const stateDb = openProjectStateDb({ projectId: "swipematch", rootDir: root });
    closers.push(() => {
      if (!stateDb.isClosed()) stateDb.close();
    });
    const planning = new PlanningStage({
      stateDb,
      workspaceDir: path.join(root, "workspace"),
      now: () => 1_700_000_000_000,
      flightRecorder: undefined,
    });
    const result = await planning.run({
      projectId: "swipematch",
      projectKind: "web_saas",
      features,
      requirements: specs.requirements,
      maxLeafTasksTotal: 40,
    });
    if (!result.ok) throw new Error(`Planning rejected (${result.reason}): ${result.message}`);
    const slugs = new Map(features.map((feature) => [feature.id, feature.slug]));
    const outside: string[] = [];
    for (const plan of result.featurePlans) {
      const rootPrefix = `src/features/${slugs.get(plan.featureId) ?? ""}/`;
      for (const task of [...plan.tasks, plan.integration]) {
        for (const file of task.files) if (!file.startsWith(rootPrefix) && !file.startsWith(`tests/${slugs.get(plan.featureId) ?? ""}/`)) outside.push(file);
      }
    }
    expect(outside).toEqual([]);
  }, 120_000);

  it("strips OpenCode token caps when DeepSeek thinking is enabled", async () => {
    const captured: string[] = [];
    const fetchImpl: typeof fetch = async (_url, init) => {
      const body = init?.body;
      const text =
        typeof body === "string"
          ? body
          : body instanceof Uint8Array
            ? Buffer.from(body).toString("utf8")
            : body
              ? Buffer.from(body as ArrayBuffer).toString("utf8")
              : "";
      captured.push(text);
      return new Response('{"id":"ok"}', { status: 200 });
    };
    const relay = await startProviderRelay({
      provider: "deepseek",
      apiKey: "vk-secret",
      upstreamBaseUrl: "https://api.deepseek.com/v1",
      basePath: "/v1",
      attemptTokens: () => ["tok-step5"],
      attemptPolicy: () => ({ model: "deepseek-flash", reasoningEffort: "high" }),
      fetchImpl,
    });
    relays.push(relay);
    const response = await fetch(`${relay.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer tok-step5" },
      body: JSON.stringify({
        model: "deepseek-flash",
        max_tokens: 4096,
        max_completion_tokens: 8192,
        temperature: 0.7,
        messages: [{ role: "user", content: "implement the platform client" }],
      }),
    });
    expect(response.status).toBe(200);
    const forwarded = JSON.parse(captured[0] ?? "{}") as Record<string, unknown>;
    expect(forwarded.thinking).toEqual({ type: "enabled" });
    expect(forwarded.reasoning_effort).toBe("high");
    expect(forwarded.max_tokens).toBeUndefined();
    expect(forwarded.max_completion_tokens).toBeUndefined();
    expect(forwarded.temperature).toBeUndefined();
  });
});

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function stripeSpec(): ExpandedSpecArtifact {
  return {
    projectId: "swipematch-research",
    workItemId: "WI-SWIPE",
    title: "SwipeMatch",
    touches: [],
    decisions: [
      {
        id: "D-stripe",
        criterionId: "payments.provider",
        title: "Card payments",
        value: "Use Stripe checkout",
        basis: "explicit",
        specNodeId: "REQ-PAY",
      },
    ],
  } as ExpandedSpecArtifact;
}

function swipeMatchSpecs() {
  const titles = [
    ["F-Platform", "platform", "Platform"],
    ["F-Feed", "feed", "Feed"],
    ["F-Chat", "chat", "Chat"],
    ["F-Profiles", "profiles", "Profiles"],
    ["F-Swipe", "swipe", "Swipe"],
    ["F-Matches", "matches", "Matches"],
    ["F-Auth", "auth", "Auth"],
    ["F-Payments", "payments", "Payments"],
    ["F-Notify", "notify", "Notify"],
    ["F-Settings", "settings", "Settings"],
  ] as const;
  const features = titles.map(([id, slug, title]) => ({
    id,
    slug,
    title,
    dependsOn: [] as string[],
    verticalSlice: true,
    surface: "web" as const,
    writePaths: [`src/${slug}/index.ts`],
  }));
  const requirements = titles.flatMap(([id, slug]) =>
    Array.from({ length: 15 }, (_, index) => {
      const ordinal = String(index + 1).padStart(2, "0");
      return {
        id: `REQ-${slug}-${ordinal}`,
        featureId: id,
        title: `${slug} behavior ${ordinal}`,
        ears: `When ${slug} behavior ${ordinal} runs, the app shall record outcome ${ordinal}.`,
        oracleSketch: `Outcome ${ordinal} is visible.`,
        touches: ["interactive_ui"] as const,
        kind: "ui" as const,
        entryPoint: `role=main[name=${slug}]`,
        files: [`src/${slug}/${ordinal}.ts`],
      };
    }),
  );
  return { features, requirements };
}

function poisonPlan(input: Record<string, unknown>): Record<string, unknown> {
  const requirements = Array.isArray(input.requirements) ? input.requirements : [];
  const requirementIds = requirements.flatMap((item) => (isRecord(item) && typeof item.id === "string" ? [item.id] : []));
  const leaf = (id: string, owns: string[]) => ({
    id,
    goal: "Serve the platform HTTP surface",
    write_scope: ["src/platform"],
    files: ["src/platform/http.ts"],
    touches: ["route"],
    requirements: owns,
    depends_on: [],
    level: "Junior",
    behaviors: ["Serve HTTP"],
    task_type: "leaf",
    checks: [
      {
        id: `check-${id}`,
        kind: "api",
        requirement_ids: owns,
        visibility: "visible",
        entry_point: "GET /api/platform/health",
        example: { input: { method: "GET" }, expected: "200", assertion: "the caller is greeted in plain English" },
      },
    ],
    integration_slot: null,
    contract_ids: [],
    entity_ids: [],
  });
  const journey = {
    id: "journey-platform",
    kind: "api",
    requirement_ids: [],
    visibility: "visible",
    entry_point: "GET /api/platform/health",
    example: { input: { method: "GET" }, expected: "200", assertion: "the journey works" },
  };
  return {
    schema: "feature-planner@1",
    tasks: [leaf("task-platform-a", requirementIds), leaf("task-platform-b", []), leaf("task-platform-c", [])],
    wiring_tasks: [],
    journey_check: journey,
    feature_integration: {
      id: "task-platform-int",
      goal: "Integrate the platform",
      write_scope: ["src/platform"],
      files: ["src/platform/http.ts"],
      touches: ["route"],
      requirements: [],
      depends_on: ["task-platform-a", "task-platform-b", "task-platform-c"],
      level: "Senior",
      behaviors: ["Wire the platform"],
      task_type: "feature_integration",
      checks: [
        {
          id: "check-platform-other",
          kind: "api",
          requirement_ids: [],
          visibility: "visible",
          entry_point: "GET /api/platform/health",
          example: { input: { method: "GET" }, expected: "200", assertion: "integration is fine" },
        },
      ],
      integration_slot: "096",
      contract_ids: [],
      entity_ids: [],
    },
  };
}

function poisonOracle(): Record<string, unknown> {
  return {
    schema: "oracle-author@1",
    held_back: [
      {
        check_id: "sealed-platform-happy",
        requirement_ids: ["REQ-platform-01"],
        input: "ok",
        expected: "200",
        rule_id: null,
        diversity: "happy",
        kind: "api",
        entry_point: "GET /api/platform/health",
        assertion: "looks fine",
      },
    ],
    rubrics: [{ check_id: "missing-rubric", criteria: "weak", threshold: "1" }],
  };
}

function mustAskEntry(mustAskClass: DepthCatalogEntry["mustAskClass"], criterionId: string, label: string): DepthCatalogEntry {
  return {
    criterionId,
    label,
    riskTier: "high",
    reworkCost: "hard",
    downstreamTaskCount: 1,
    options: [
      { id: "recommended", label: "Recommended" },
      { id: "other", label: "Other" },
    ],
    recommendations: (["prototype", "mvp", "production"] as const).map((stage) => ({
      stage,
      optionId: "recommended",
      rationale: "Recommended for this stage.",
      safeForLowerStage: stage !== "production",
    })),
    stageApplicability: { prototype: true, mvp: true, production: true },
    strongConventionStages: [],
    evidenceSettled: false,
    mustAskClass,
    domain: mustAskClass === "payments_side_effects" ? "payments" : "workflow",
    deploymentObvious: false,
    materialOptionDifference: true,
    conflict: false,
    highRiskSpecExpander: false,
    ambiguousBrownfield: false,
  };
}

function conflictEntry(criterionId: string, label: string): DepthCatalogEntry {
  return { ...mustAskEntry(null, criterionId, label), conflict: true };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
