/**
 * The product plan step at the end of spec expansion: one model call, checks by code, one repair round. Its result is
 * kept in the project and its items are stored as spec_item nodes, so features can implement them.
 */
import { createHash } from "node:crypto";
import { bindKnowledgeGraph, type ProjectStateDb } from "@ef-harness/db";
import {
  isUsableProductPlan,
  parseProductPlan,
  productRequirements,
  validateProductPlan,
  withRetentionAssumption,
  type ProductDecision,
  type ProductPlan,
  type ProductPlanRecord,
} from "@ef-harness/planner";
import { describeError } from "../diagnostics/describe-error.js";
import type { ModelGateway } from "../models/model-gateway.js";
import { PRODUCT_PLAN_PROMPT } from "../prompts/product-plan.js";
import { runStopSignal } from "./run-stop.js";
import { researchProduct } from "./product-research.js";
import { hasScreens } from "./pipeline-planning-inputs.js";
import type { ExpandedSpecArtifact } from "./spec-expansion-stage.js";

const META_PRODUCT_PLAN = "product_plan";
const NODE_RECORD = "product_plan_item";

interface StoredProductPlan extends ProductPlanRecord {
  /** What it was made from; the same inputs are never paid for twice. */
  readonly inputHash: string;
}

export function readProductPlan(stateDb: Pick<ProjectStateDb, "getMeta">): StoredProductPlan | null {
  try {
    const parsed = JSON.parse(stateDb.getMeta(META_PRODUCT_PLAN) || "null") as StoredProductPlan | null;
    return parsed?.plan?.capabilities ? parsed : null;
  } catch {
    return null;
  }
}

export interface ProductPlanInput {
  readonly stateDb: ProjectStateDb;
  readonly modelGateway: ModelGateway | undefined;
  readonly expandedSpec: ExpandedSpecArtifact;
  /** The owner's own messages, word for word. */
  readonly ownerWords: string;
  readonly changes: readonly { readonly id: string; readonly text: string }[];
  readonly exclusions: readonly string[];
  /** "denied" offline: nothing is looked up on the web. */
  readonly network?: "enabled" | "denied";
  /** Ends the call at shutdown; a person's Stop reaches it through the run's own stop signal. */
  readonly signal?: AbortSignal;
  readonly onLog?: (level: "info" | "warn" | "error", msg: string, fields: Record<string, unknown>) => void;
  /** A plain line for the owner when the plan is incomplete or could not be made. */
  readonly onNote?: (text: string) => void;
}

/**
 * The product plan for these inputs. Null when there is none, and then planning uses the old list: with no model
 * configured nothing changes, and a call that gave nothing usable is said out loud.
 */
export async function makeProductPlan(input: ProductPlanInput): Promise<StoredProductPlan | null> {
  const stored = readProductPlan(input.stateDb);
  const decisions: ProductDecision[] = [
    ...input.expandedSpec.decisions.map((item) => ({ id: item.id, title: item.title, value: item.value, basis: item.basis })),
    ...input.changes.map((item) => ({ id: item.id, title: "Change the owner asked for (newer wins)", value: item.text, basis: "explicit" })),
  ];
  const inputHash = createHash("sha256").update(JSON.stringify({ decisions, exclusions: input.exclusions })).digest("hex").slice(0, 24);
  if (stored?.inputHash === inputHash) return stored;
  if (!input.modelGateway) return stored;

  // The model copies short ids (D1, D2) far more reliably than node ids.
  const short = new Map(decisions.map((item, index) => [item.id, `D${String(index + 1)}`]));
  const real = new Map([...short].map(([id, name]) => [name, id]));
  const asked = decisions.map((item) => ({ ...item, id: short.get(item.id)! }));
  const stops = [input.signal, runStopSignal()].filter((signal): signal is AbortSignal => signal !== undefined);
  const stop = AbortSignal.any(stops);
  // Looked up once; a changed plan of the same project uses the same facts.
  const research = stored?.research?.length
    ? stored.research
    : await endOnStop(stop, researchProduct({ modelGateway: input.modelGateway, outline: input.expandedSpec.domainOutline, signal: stop, ...(input.network ? { network: input.network } : {}), ...(input.onLog ? { onLog: input.onLog } : {}) }));
  const request = {
    title: input.expandedSpec.title,
    owner_messages: input.ownerWords.slice(0, 12_000),
    decisions: asked,
    ruled_out: input.exclusions,
    domain_outline: input.expandedSpec.domainOutline ?? null,
    ...(stored ? { earlier_plan: renameDecisions(stored.plan, short) } : {}),
    ...(research.length > 0 ? { web_research: research } : {}),
    ...(input.changes.length > 0 ? { changes_asked: input.changes.map((item) => item.text) } : {}),
  };
  const facts = { decisions: asked, exclusions: input.exclusions };

  let best: { plan: ProductPlan; problems: string[] } | null = null;
  try {
    const adapter = input.modelGateway.adapterForRole("architect");
    const first = { role: "user" as const, text: `<data source="product">\n${escapeData(JSON.stringify(request))}\n</data>` };
    let messages: { role: "user" | "assistant"; text: string }[] = [first];
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let answer: Record<string, unknown> | null = null;
      try {
        const response = await endOnStop(stop, adapter.completeJson({
          signal: stop,
          systemPrompt: PRODUCT_PLAN_PROMPT.text,
          promptVersion: `${PRODUCT_PLAN_PROMPT.id}@${PRODUCT_PLAN_PROMPT.version}`,
          messages,
          feature: "spec-expansion:product-plan",
          stage: "spec_expansion",
          activityLabel: "Product Plan",
          taskProfile: { kind: "spec_expansion" },
          attempt: attempt + 1,
        }));
        answer = response.parsed;
      } catch (error) {
        if ((error as { code?: unknown }).code !== "invalid_json") throw error;
      }
      const plan = parseProductPlan(answer, new Set(research.map((fact) => fact.url)));
      const problems = isUsableProductPlan(plan)
        ? validateProductPlan(plan, facts)
        : ['The answer was not a usable plan. Return one JSON object with "actors" and at least one "must" capability with id, title, actor and story.'];
      if (isUsableProductPlan(plan) && (best === null || problems.length < best.problems.length)) best = { plan, problems };
      if (problems.length === 0) break;
      input.onLog?.("warn", "product_plan.problems", { attempt: attempt + 1, count: problems.length, problems: problems.slice(0, 20) });
      messages = [
        first,
        ...(answer ? [{ role: "assistant" as const, text: JSON.stringify(answer) }] : []),
        { role: "user" as const, text: `Your plan has these problems. Return the whole corrected JSON object.\n${problems.map((item) => `- ${item}`).join("\n")}` },
      ];
    }
  } catch (error) {
    // Stopped: nothing is kept and nothing is said.
    stop.throwIfAborted();
    // No key saved: the same as no model. The stages after this one say what is missing.
    if ((error as { code?: unknown }).code === "no_provider_key") return stored;
    input.onLog?.("warn", "product_plan.call_failed", describeError(error));
  }

  if (best === null) {
    if (stored) {
      input.onNote?.("The product plan could not be updated with your latest change. The earlier one is used, and your change is given to the design as it is.");
      return stored;
    }
    input.onNote?.("EF could not make a product plan this time, so the design is made from the general requirement list.");
    return null;
  }

  // Back to the real ids, in the plan and in the messages about it.
  const problems = best.problems.map((item) => item.replace(/\bD\d+\b/g, (name) => decisions.find((one) => one.id === real.get(name))?.title ?? name));
  const record: StoredProductPlan = {
    inputHash,
    plan: withRetentionAssumption(renameDecisions(best.plan, real), decisions.map((item) => item.value)),
    problems,
    ...(research.length > 0 ? { research } : {}),
    sources: Object.fromEntries(decisions.map((item) => [item.id, item.value.slice(0, 160)])),
  };
  input.stateDb.setMeta(META_PRODUCT_PLAN, JSON.stringify(record));
  if (problems.length > 0) input.onNote?.(`The product plan still has ${String(problems.length)} open point(s); they are listed in PRODUCT.md.`);
  storeItems(input.stateDb, record.plan, decisions, hasScreens(input.expandedSpec.profile));
  return record;
}

/** The call's answer, or an error as soon as the run is stopped, whether or not the call ends then. */
function endOnStop<T>(stop: AbortSignal, call: Promise<T>): Promise<T> {
  call.catch(() => undefined);
  return new Promise<T>((resolve, reject) => {
    const stopped = (): void => reject(stop.reason);
    if (stop.aborted) return stopped();
    stop.addEventListener("abort", stopped, { once: true });
    void call.then(resolve, reject).finally(() => stop.removeEventListener("abort", stopped));
  });
}

function escapeData(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/** The same plan with its decision ids renamed; an id with no new name stays. */
function renameDecisions(plan: ProductPlan, names: ReadonlyMap<string, string>): ProductPlan {
  const one = (id: string): string => names.get(id) ?? id;
  const basis = <T extends { readonly basis: readonly string[] }>(items: readonly T[]): T[] => items.map((item) => ({ ...item, basis: item.basis.map(one) }));
  return {
    ...plan,
    capabilities: basis(plan.capabilities),
    permissions: basis(plan.permissions),
    lifecycles: basis(plan.lifecycles),
    rules: basis(plan.rules),
    settled_conflicts: plan.settled_conflicts.map((item) => ({ ...item, inputs: item.inputs.map(one), winner: one(item.winner) })),
  };
}

/**
 * The requirements of the plan as spec_item nodes with a `cites` edge to each decision they rest on. An item the new
 * plan no longer has is retired, so it is not audited as missing.
 */
function storeItems(stateDb: ProjectStateDb, plan: ProductPlan, decisions: readonly ProductDecision[], screens: boolean): void {
  const rows = stateDb.writer.all("SELECT id, status, json_extract(fields, '$.record_type') AS record FROM nodes") as readonly Record<string, unknown>[];
  const existing = new Map(rows.map((row) => [String(row.id), row]));
  const items = productRequirements(plan, decisions, { screens });
  const wanted = new Set(items.map((item) => item.id));
  const edges = stateDb.writer.all("SELECT src, dst FROM edges WHERE type = 'cites' AND valid_to_rev IS NULL") as readonly Record<string, unknown>[];
  const linked = new Set(edges.map((edge) => `${String(edge.src)} ${String(edge.dst)}`));
  const gone = rows.filter((row) => row.record === NODE_RECORD && row.status === "active" && !wanted.has(String(row.id))).map((row) => String(row.id));
  const nodes = items
    .filter((item) => !existing.has(item.id) || existing.get(item.id)!.record === NODE_RECORD)
    .map((item) => {
      const shared = { id: item.id, title: item.title, text: item.text, status: "active" as const, fields: { basis: item.basis, record_type: NODE_RECORD } };
      return existing.has(item.id) ? { op: "update" as const, class: "compatible" as const, ...shared } : { op: "create" as const, kind: "spec_item", ...shared };
    });
  bindKnowledgeGraph(stateDb).commitChangeSet({
    origin: "planner",
    author: "product-plan@1",
    summary: "product plan",
    nodes: [...nodes, ...gone.map((id) => ({ op: "retire" as const, id }))],
    edges: [
      ...edges.filter((edge) => gone.includes(String(edge.src))).map((edge) => ({ op: "retire" as const, src: String(edge.src), type: "cites", dst: String(edge.dst) })),
      ...items.flatMap((item) =>
        item.cites.filter((dst) => existing.has(dst) && !linked.has(`${item.id} ${dst}`)).map((dst) => ({ op: "create" as const, src: item.id, type: "cites", dst })),
      ),
    ],
  });
}

/**
 * With a product plan the generated matrix records are no longer requirements or rules. They are retired: kept for
 * tracing and the matrix view, and left out by everything that reads active nodes (audit, plan gates, views).
 * Spec expansion may bring one back when it runs again, so this runs after it every time.
 */
export function retireMatrixRecords(stateDb: ProjectStateDb): void {
  const rows = stateDb.writer.all(
    `SELECT id FROM nodes
      WHERE status = 'active' AND kind IN ('spec_item', 'rule')
        AND (json_extract(fields, '$.record_type') IN ('matrix_cell', 'expanded_matrix_cell', 'materialized_requirement', 'universal_rule', 'matrix_exception')
          OR id LIKE 'rule:M0%')`,
  ) as readonly Record<string, unknown>[];
  if (rows.length === 0) return;
  bindKnowledgeGraph(stateDb).commitChangeSet({
    origin: "planner",
    author: "product-plan@1",
    summary: "the product plan replaces the matrix requirements",
    nodes: rows.map((row) => ({ op: "retire" as const, id: String(row.id) })),
    edges: [],
  });
}
