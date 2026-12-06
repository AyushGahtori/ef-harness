import type { GoldPlanInput } from "../../src/views-export/gold-plans/types.js";
import type { MasterPlan } from "../../src/master-plan/types.js";

const FEATURES = [
  { id: "F-Platform", slug: "platform", title: "Platform", deps: [] as string[] },
  { id: "F-Auth", slug: "auth", title: "Auth", deps: ["F-Platform"] },
  { id: "F-Deck", slug: "deck", title: "Deck", deps: ["F-Auth"] },
  { id: "F-Checkout", slug: "checkout", title: "Checkout", deps: ["F-Deck"] },
] as const;

const node = (id: string, kind: string, title: string, text: string, fields: Record<string, unknown> = {}) => ({
  id,
  kind,
  title,
  text,
  status: "active",
  fields,
});

function check(id: string, kind: "api" | "unit", entry: string, input: string, expected: string, assertion: string) {
  return { id, kind, entryPoint: entry, exportName: "", example: { input, expected, assertion } };
}

function task(feature: (typeof FEATURES)[number], index: number, extra: Record<string, unknown>) {
  const slug = feature.slug;
  const files = [`src/features/${slug}/part-${String(index)}.ts`, `src/features/${slug}/part-${String(index)}.test.ts`];
  return {
    id: `${feature.id}-leaf-${String(index)}`,
    goal: `${feature.title} part ${String(index)}`,
    level: index === 0 ? "Junior" : "Mid",
    writeScope: files,
    files,
    touches: ["route", "authz"],
    requirementIds: [`REQ-${slug}-${String(index)}`],
    dependsOn: [] as string[],
    behaviors: [`${feature.title} part ${String(index)} returns the stored rows`, `${feature.title} part ${String(index)} refuses unknown ids`],
    taskType: "leaf",
    contractIds: [] as string[],
    entityIds: [] as string[],
    exports: [] as string[],
    checks: [
      check(`CHK-${slug}-${String(index)}`, "api", `GET /api/${slug}`, `GET /api/${slug}`, "200", "expect(res.status).toBe(200)"),
      check(`CHK-${slug}-${String(index)}-neg`, "api", `GET /api/${slug}`, "GET /api/" + slug + " with no session", "401", "expect(res.status).toBe(401)"),
    ],
    ...extra,
  };
}

export function swipeFixture(): GoldPlanInput {
  const contracts = FEATURES.map((feature) =>
    node(`contract:${feature.slug}`, "contract", feature.slug, "", {
      owner: feature.id,
      consumers: FEATURES.filter((other) => other.deps.includes(feature.id as never)).map((other) => other.id),
      route: `/api/${feature.slug}`,
      method: "GET",
      schema_text: `type ${feature.title}Row = { id: string; name: string }`,
      response_type: `{ rows: ${feature.title}Row[] }`,
      statuses: [
        { code: 200, when: `${feature.slug} rows exist` },
        { code: 401, error_code: "NO_SESSION", when: "the caller has no session" },
        { code: 404, error_code: "NOT_FOUND", when: `the ${feature.slug} id is unknown` },
      ],
    }),
  );
  const entities = FEATURES.map((feature) =>
    node(`entity:${feature.title}`, "entity", `${feature.slug}_rows`, "", {
      arch_role: "entity",
      table: `${feature.slug}_rows`,
      owner: feature.id,
      columns: [
        { name: "id", type: "TEXT", nullable: false, unique: true },
        { name: "status", type: "TEXT", nullable: false, default: "open", enum: ["open", "closed"] },
      ],
      append_only: feature.slug === "checkout",
    }),
  );
  const nodes = [
    ...contracts,
    ...entities,
    node("D-0001", "decision", "Storage", "Use SQLite for local development.", { basis: "explicit" }),
    node("ADR-1", "arch_node", "Why SQLite", "SQLite keeps setup free.", { arch_role: "adr", adr: true }),
    node("rule:tenant", "rule", "tenant", "Every query filters by the signed-in shopper.", { system_rule: true, scope_predicate: { any: ["route"], all: [] } }),
    node("flow:buy", "arch_node", "Buy", "", {
      arch_role: "flow",
      steps: [{ actor: "Shopper", action: "opens the deck", contract: "contract:deck" }],
      failure_modes: ["Card sold out: show the sold-out state"],
    }),
  ];
  const plans = FEATURES.map((feature, f) => ({
    featureId: feature.id,
    tasks: [0, 1].map((n) =>
      task(feature, n, {
        contractIds: [`contract:${feature.slug}`],
        entityIds: [`entity:${feature.title}`],
        exports: n === 0 ? [`${feature.slug}Service`] : [],
        dependsOn: n === 1 ? [`${feature.id}-leaf-0`] : f > 0 && n === 0 ? [`${FEATURES[f - 1]!.id}-int`] : [],
      }),
    ),
    integration: {
      ...task(feature, 9, { taskType: "feature_integration", requirementIds: [], dependsOn: [`${feature.id}-leaf-0`, `${feature.id}-leaf-1`], behaviors: [`${feature.title} routes are wired into the app`], checks: [] }),
      id: `${feature.id}-int`,
      writeScope: [`src/features/${feature.slug}/index.ts`],
      files: [`src/features/${feature.slug}/index.ts`],
    },
    journeyCheck: check(`J-${feature.slug}`, "api", `GET /api/${feature.slug}`, `${feature.title} journey`, "200", "expect(res.status).toBe(200)"),
  }));
  const master = {
    schema: "master-planner@1",
    features: FEATURES.map((feature) => ({ id: feature.id, title: `${feature.title} feature`, dependsOn: [...feature.deps] })),
    waves: FEATURES.map((feature, index) => ({ index: index + 1, kind: "feature", featureIds: [feature.id], dependsOn: [] })),
    completionWave: { id: "completion", kind: "completion", index: 5, dependsOn: [] },
    phase0: [
      {
        id: "P0.1",
        title: "Scaffold the project",
        stage: "serial",
        dependsOn: [],
        level: "Junior",
        writeScope: ["package.json", "src/server.ts"],
        steps: ["Create package.json with the scripts the checks run.", "Add src/server.ts as the runnable entry.", "Add the shared error envelope module src/core/errors.ts.", "Add the test runner configuration vitest.config.ts.", "Commit the lockfile so installs are repeatable."],
        expectedOutputs: ["package.json", "src/server.ts"],
        refs: [],
      },
    ],
    allocation: { currency: "usd", totalUnits: 1000n, paperworkUnits: 200n, buildUnits: 800n, envelopes: {}, buckets: [] },
  } as unknown as MasterPlan;
  return {
    nodes,
    draft: {
      conventions: ["HTTP JSON uses the shared error envelope.", "Money is integer minor units."],
      error_envelope: "Errors use code, message, and details.",
      stack: [{ name: "TypeScript", version: "5", boundary: "All packages." }],
    },
    featurePlans: plans,
    tasks: [],
    masterPlan: master,
  };
}
