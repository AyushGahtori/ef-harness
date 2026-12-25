// covers: planning.docs — model-authored architecture, feature and plan documents replace the rendered files only when valid
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { openProjectStateDb, type ProjectStateDb } from "@ef-harness/db";
import {
  DESIGN_DOC_PROMPT_VERSION,
  DESIGN_DOC_ROLE_PROMPT,
  DESIGN_DOC_STYLE_GUIDE,
  DESIGN_DOC_TEMPLATES,
  type DesignDocumentKind,
  type GoldPlanInput,
} from "@ef-harness/planner";
import { tempDir } from "@ef-harness/test-kit";
import { authorDesignDocuments, needsAuthoredDocuments } from "../../src/pipeline/planning-doc-author.js";
import type {
  GatewayRole,
  GatewayTurnInput,
  GatewayTurnResult,
  ModelGateway,
} from "../../src/models/model-gateway.js";
import { ModelSessions, type SessionGateway } from "../../src/models/model-session.js";
import type { ModelSessionStore } from "../../src/models/model-session-store.js";

const SENTENCE =
  "A reader can follow the user action, the data it writes, the contract it calls and the visible result without opening another file, which is the point of writing this section down for the next engineer.";

const dbs: ProjectStateDb[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
});

function check(id: string, entryPoint: string): Record<string, unknown> {
  return {
    id,
    kind: "api",
    requirementIds: [],
    visibility: "visible",
    entryPoint,
    example: { input: "{}", expected: "200", assertion: "expect(res.status).toBe(200);" },
  };
}

function planInput(): GoldPlanInput {
  const leaf = {
    id: "auth-login",
    goal: "Sign users in",
    writeScope: ["src/auth/login.ts"],
    files: ["src/auth/login.ts"],
    touches: ["route"],
    requirementIds: ["REQ-1"],
    dependsOn: [],
    level: "Junior",
    behaviors: ["A user can sign in"],
    taskType: "leaf",
    integrationSlot: null,
    contractIds: [],
    entityIds: [],
    exports: [],
    consumes: [],
    checks: [check("CHK-1", "POST /api/auth/login")],
  };
  const integration = {
    ...leaf,
    id: "auth-int",
    goal: "Wire authentication",
    writeScope: ["src/auth/index.ts"],
    files: ["src/auth/index.ts"],
    requirementIds: [],
    dependsOn: ["auth-login"],
    behaviors: ["Authentication routes are wired"],
    taskType: "feature_integration",
    integrationSlot: "096",
    checks: [],
  };
  const featurePlans = [
    {
      schema: "feature-planner@1",
      featureId: "F-Auth",
      tasks: [leaf],
      integration,
      journeyCheck: check("J-AUTH", "POST /api/auth/login"),
    },
  ];
  const masterPlan = {
    schema: "master-planner@1",
    payloadVersion: 1,
    planId: "mp-test",
    projectId: "p1",
    projectKind: "web_saas",
    brownfield: false,
    createdAt: 1,
    currency: "usd",
    currencyCode: "USD",
    connectionId: null,
    totalUnits: 1_000n,
    costPerLeafUnits: 1n,
    breadthCap: 1,
    capabilities: { database: false, auth: false, ui: false },
    walkingSkeletonFeatureId: "F-Auth",
    walkingSkeletonSource: "explicit",
    phase0: [],
    omittedPhase0: [],
    waves: [
      {
        index: 1,
        kind: "feature",
        featureIds: ["F-Auth"],
        dependsOn: [],
        status: "planned",
        projected: null,
        leafTasks: [{ id: "auth-login" }],
        weightTasks: 1,
      },
    ],
    completionWave: {
      id: "completion",
      kind: "completion",
      ownerTask: "101",
      index: 2,
      dependsOn: [],
      status: "projected",
      leafTasks: [],
      projected: { taskCount: { min: 1, max: 1 }, costUnits: { min: 0n, max: 0n } },
    },
    features: [
      {
        id: "F-Auth",
        title: "Authentication",
        dependsOn: [],
        active: true,
        verticalSlice: true,
        specItems: 1,
        screens: 0,
        endpoints: 1,
        estimatedLeafTasks: null,
        estimatedCostUnits: null,
      },
    ],
    inactiveFeatureIds: [],
    allocation: {
      currency: "usd",
      totalUnits: 1_000n,
      envelopes: {
        research: 0n,
        architecture: 0n,
        planning: 0n,
        integration_review: 0n,
        final_audit: 0n,
        build: 0n,
      },
      paperworkUnits: 1_000n,
      buildUnits: 0n,
      buckets: [],
    },
  } as unknown as NonNullable<GoldPlanInput["masterPlan"]>;
  return {
    nodes: [
      {
        id: "F-Auth",
        kind: "feature",
        title: "Authentication",
        text: "",
        status: "active",
        fields: { names: [{ kind: "http_route", value: "/api/auth/login" }], owns: [] },
      },
      {
        id: "D-purpose",
        kind: "decision",
        title: "Product purpose",
        text: "Let a user sign in.",
        status: "active",
        fields: { basis: "explicit" },
      },
    ],
    draft: {
      conventions: ["Errors use the shared error envelope."],
      error_envelope: "Errors use code, message and details.",
      stack: [{ name: "TypeScript", version: "5", boundary: "All packages." }],
      product: {
        problem: "A user needs to sign in.",
        users: "A signed-in user.",
        non_goals: ["No public signup."],
      },
    },
    featurePlans,
    tasks: [],
    masterPlan,
  };
}

function plansDir(): string {
  const dir = path.join(tempDir("doc-author"), "plans");
  fs.mkdirSync(path.join(dir, "features"), { recursive: true });
  fs.mkdirSync(path.join(dir, "tasks"), { recursive: true });
  fs.mkdirSync(path.join(dir, "diagrams"), { recursive: true });
  fs.writeFileSync(path.join(dir, "ARCHITECTURE.md"), "STUB_ARCHITECTURE\n", "utf8");
  fs.writeFileSync(path.join(dir, "master-plan.md"), "STUB_PLAN\n", "utf8");
  fs.writeFileSync(path.join(dir, "features", "F-Auth.md"), "STUB_FEATURE\n", "utf8");
  fs.writeFileSync(path.join(dir, "tasks", "001-auth-login.md"), "STUB_TASK\n", "utf8");
  return dir;
}

function stateDb(): ProjectStateDb {
  const db = openProjectStateDb({
    projectId: `proj-doc-author-${randomUUID()}`,
    rootDir: tempDir("doc-author-state"),
    appVersion: "0.0.0",
  });
  dbs.push(db);
  return db;
}

function initialParts(instruction: string): {
  path: string;
  facts: Record<string, unknown>;
  title: string;
} {
  const pathLine = /The file path will be ([^\n]+)\n/.exec(instruction);
  if (pathLine === null) throw new Error("test instruction has no file path");
  const rawPath = pathLine[1]!.trim();
  const filePath = rawPath.endsWith(".") ? rawPath.slice(0, -1) : rawPath;
  const titleMatch = /titled "([^"]+)" for the project/.exec(instruction);
  const factsMatch = /<document_facts>\n([\s\S]*?)\n<\/document_facts>/.exec(instruction);
  if (factsMatch === null) throw new Error("test instruction has no facts block");
  return {
    path: filePath,
    facts: JSON.parse(factsMatch[1]!) as Record<string, unknown>,
    title: titleMatch?.[1] ?? "Generated document",
  };
}

function kindOf(filePath: string): DesignDocumentKind {
  if (filePath === "ARCHITECTURE.md") return "architecture";
  if (filePath === "master-plan.md") return "plan";
  return "feature";
}

/** A complete document in the shape the author is told to produce, using the real link paths from the facts. */
function goodDocumentFromInstruction(instruction: string): string {
  const { path: filePath, facts, title } = initialParts(instruction);
  const kind = kindOf(filePath);
  const paths = facts.paths as {
    architecture: string;
    plan: string;
    features: Record<string, string>;
    tasks: Record<string, string>;
    diagrams: Record<string, string>;
  };
  const first = (values: Record<string, string>): string => Object.values(values)[0] ?? "";
  const links =
    kind === "architecture"
      ? `[Features](${first(paths.features)}) · [Plan](${paths.plan}) · [Architecture graph](${first(paths.diagrams)})`
      : kind === "feature"
        ? `[Architecture](${paths.architecture}) · [Task](${first(paths.tasks)}) · [Dependency graph](${first(paths.diagrams)})`
        : `[Architecture](${paths.architecture}) · [Features](${first(paths.features)}) · [Task](${first(paths.tasks)}) · [Graph](${first(paths.diagrams)})`;
  const sections = DESIGN_DOC_TEMPLATES[kind]
    .map((heading) => `## ${heading}\n\n${SENTENCE}\n\n${SENTENCE}\n\n${SENTENCE}`)
    .join("\n\n");
  return `# ${title}\n\nThis document explains what the system is, who it serves and why a reader should care about the parts that follow. ${links}.\n\n${sections}\n`;
}

class FakeSessionGateway implements SessionGateway {
  readonly calls: { role: GatewayRole; input: GatewayTurnInput; initial: string; text: string }[] =
    [];
  attempts = 0;

  constructor(private readonly reply: (initial: string, allTexts: readonly string[]) => string) {}

  async completeRoleTurn(role: GatewayRole, input: GatewayTurnInput): Promise<GatewayTurnResult> {
    this.attempts += 1;
    const messages = [...(input.layout?.history ?? []), ...(input.layout?.volatile ?? [])];
    const allTexts = messages.map((message) => message.text);
    const initial = allTexts.find((text) => text.includes("The file path will be ")) ?? "";
    const text = this.reply(initial, allTexts);
    this.calls.push({ role, input, initial, text });
    return {
      role,
      provider: "deepseek" as GatewayTurnResult["provider"],
      model: "fake",
      text,
      usage: {
        inputTokens: 100,
        outputTokens: 100,
        cacheCreationInputTokens: 0,
        cacheReadInputTokens: 0,
        reasoningTokens: 0,
        totalTokens: 200,
        costMicroUsd: 0,
      },
      costMicroUsd: 0,
    };
  }
}

function modelGatewayFor(sessionGateway: SessionGateway): ModelGateway {
  return {
    sessions: (store: ModelSessionStore) => new ModelSessions(sessionGateway, store),
  } as unknown as ModelGateway;
}

async function run(sessionGateway: SessionGateway): Promise<{
  result: Awaited<ReturnType<typeof authorDesignDocuments>>;
  dir: string;
  logs: string[];
  activities: string[];
}> {
  const dir = plansDir();
  const logs: string[] = [];
  const activities: string[] = [];
  const result = await authorDesignDocuments({
    stateDb: stateDb(),
    modelGateway: modelGatewayFor(sessionGateway),
    now: () => 1_000,
    plansDir: dir,
    input: planInput(),
    revision: "rev-1",
    projectTitle: "Test product",
    signal: undefined,
    onLog: (level, msg) => logs.push(`${level}:${msg}`),
    onPipelineActivity: (event) => activities.push(`${event.status ?? ""}:${event.text}`),
  });
  return { result, dir, logs, activities };
}

describe("model-authored design documents", () => {
  it("are not paid for on a small app: the documents rendered from the plan are kept", () => {
    expect(needsAuthoredDocuments(2, 15)).toBe(false);
    expect(needsAuthoredDocuments(3, 30)).toBe(false);
    expect(needsAuthoredDocuments(4, 12)).toBe(true);
    expect(needsAuthoredDocuments(2, 31)).toBe(true);
  });

  it("replaces architecture, feature and plan documents while leaving task files alone", async () => {
    const gateway = new FakeSessionGateway((initial) => goodDocumentFromInstruction(initial));
    const { result, dir, logs, activities } = await run(gateway);

    expect(result.authored).toEqual(["ARCHITECTURE.md", "features/F-Auth.md", "master-plan.md"]);
    expect(result.fallback).toEqual([]);
    expect(result.skipped).toBeNull();
    expect(fs.readFileSync(path.join(dir, "ARCHITECTURE.md"), "utf8")).toContain(
      "# Test product architecture",
    );
    expect(fs.readFileSync(path.join(dir, "features", "F-Auth.md"), "utf8")).toContain(
      "# Authentication",
    );
    expect(fs.readFileSync(path.join(dir, "master-plan.md"), "utf8")).toContain(
      "# Test product implementation plan",
    );
    expect(fs.readFileSync(path.join(dir, "tasks", "001-auth-login.md"), "utf8")).toBe(
      "STUB_TASK\n",
    );

    expect(gateway.calls).toHaveLength(3);
    for (const call of gateway.calls) {
      expect(call.role).toBe("narrativeWriter");
      expect(call.input.promptVersion).toBe(DESIGN_DOC_PROMPT_VERSION);
      expect(call.input.layout?.role).toBe(DESIGN_DOC_ROLE_PROMPT);
      expect(call.input.layout?.stageGuide).toBe(DESIGN_DOC_STYLE_GUIDE);
      expect(JSON.stringify(call.input.layout?.snapshot?.body)).toContain("Authentication");
      expect(call.initial).toContain("<document_facts>");
      expect(call.initial).toContain('"paths"');
      // Cost controls: low/off reasoning effort, capped output tokens, non-critical profile.
      expect(["off", "low"]).toContain(call.input.reasoningEffort);
      expect(call.input.maxOutputTokens).toBeLessThanOrEqual(6_144);
      expect(call.input.taskProfile?.criticality).toBe("normal");
    }
    expect(logs).toEqual(expect.arrayContaining(["info:planning.docs.authored"]));
    expect(
      activities.some((line) => line.startsWith("done:") && line.includes("ARCHITECTURE.md")),
    ).toBe(true);
  });

  it("asks only for the documents whose facts changed, and writes the others back", async () => {
    const gateway = new FakeSessionGateway((initial) => goodDocumentFromInstruction(initial));
    const db = stateDb();
    const write = async (input: GoldPlanInput): Promise<string> => {
      const dir = plansDir();
      await authorDesignDocuments({
        stateDb: db, modelGateway: modelGatewayFor(gateway), now: () => 1_000, plansDir: dir, input,
        revision: "rev-1", projectTitle: "Test product", signal: undefined, onLog: undefined, onPipelineActivity: undefined,
      });
      return dir;
    };
    await write(planInput());
    const same = await write(planInput());
    expect(gateway.calls).toHaveLength(3);
    expect(fs.readFileSync(path.join(same, "features", "F-Auth.md"), "utf8")).toContain("# Authentication");
    const before = planInput();
    await write({ ...before, draft: { ...(before.draft as object), product: { problem: "A user needs to sign in.", users: "Staff only.", non_goals: ["No public signup."] } } });
    const again = gateway.calls.map((call) => initialParts(call.initial).path).slice(3);
    expect(again).toContain("ARCHITECTURE.md");
    expect(again).not.toContain("features/F-Auth.md");
  });

  it("retries once with the validation problems and accepts the repaired Markdown", async () => {
    const seen = new Map<string, number>();
    const gateway = new FakeSessionGateway((initial) => {
      const filePath = initialParts(initial).path;
      const count = (seen.get(filePath) ?? 0) + 1;
      seen.set(filePath, count);
      return count === 1 ? "# Thin\n\nToo short.\n" : goodDocumentFromInstruction(initial);
    });
    const { result, dir, logs } = await run(gateway);

    expect(result.authored).toEqual(["ARCHITECTURE.md", "features/F-Auth.md", "master-plan.md"]);
    expect(result.fallback).toEqual([]);
    expect(gateway.calls).toHaveLength(6);
    expect(gateway.calls.some((call) => call.text.startsWith("# Thin"))).toBe(true);
    expect(logs).toEqual(expect.arrayContaining(["info:planning.docs.repair"]));
    expect(fs.readFileSync(path.join(dir, "ARCHITECTURE.md"), "utf8")).toContain(
      "# Test product architecture",
    );
  });

  it("keeps the deterministic files when the model misses the contract twice", async () => {
    const gateway = new FakeSessionGateway(() => "# Thin\n\nToo short.\n");
    const { result, dir } = await run(gateway);

    expect(result.authored).toEqual([]);
    expect(result.fallback.map((item) => item.path)).toEqual([
      "ARCHITECTURE.md",
      "features/F-Auth.md",
      "master-plan.md",
    ]);
    expect(gateway.calls).toHaveLength(6);
    expect(fs.readFileSync(path.join(dir, "ARCHITECTURE.md"), "utf8")).toBe("STUB_ARCHITECTURE\n");
    expect(fs.readFileSync(path.join(dir, "features", "F-Auth.md"), "utf8")).toBe("STUB_FEATURE\n");
    expect(fs.readFileSync(path.join(dir, "master-plan.md"), "utf8")).toBe("STUB_PLAN\n");
  });

  it("stops after the first hard model error and keeps every deterministic file", async () => {
    const gateway = new FakeSessionGateway(() => {
      throw new Error("provider unreachable");
    });
    const { result, dir } = await run(gateway);

    expect(result.authored).toEqual([]);
    expect(gateway.attempts).toBe(1);
    expect(result.fallback.map((item) => item.path)).toEqual([
      "ARCHITECTURE.md",
      "features/F-Auth.md",
      "master-plan.md",
    ]);
    expect(result.fallback[0]?.problems[0]).toContain("the model call failed");
    expect(result.fallback[1]?.problems).toEqual(["skipped after an earlier model call failed"]);
    expect(fs.readFileSync(path.join(dir, "ARCHITECTURE.md"), "utf8")).toBe("STUB_ARCHITECTURE\n");
  });

  it("is a no-op without a model gateway", async () => {
    const dir = plansDir();
    const result = await authorDesignDocuments({
      stateDb: stateDb(),
      modelGateway: undefined,
      now: () => 1_000,
      plansDir: dir,
      input: planInput(),
      revision: "rev-1",
      projectTitle: "Test product",
      signal: undefined,
      onLog: undefined,
      onPipelineActivity: undefined,
    });
    expect(result.skipped).toBe("no model gateway");
    expect(result.authored).toEqual([]);
    expect(fs.readFileSync(path.join(dir, "ARCHITECTURE.md"), "utf8")).toBe("STUB_ARCHITECTURE\n");
  });

  it("closes parent and child sessions and skips when project budget is exhausted", async () => {
    const db = stateDb();
    const gateway = new FakeSessionGateway((initial) => goodDocumentFromInstruction(initial));
    const dir = plansDir();
    await authorDesignDocuments({
      stateDb: db,
      modelGateway: modelGatewayFor(gateway),
      now: () => 1_000,
      plansDir: dir,
      input: planInput(),
      revision: "rev-close",
      projectTitle: "Test product",
      signal: undefined,
      onLog: undefined,
      onPipelineActivity: undefined,
    });
    const openRows = db.writer.all("SELECT id FROM model_sessions WHERE status = 'open'");
    expect(openRows).toEqual([]);

    const exhaustedGateway = {
      sessions: (store: ModelSessionStore) => new ModelSessions(gateway, store),
      routingSummary: () => ({
        activeProvider: "deepseek",
        configured: true,
        roles: {},
        spentMicroUsd: 10_000_000,
        reservedMicroUsd: 0,
        capMicroUsd: 10_000_000,
      }),
    } as unknown as ModelGateway;
    const skipped = await authorDesignDocuments({
      stateDb: db,
      modelGateway: exhaustedGateway,
      now: () => 1_000,
      plansDir: plansDir(),
      input: planInput(),
      revision: "rev-budget",
      projectTitle: "Test product",
      signal: undefined,
      onLog: undefined,
      onPipelineActivity: undefined,
    });
    expect(skipped.skipped).toBe("project budget exhausted");
    expect(skipped.authored).toEqual([]);
  });
});
