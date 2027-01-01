// Test helper: the stand-in model for a small shop with four parts, whose product plan changes with what the owner asks.
import { advertisedRequirementIds } from "@ef-harness/planner";
import { goodAnswer, jsonTurn } from "./good-model.js";
import type { Answer, ModelRequest, Said } from "./scripted-host.js";

export const SHOP_IDEA =
  "An app for my small bakery shop. Customers see our breads and cakes with prices and order them for pickup. I see the orders and mark them ready. I post short news for customers. They pay in the shop, no online payment. Customers do not need an account.";

export const ASK = {
  add: "Please add a page where customers see our opening hours.",
  remove: "Take out the news posts, we do not need them.",
  rename: "Call the orders page Pickup list instead of Orders.",
  turn: "Customers should sign in with an account before they order.",
  later: "Move marking orders as ready to a later version.",
} as const;

/** One row of the plan (a capability, permission, rule, ...), read and edited by its id and fields. */
interface PlanRow {
  [field: string]: unknown;
}

/** The plan the fixture builds. Its lists are rows; the other fields are text or flags. */
interface Plan {
  [field: string]: unknown;
  actors: PlanRow[];
  capabilities: PlanRow[];
  permissions: PlanRow[];
  rules: PlanRow[];
  assumptions: PlanRow[];
}

/** A field of a parsed JSON reply read as a record; anything else reads as no fields. */
function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

/** The parts whose tasks a model would name for each change; a new thing has none yet. */
const TOUCHES: Record<keyof typeof ASK, readonly string[]> = { add: [], remove: ["F-News"], rename: ["F-Counter"], turn: ["F-Orders"], later: ["F-Counter"] };

/** The plan a model writes: the base plan, then each change asked for, applied in order. */
export function shopPlan(cited: readonly string[], changes: readonly { readonly id: string; readonly text: string }[] = []): Plan {
  const basis = [...cited];
  const capability = (id: string, title: string, actor: string, story: string, more: PlanRow = {}): PlanRow => ({
    id, title, actor, story, priority: "must", reason: `Asked for: ${title}`, basis,
    acceptance: [
      { given: "the shop is open", when: `the ${actor} uses ${title.toLowerCase()}`, then: `they see the result of ${title.toLowerCase()}` },
      { given: "nothing is there yet", when: `the ${actor} opens it`, then: "they see what to do" },
    ],
    failure_cases: [{ goes_wrong: "it cannot be saved", sees: "a message and a button to try again" }],
    ...more,
  });
  const plan: Plan = {
    problem: "Customers cannot see what the bakery sells or order ahead.",
    success: "A customer orders bread for pickup and the owner gets it ready.",
    managed_by: ["owner"],
    runs_on: "local_machine",
    actors: [
      { name: "customer", wants: "to order bread and pick it up", signs_in: false },
      { name: "owner", wants: "to see the orders and get them ready", signs_in: true },
    ],
    patterns: [],
    capabilities: [
      capability("CAP-see-products", "See breads and cakes", "customer", "Customers see breads and cakes with their prices."),
      capability("CAP-place-order", "Order for pickup", "customer", "A customer picks products and a pickup time and gets an order number."),
      capability("CAP-mark-ready", "Mark orders ready", "owner", "The owner sees the orders and marks one as ready."),
      capability("CAP-post-news", "Post news", "owner", "The owner posts a short note that customers read."),
      { id: "CAP-order-history", title: "Look up older orders", actor: "owner", story: "The owner looks up orders from earlier days.", priority: "later", reason: "Today's orders are enough to start", basis: ["proposed"], acceptance: [], failure_cases: [] },
      { id: "CAP-pay-online", title: "Pay in the app", actor: "customer", story: "A customer pays when ordering.", priority: "no", reason: "They pay in the shop", basis, acceptance: [], failure_cases: [] },
    ],
    permissions: [
      { actor: "customer", capability: "CAP-see-products", action: "see", object: "products and prices", allowed: true, reaches: "shared_view", basis },
      { actor: "customer", capability: "CAP-place-order", action: "place", object: "an order", allowed: true, reaches: "own", basis },
      { actor: "owner", capability: "CAP-mark-ready", action: "see and mark", object: "orders", allowed: true, reaches: "others", basis },
      { actor: "owner", capability: "CAP-post-news", action: "write", object: "news", allowed: true, reaches: "shared_change", basis },
    ],
    lifecycles: [
      { thing: "order", states: ["received", "ready", "collected"], moves: [{ from: "received", to: "ready", actor: "owner" }, { from: "ready", to: "collected", actor: "owner" }], basis },
    ],
    rules: [
      { id: "RULE-pay-in-shop", text: "There is no online payment in the app.", holds_by: "leaving_out", basis },
      { id: "RULE-news-short", text: "A news note is at most 200 letters.", basis },
      { id: "RULE-one-pickup", text: "A pickup time is at most 7 days ahead.", basis },
    ],
    assumptions: [
      { text: "Prices are shown in euros", why: "No currency was named", if_wrong: "Another currency is shown" },
      { text: "Any pickup time in opening hours is possible", why: "No limit was named", if_wrong: "Times need slots" },
    ],
    settled_conflicts: [],
  };
  const removed: PlanRow[] = [];
  const find = (id: string): PlanRow => plan.capabilities.find((item) => item.id === id)!;
  for (const change of changes) {
    const by = [...basis, change.id];
    if (change.text === ASK.add) {
      plan.capabilities.push(capability("CAP-opening-hours", "See opening hours", "customer", "Customers see when the shop is open.", { basis: [change.id] }));
      plan.permissions.push({ actor: "customer", capability: "CAP-opening-hours", action: "see", object: "opening hours", allowed: true, reaches: "shared_view", basis: [change.id] });
    } else if (change.text === ASK.remove) {
      plan.capabilities = plan.capabilities.filter((item: PlanRow) => item.id !== "CAP-post-news");
      plan.permissions = plan.permissions.filter((item: PlanRow) => item.capability !== "CAP-post-news");
      plan.rules = plan.rules.filter((item: PlanRow) => item.id !== "RULE-news-short");
      removed.push({ id: "CAP-post-news", by: change.id }, { id: "RULE-news-short", by: change.id });
    } else if (change.text === ASK.rename) {
      Object.assign(find("CAP-mark-ready"), { title: "Pickup list", story: "The owner opens the Pickup list and marks an order as ready.", basis: by });
    } else if (change.text === ASK.turn) {
      Object.assign(plan.actors[0]!, { signs_in: true });
      plan.capabilities.push(capability("CAP-sign-in", "Sign in", "customer", "A customer makes an account and signs in before ordering.", { basis: [change.id] }));
      plan.permissions.push({ actor: "customer", capability: "CAP-sign-in", action: "sign in to", object: "their account", allowed: true, reaches: "own", basis: [change.id] });
      Object.assign(find("CAP-place-order"), { story: "A signed in customer picks products and a pickup time and gets an order number.", basis: by });
    } else if (change.text === ASK.later) {
      Object.assign(find("CAP-mark-ready"), { priority: "later", reason: "You asked to do it later", basis: [change.id], acceptance: [], failure_cases: [] });
      plan.permissions = plan.permissions.filter((item: PlanRow) => item.capability !== "CAP-mark-ready");
    }
  }
  return removed.length > 0 ? { ...plan, removed } : plan;
}

/** A task text that passes EF's checks, written from the task and feature parts of the request. */
function taskDetail(request: ModelRequest): Record<string, unknown> | undefined {
  const part = (lead: string): Record<string, unknown> | null => {
    const turn = [...request.turns].reverse().find((text) => text.startsWith(lead));
    return turn === undefined ? null : (JSON.parse(turn.slice(turn.indexOf("\n") + 1)) as Record<string, unknown>);
  };
  const task = part("Write task-detail@1 for this task.");
  const feature = part("Feature context");
  if (task === null) return undefined;
  const scope = (task.writeScope ?? asRecord(task.task).writeScope ?? task.files ?? []) as string[];
  const file = scope.find((item) => !item.includes("*")) ?? scope[0] ?? "src/index.ts";
  const source = ((feature?.citable ?? []) as string[])[0] ?? "";
  const said = String(task.goal ?? task.title ?? file);
  const named = (task.checks ?? []) as { exportName?: string }[];
  return {
    schema: "task-detail@1",
    scope_steps: [1, 2, 3, 4, 5].map((n) => ({ title: `Step ${String(n)}`, file, detail: `Part ${String(n)} of: ${said}` })),
    edge_cases: [1, 2, 3, 4].map((n) => ({ case: `Case ${String(n)}`, handling: "Say what went wrong and keep what was typed." })),
    invariants: [1, 2, 3].map((n) => ({ name: `Holds ${String(n)}`, rule: "Nothing half done is kept.", source_id: source })),
    exports: [...new Set(named.map((check) => check.exportName).filter(Boolean))].map((name) => ({ name, kind: "function", signature: `${String(name)}(value: string): string` })),
    handoff_to: [],
    acceptance: `Done when this works: ${said}`,
  };
}

/** Which part builds a requirement, by what its line says. */
const PARTS: readonly { readonly id: string; readonly title: string; readonly table: string; readonly has: RegExp }[] = [
  { id: "F-News", title: "News", table: "news_notes", has: /^Post news|news note/i },
  { id: "F-Hours", title: "Opening hours", table: "opening_hours", has: /^See opening hours/i },
  { id: "F-Counter", title: "Orders to get ready", table: "handovers", has: /^(?:Mark orders ready|Pickup list)|^The states of order|^The owner wants/i },
  { id: "F-Orders", title: "Orders for pickup", table: "orders", has: /^Order for pickup|^Sign in|pickup time is at most/i },
];
const PRODUCTS = { id: "F-Products", title: "Breads and cakes", table: "products" };

/** The requirement lines of the architect's prompt, by the name it gives each. */
const lines = (prompt: string): Map<string, string> => new Map([...prompt.matchAll(/^- (\S+?): (.*)$/gm)].map((match) => [match[1]!, match[2]!]));

export const partOf = (line: string): string => PARTS.find((part) => part.has.test(line))?.id ?? PRODUCTS.id;

function architecture(prompt: string, base: Plan): Plan {
  const requirementIds = advertisedRequirementIds(prompt);
  const said = lines(prompt);
  const partFor = (id: string): string => partOf(said.get(id) ?? "");
  const parts = [PRODUCTS, ...[...PARTS].reverse()].filter((part) => requirementIds.some((id) => partFor(id) === part.id));
  return {
    ...base,
    feature_map: parts.map((part, index) => ({
      id: part.id, title: part.title, depends_on: index === 0 ? [] : [parts[0]!.id],
      requirements: requirementIds.filter((id) => partFor(id) === part.id), owns: [],
    })),
    entities: parts.map((part) => ({
      id: `entity:${part.table}`, table: part.table, owner: part.id, relations: [],
      fields: [{ name: "id", type: "text", required: true, unique: true }, { name: "body", type: "text", required: true }],
    })),
    risks: parts.map((part) => ({ id: `risk:${part.table}`, text: `${part.title} can be lost when the computer stops.`, mitigation: `Save ${part.table} at once.` })),
    routes: parts.map((part, index) => ({ kind: "page_route", value: index === 0 ? "/" : `/${part.table.replaceAll("_", "-")}`, owner: part.id })),
    diagrams: [
      { id: "diagram:context", kind: "context", source: "flowchart LR\n  Customer[Customer] --> App[Shop app]" },
      { id: "diagram:data-flow", kind: "data_flow", source: `flowchart TD\n${parts.map((part, index) => `  N${String(index)}[${part.id}] --> Store[(Data)]`).join("\n")}` },
    ],
  };
}

interface PlannerInput {
  readonly featureId: string;
  readonly requirements: { id: string }[];
  readonly architectureContext?: { product?: Product; entities?: { id: string }[] };
  readonly product?: Product;
}
interface Product {
  readonly items?: { id: string }[];
  readonly capabilities?: { id: string; acceptance: unknown[] }[];
}

/** One task for the whole part, which delivers what the part was given, stores its tables and shows every case. */
function featurePlan(input: PlannerInput): Record<string, unknown> {
  const slug = input.featureId.slice(2).toLowerCase();
  const product = input.product ?? input.architectureContext?.product ?? {};
  const delivers = (product.items ?? []).map((item) => item.id);
  const proves = (product.capabilities ?? []).flatMap((item) => item.acceptance.map((_, index) => `${item.id}#${String(index + 1)}`));
  const name = `${slug}Work`;
  const file = `src/${slug}/work.ts`;
  const unit = (id: string, requirementIds: string[], entry: string): PlanRow => ({
    id, kind: "unit", requirement_ids: requirementIds, visibility: "visible", entry_point: entry, export_name: name,
    example: { input: "x", expected: `"${name}:x"`, assertion: `expect(${name}("x")).toBe("${name}:x")` },
  });
  const requirements = input.requirements.map((requirement) => requirement.id);
  const journey = unit(`journey-${slug}`, [], `src/${slug}/index.ts`);
  return {
    schema: "feature-planner@1",
    tasks: [{
      id: `task-${slug}-work`, goal: `Build the ${slug} part: ${delivers.join(", ")}`, files: [file], touches: ["route", "migration"],
      requirements, delivers, depends_on: [], level: "Junior", behaviors: [`${name} serves ${delivers.join(", ")}`], task_type: "leaf",
      checks: [unit(`visible-${slug}`, requirements, file)], contract_ids: [], entity_ids: (input.architectureContext?.entities ?? []).map((item) => item.id), exports: [name],
    }],
    wiring_tasks: [],
    journey_check: journey,
    proves,
    feature_integration: {
      id: `${slug}-feature-integration`, goal: `Wire the ${slug} part together`, files: [`src/${slug}/index.ts`], touches: ["route"], requirements: [],
      level: "Senior", behaviors: [`Export the ${slug} work from the feature entry`], task_type: "feature_integration",
      checks: [unit(`integration-${slug}`, [], `src/${slug}/index.ts`)], contract_ids: [], entity_ids: [],
    },
  };
}

const reply = (value: unknown): Said => ({ text: JSON.stringify(value) });

const unescape = (text: string): string => text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");

/**
 * A model that rewrites what nobody asked about: other words for every story and reason, assumptions dropped, and the
 * news back after they were taken out.
 */
export function drifting(plan: Plan, changes: readonly { id: string; text: string }[]): Plan {
  if (changes.length === 0) return plan;
  const news = shopPlan(["proposed"]).capabilities.find((item: PlanRow) => item.id === "CAP-post-news")!;
  return {
    ...plan,
    problem: `${String(plan.problem)} Really.`,
    capabilities: [
      ...plan.capabilities.map((item: PlanRow) => ((item.basis as string[]).includes(changes.at(-1)!.id) ? item : { ...item, story: `${String(item.story)} It is easy.`, reason: "Core" })),
      ...(plan.capabilities.some((item: PlanRow) => item.id === news.id) ? [] : [{ ...news, basis: ["proposed"] }]),
    ],
    rules: plan.rules.map((item: PlanRow) => ({ ...item, text: `${String(item.text)} Always.` })),
    assumptions: plan.assumptions.slice(1),
  };
}

export function shopModel(options: { readonly drift?: typeof drifting } = {}) {
  const answer: Answer = (request: ModelRequest) => {
    const { text, role } = request;
    if (text.includes("You are product-plan@1")) {
      const data = /<data source="product">\n([\s\S]*?)\n<\/data>/.exec(text)?.[1] ?? "{}";
      const input = JSON.parse(unescape(data)) as { decisions: { id: string; title: string; value: string; basis: string }[]; changes_asked?: string[] };
      const changes = (input.changes_asked ?? []).map((value) => ({ id: input.decisions.find((item) => item.value === value)!.id, text: value }));
      const cited = input.decisions.filter((item) => item.basis === "explicit" && !changes.some((change) => change.id === item.id)).map((item) => item.id);
      const plan = shopPlan(cited.length > 0 ? cited : ["proposed"], changes);
      return reply(options.drift ? options.drift(plan, changes) : plan);
    }
    if (text.includes("You sort one message")) {
      const said = request.turns.at(-1) ?? "";
      const asked = Object.entries(ASK).find(([, words]) => said.includes(words))?.[0] as keyof typeof ASK | undefined;
      const targets = asked === undefined ? [] : [...request.text.matchAll(/^(\S+?): .*\(feature (\S+)\)$/gm)].filter((match) => TOUCHES[asked].includes(match[2]!)).map((match) => match[1]!);
      return reply({ kind: asked === undefined ? "question" : asked === "add" ? "add" : "change", targets, small: false, question: "" });
    }
    if (role === "architect") {
      const base = JSON.parse(goodAnswer(request).text) as Plan;
      if (!Array.isArray(base.feature_map)) return undefined;
      return reply(architecture(request.text, base));
    }
    if (role === "taskAuthor") {
      const detail = taskDetail(request);
      if (detail) return reply(detail);
    }
    if (text.includes("executing oracle-author@1")) {
      const input = jsonTurn(request.turns) as { featureId?: string } | null;
      if (!input) return undefined;
      const base = JSON.parse(goodAnswer(request).text) as { held_back: { entry_point: string; requirement_ids: string[] }[] };
      for (const check of base.held_back) check.entry_point = `./src/${input.featureId?.slice(2).toLowerCase() ?? "products"}/work.ts`;
      return reply(base);
    }
    if (text.includes("executing feature-planner@1")) {
      const input = jsonTurn(request.turns) as PlannerInput | null;
      if (input) return reply(featurePlan(input));
    }
    return undefined;
  };
  return { answer };
}
