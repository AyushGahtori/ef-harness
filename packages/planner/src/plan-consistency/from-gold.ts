/** The plan the views are rendered from, in the shape the consistency checks read. */
import { parseJourneySteps } from "../feature-plan/journey-steps.js";
import { renderProductMd } from "../product-plan/render.js";
import { assembleGoldPlan } from "../views-export/gold-plans/assemble.js";
import { renderArchitectureMd } from "../views-export/gold-plans/render-architecture-md.js";
import type { GoldPlanInput } from "../views-export/gold-plans/types.js";
import type { ConsistencyPlan, PlanCheck, PlanTask } from "./types.js";

type Json = Record<string, unknown>;
const record = (value: unknown): Json => (value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {});
const list = (value: unknown): Json[] => (Array.isArray(value) ? value.map(record) : []);
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const texts = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

function checkOf(value: Json): PlanCheck {
  const example = record(value.example);
  const of = (key: string): string => text(value[key] ?? example[key]);
  return { id: text(value.id), kind: text(value.kind), entryPoint: text(value.entryPoint), input: of("input"), expected: of("expected"), assertion: of("assertion") };
}

export function consistencyPlanOf(input: GoldPlanInput): ConsistencyPlan {
  const gold = assembleGoldPlan(input);
  const active = input.nodes.filter((node) => node.status === "active" || node.status === "draft");
  const role = (name: string): Json[] => active.filter((node) => node.fields.arch_role === name).map((node) => node.fields);
  const saved = input.featurePlans.map(record).filter((plan) => text(plan.featureId) !== "");
  const consumes = new Map(
    saved.flatMap((plan) => [...list(plan.tasks), record(plan.integration)]).map((task) => [text(task.id), list(task.consumes).map((item) => ({ feature: text(item.feature), export: text(item.export) }))] as const),
  );
  const tasks: PlanTask[] = gold.tasks.map((task) => ({
    id: task.id,
    type: task.type ?? "leaf",
    featureId: task.featureId,
    wave: task.wave,
    goal: task.goal,
    dependsOn: task.dependsOn,
    writeScope: task.writeScope,
    contractIds: task.contractIds ?? [],
    exports: task.exports ?? [],
    consumes: consumes.get(task.id) ?? [],
    delivers: task.delivers ?? [],
    behaviors: task.behaviors ?? [],
    checks: task.checks.map((check) => checkOf(check as unknown as Json)),
    ...(task.detail === undefined
      ? {}
      : {
          detail: {
            steps: task.detail.scope_steps,
            edgeCases: task.detail.edge_cases,
            invariants: task.detail.invariants,
            exports: task.detail.exports,
            acceptance: task.detail.acceptance,
          },
        }),
  }));
  const operations = role("operations")[0] ?? {};
  const openQuestions = gold.architect.openQuestions;
  return {
    openQuestions,
    ...(input.product ? { product: input.product.plan } : {}),
    features: saved.map((plan) => ({
      id: text(plan.featureId),
      journey: parseJourneySteps(plan.journey),
      ...(Array.isArray(plan.proves) ? { proves: texts(plan.proves) } : {}),
      ...(plan.journeyCheck === undefined ? {} : { journeyCheck: checkOf(record(plan.journeyCheck)) }),
    })),
    tasks,
    contracts: gold.contracts.map((contract) => ({
      id: contract.id,
      producer: contract.producer,
      consumers: contract.consumers,
      method: contract.method ?? "",
      route: contract.route,
      text: contract.schema,
      requestType: contract.requestType ?? "",
      responseType: contract.responseType ?? "",
      statuses: contract.statuses ?? [],
    })),
    screens: role("screen").map((screen) => ({ route: text(screen.route), owner: text(screen.screen_owner), signedIn: screen.signed_in === true, calls: texts(screen.calls) })),
    entities: gold.entities.map((entity) => {
      const value = record(entity);
      return { table: text(value.table ?? value.canonical_name ?? value.name), columns: list(value.columns ?? value.fields).map((column) => text(column.name)) };
    }),
    risks: gold.risks.map((risk) => {
      const value = record(risk);
      return { id: text(value.id), text: text(value.text ?? value.risk), mitigation: text(value.mitigation), owner: text(value.owner_feature ?? value.ownerFeature ?? value.owner) };
    }),
    flows: gold.flows.map((flow) => ({ title: flow.title, failureModes: flow.failureModes })),
    stack: gold.stack.map((row) => row.name),
    sharedRules: [...gold.conventions, ...gold.blocks],
    decisions: active
      .filter((node) => node.kind === "decision")
      .map((node) => ({ id: node.id, title: node.title, value: text(node.fields.value) || node.text })),
    operations: [text(operations.deploy), ...texts(operations.environments)].join(". "),
    documents: [
      { name: "ARCHITECTURE.md", text: renderArchitectureMd(gold) },
      ...(input.product ? [{ name: "PRODUCT.md", text: renderProductMd(input.product, openQuestions) }] : []),
    ],
  };
}
