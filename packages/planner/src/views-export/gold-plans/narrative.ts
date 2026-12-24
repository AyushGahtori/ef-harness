import type { NarrativeFacts, NarrativeParagraph, NarrativeSectionDoc, NarrativeSectionKind } from "../../system-arch/narrative-writer.js";
import { deriveNarrative, PAYMENT_WORDS } from "../../system-arch/narrative-writer.js";
import type { AssembledPlan } from "./assemble.js";
import type { GoldPlanInput } from "./types.js";

type FactsSource = Pick<AssembledPlan, "features" | "stack" | "conventions" | "decisions" | "adrs" | "flows" | "entities" | "contracts" | "world">;

/** In a story, only words for the app taking money: "once the customer has paid" at the shop is not that. */
const TAKES_MONEY = /\b(?:pays? (?:online|by card|in the app)|card payments?|checkout|refunds?|invoices?|billing|subscriptions?|stripe)\b/i;

/** The facts the narrative writer may state, from an assembled plan. */
export function narrativeFactsOf(plan: FactsSource, nodes: GoldPlanInput["nodes"] = []): NarrativeFacts {
  const nodeIds = nodes.map((node) => node.id);
  // The items of the product plan's first version, when there is one.
  const items = nodes.filter((node) => node.fields.record_type === "product_plan_item" && node.status === "active");
  const topics = {
    // Title and story only: acceptance lines say things like "no payment is taken".
    payments: items.some((node) => {
      const [story = "", capability] = String(node.text ?? "").split("[Capability of the first version");
      return capability !== undefined && (PAYMENT_WORDS.test(node.title) || TAKES_MONEY.test(story));
    }),
    signIn: items.some((node) => node.id.startsWith("ACTOR-") && /\bSigns in\./.test(String(node.text ?? ""))),
  };
  const has = (id: string): boolean => nodeIds.includes(id);
  return {
    ...(items.length > 0 ? { topics } : {}),
    features: plan.features.map((item) => ({ id: item.id, title: item.title })),
    stack: plan.stack,
    conventions: plan.conventions,
    decisions: plan.decisions.map((item) => ({ id: item.id, title: item.title, text: item.text })),
    adrs: plan.adrs,
    flows: plan.flows.map((flow) => ({ id: flow.id, title: flow.title, steps: flow.steps, failureModes: flow.failureModes })),
    entities: plan.entities.map((entity) => ({
      id: entity.id,
      table: entity.table,
      owner: entity.owner,
      columns: entity.columns.map((column) => ({ name: column.name, type: column.type })),
      ...(entity.appendOnly === true ? { appendOnly: true } : {}),
      ...(entity.stateMachine === undefined ? {} : { stateMachine: { column: entity.stateMachine.column, states: entity.stateMachine.states } }),
    })),
    contracts: plan.contracts.map((contract) => ({
      id: contract.id,
      producer: contract.producer,
      route: contract.route,
      ...(contract.method === undefined ? {} : { method: contract.method }),
      ...(contract.requestType === undefined ? {} : { requestType: contract.requestType }),
      ...(contract.responseType === undefined ? {} : { responseType: contract.responseType }),
      ...(contract.statuses === undefined ? {} : { statuses: contract.statuses.map((status) => ({ code: status.code, when: status.when })) }),
    })),
    rules: plan.world.rules.map((rule) => ({ id: rule.id, text: rule.text })),
    extraIds: ["arch:conventions", "arch:topology", "arch:auth"].filter((id) => nodeIds.length === 0 || has(id)),
  };
}

const KINDS: readonly NarrativeSectionKind[] = ["overview", "flow", "auth", "data", "api", "payments"];

/** Reads the `doc_section` nodes the narrative writer stored. Returns [] when there are none. */
export function storedNarrative(nodes: GoldPlanInput["nodes"]): NarrativeSectionDoc[] {
  const docs: NarrativeSectionDoc[] = [];
  for (const node of nodes) {
    if (node.fields.arch_role !== "doc_section" || node.status !== "active") continue;
    const kind = KINDS.find((item) => item === node.fields.section_kind);
    const slug = typeof node.fields.slug === "string" ? node.fields.slug : "";
    if (kind === undefined || slug === "" || !Array.isArray(node.fields.paragraphs)) continue;
    const paragraphs: NarrativeParagraph[] = [];
    for (const item of node.fields.paragraphs) {
      if (typeof item !== "object" || item === null) continue;
      const entry = item as { text?: unknown; cites?: unknown };
      if (typeof entry.text !== "string" || !Array.isArray(entry.cites)) continue;
      const cites = entry.cites.filter((cite): cite is string => typeof cite === "string");
      if (cites.length > 0) paragraphs.push({ text: entry.text, cites });
    }
    if (paragraphs.length === 0) continue;
    docs.push({
      slug,
      title: node.title,
      kind,
      order: typeof node.fields.order === "number" ? node.fields.order : docs.length + 1,
      basis: node.fields.narrative_basis === "model" ? "model" : "derived",
      paragraphs,
    });
  }
  return docs.sort((a, b) => a.order - b.order || a.slug.localeCompare(b.slug));
}

/** The stored narrative when there is one, otherwise the offline one derived from the facts. */
export function narrativeOf(plan: FactsSource, nodes: GoldPlanInput["nodes"]): NarrativeSectionDoc[] {
  const stored = storedNarrative(nodes);
  return stored.length > 0 ? stored : deriveNarrative(narrativeFactsOf(plan, nodes));
}
