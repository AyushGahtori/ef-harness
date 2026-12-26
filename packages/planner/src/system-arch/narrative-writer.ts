import { JsonPatchError, applyJsonPatch, parsePatchResponse } from "@ef-harness/shared-contracts";
import { unwrapReply } from "./repair-response.js";
import { productDecisions } from "./product-decisions.js";

/** Bump when the guide or the section list changes. */
export const NARRATIVE_PROMPT_VERSION = "narrative-writer@1";
export const MAX_NARRATIVE_REPAIRS = 2;

export type NarrativeSectionKind = "overview" | "flow" | "auth" | "data" | "api" | "payments";

export interface NarrativeParagraph {
  readonly text: string;
  /** Ids of plan nodes the paragraph rests on. Never empty, never unknown. */
  readonly cites: readonly string[];
}

export interface NarrativeSectionDoc {
  readonly slug: string;
  readonly title: string;
  readonly kind: NarrativeSectionKind;
  readonly order: number;
  readonly basis: "model" | "derived";
  readonly paragraphs: readonly NarrativeParagraph[];
}

/** What the writer may talk about. Built from the assembled plan; structural, so this file imports nothing from the renderer. */
export interface NarrativeFacts {
  readonly features: readonly { readonly id: string; readonly title: string }[];
  readonly stack: readonly { readonly name: string; readonly version: string; readonly boundary: string }[];
  readonly conventions: readonly string[];
  readonly decisions: readonly { readonly id: string; readonly title: string; readonly text: string }[];
  readonly adrs: readonly { readonly id: string; readonly title: string; readonly choice: string }[];
  readonly flows: readonly {
    readonly id: string;
    readonly title: string;
    readonly steps: readonly { readonly actor: string; readonly action: string; readonly contract?: string; readonly entity?: string }[];
    readonly failureModes: readonly string[];
  }[];
  readonly entities: readonly {
    readonly id: string;
    readonly table: string;
    readonly owner: string;
    readonly columns: readonly { readonly name: string; readonly type: string }[];
    readonly appendOnly?: boolean;
    readonly stateMachine?: { readonly column: string; readonly states: readonly string[] };
  }[];
  readonly contracts: readonly {
    readonly id: string;
    readonly producer: string;
    readonly route: string;
    readonly method?: string;
    readonly requestType?: string;
    readonly responseType?: string;
    readonly statuses?: readonly { readonly code: number; readonly when: string }[];
  }[];
  readonly rules: readonly { readonly id: string; readonly text: string }[];
  /** Ids that exist outside the lists above (`arch:conventions`, `arch:topology`, `arch:auth`). */
  readonly extraIds: readonly string[];
  /** With a product plan: which topics it has. A topic chosen by a word in the text is written only then. */
  readonly topics?: { readonly payments: boolean; readonly signIn: boolean };
}

export interface NarrativeSectionPlan {
  readonly slug: string;
  readonly title: string;
  readonly kind: NarrativeSectionKind;
  readonly order: number;
  /** Set on flow sections. */
  readonly flowId?: string;
  /** The facts this section may use, as JSON for the model. */
  readonly context: Record<string, unknown>;
}

/** Money only: an order is not a payment. */
export const PAYMENT_WORDS = /\b(?:pay|pays|paid|paying|payments?|checkout|refunds?|billing|invoices?|subscriptions?|stripe)\b/i;
const AUTH_WORDS = /auth|login|logout|session|signup|sign-up|register|password|token|tenant|permission|role/i;

export function knownIdsOf(facts: NarrativeFacts): Set<string> {
  return new Set([
    ...facts.features.map((item) => item.id),
    ...facts.decisions.map((item) => item.id),
    ...facts.adrs.map((item) => item.id),
    ...facts.flows.map((item) => item.id),
    ...facts.entities.map((item) => item.id),
    ...facts.contracts.map((item) => item.id),
    ...facts.rules.map((item) => item.id),
    ...facts.extraIds,
  ]);
}

function slugOf(text: string): string {
  const slug = text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return slug.length > 0 ? slug : "section";
}

function isPaymentFlow(flow: NarrativeFacts["flows"][number], facts: NarrativeFacts): boolean {
  const contractText = flow.steps.flatMap((step) => (step.contract === undefined ? [] : [facts.contracts.find((c) => c.id === step.contract)?.route ?? ""]));
  return PAYMENT_WORDS.test([flow.title, ...flow.steps.map((step) => step.action), ...contractText].join(" "));
}

/** The sections of the narrative, in order. Payments appears only when a payment flow exists. */
export function narrativeSections(facts: NarrativeFacts): NarrativeSectionPlan[] {
  const sections: Omit<NarrativeSectionPlan, "order">[] = [];
  if (facts.features.length > 0 || facts.decisions.length > 0) {
    sections.push({
      slug: "overview",
      title: "Overview",
      kind: "overview",
      context: {
        purposeAndAudience: productDecisions(facts.decisions),
        features: facts.features,
        stack: facts.stack,
      },
    });
  }
  const used = new Set<string>(["overview"]);
  for (const flow of facts.flows) {
    let slug = `flow-${slugOf(flow.title)}`;
    while (used.has(slug)) slug = `${slug}-2`;
    used.add(slug);
    const contractIds = new Set(flow.steps.flatMap((step) => (step.contract === undefined ? [] : [step.contract])));
    const entityIds = new Set(flow.steps.flatMap((step) => (step.entity === undefined ? [] : [step.entity])));
    sections.push({
      slug,
      title: `Flow: ${flow.title}`,
      kind: "flow",
      flowId: flow.id,
      context: {
        flow,
        contracts: facts.contracts.filter((item) => contractIds.has(item.id)),
        entities: facts.entities.filter((item) => entityIds.has(item.id) || entityIds.has(item.table)),
      },
    });
  }
  const authContracts = facts.contracts.filter((item) => AUTH_WORDS.test(`${item.route} ${item.id}`));
  const authRules = facts.rules.filter((item) => AUTH_WORDS.test(`${item.id} ${item.text}`));
  const authAdrs = facts.adrs.filter((item) => AUTH_WORDS.test(`${item.title} ${item.choice}`));
  if (facts.topics?.signIn !== false && (authContracts.length + authRules.length + authAdrs.length > 0 || facts.extraIds.includes("arch:auth"))) {
    sections.push({
      slug: "auth-security",
      title: "Auth and security",
      kind: "auth",
      context: { contracts: authContracts, rules: authRules, adrs: authAdrs, authNode: facts.extraIds.includes("arch:auth") ? "arch:auth" : null },
    });
  }
  if (facts.entities.length > 0) {
    sections.push({ slug: "data-model", title: "Data model", kind: "data", context: { entities: facts.entities } });
  }
  if (facts.contracts.length > 0) {
    sections.push({ slug: "api", title: "API", kind: "api", context: { contracts: facts.contracts } });
  }
  const paymentFlows = facts.topics?.payments === false ? [] : facts.flows.filter((flow) => isPaymentFlow(flow, facts));
  if (paymentFlows.length > 0) {
    const contractIds = new Set(paymentFlows.flatMap((flow) => flow.steps.flatMap((step) => (step.contract === undefined ? [] : [step.contract]))));
    sections.push({
      slug: "payments",
      title: "Payments",
      kind: "payments",
      context: {
        flows: paymentFlows,
        contracts: facts.contracts.filter((item) => contractIds.has(item.id) || PAYMENT_WORDS.test(item.route)),
        entities: facts.entities.filter((item) => PAYMENT_WORDS.test(item.table)),
      },
    });
  }
  return sections.map((section, index) => ({ ...section, order: index + 1 }));
}

/** Strict check of one model answer: `{ paragraphs: [{ text, cites }] }`, every paragraph cited, every cite known. */
export function validateNarrative(raw: unknown, known: ReadonlySet<string>): { paragraphs: NarrativeParagraph[] } | { problems: string[] } {
  const problems: string[] = [];
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { problems: ["the answer must be a JSON object"] };
  const record = raw as Record<string, unknown>;
  for (const key of Object.keys(record)) if (key !== "paragraphs") problems.push(`unknown key ${key}`);
  if (!Array.isArray(record.paragraphs) || record.paragraphs.length === 0) return { problems: [...problems, "paragraphs must be a non-empty array"] };
  const paragraphs: NarrativeParagraph[] = [];
  record.paragraphs.forEach((item, index) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      problems.push(`paragraphs[${String(index)}] must be an object {text, cites}`);
      return;
    }
    const entry = item as Record<string, unknown>;
    const text = typeof entry.text === "string" ? entry.text.trim() : "";
    if (text.length === 0) problems.push(`paragraphs[${String(index)}].text must be a non-empty string`);
    const cites = Array.isArray(entry.cites) ? entry.cites.filter((cite): cite is string => typeof cite === "string") : [];
    if (cites.length === 0) problems.push(`paragraphs[${String(index)}] cites nothing; every paragraph needs at least one id from the plan`);
    for (const cite of cites) if (!known.has(cite)) problems.push(`paragraphs[${String(index)}] cites ${cite}, which is not in the plan`);
    paragraphs.push({ text, cites });
  });
  return problems.length === 0 ? { paragraphs } : { problems };
}

/** The conversation node a section is written in. The daemon backs it with a persisted model session. */
export interface NarrativeNode {
  fork(key: string): NarrativeNode;
  ask(instruction: string, meta: { readonly sectionSlug: string; readonly index?: number; readonly total?: number }): Promise<Record<string, unknown> | null>;
  repair(violations: readonly string[], meta: { readonly sectionSlug: string; readonly index?: number; readonly total?: number }): Promise<Record<string, unknown> | null>;
}

export interface NarrativePort {
  /** Opens the parent; its snapshot holds the plan-wide facts and the list of ids a paragraph may cite. */
  open(shared: unknown): NarrativeNode;
}

export interface WriteNarrativeInput {
  readonly facts: NarrativeFacts;
  readonly port: NarrativePort | null;
  readonly parallelism?: number;
  readonly onFallback?: (slug: string, reason: string) => void;
}

export function narrativeInstruction(section: NarrativeSectionPlan): string {
  return `Write the "${section.title}" section.\n${JSON.stringify({ section: section.slug, kind: section.kind, context: section.context })}`;
}

export function narrativeShared(facts: NarrativeFacts): Record<string, unknown> {
  return { stack: facts.stack, conventions: facts.conventions, citable: [...knownIdsOf(facts)].sort() };
}

/**
 * Writes every section of the narrative. One fork of the parent session per section. With no port, or
 * when the model cannot produce a cited, valid answer in two patch repairs, the section is derived
 * from the facts and marked `derived`.
 */
export async function writeNarrative(input: WriteNarrativeInput): Promise<NarrativeSectionDoc[]> {
  const sections = narrativeSections(input.facts);
  const known = knownIdsOf(input.facts);
  const results = new Map<string, NarrativeSectionDoc>();
  const derive = (section: NarrativeSectionPlan): NarrativeSectionDoc => deriveSection(section, input.facts, known);
  if (input.port === null) {
    for (const section of sections) results.set(section.slug, derive(section));
  } else {
    const parent = input.port.open(narrativeShared(input.facts));
    let next = 0;
    const worker = async (): Promise<void> => {
      for (;;) {
        const section = sections[next];
        next += 1;
        if (section === undefined) return;
        const paragraphs = await askSection(parent.fork(`section:${section.slug}`), section, known, (reason) => input.onFallback?.(section.slug, reason), sections.length);
        results.set(section.slug, paragraphs === null ? derive(section) : { slug: section.slug, title: section.title, kind: section.kind, order: section.order, basis: "model", paragraphs });
      }
    };
    await Promise.all(Array.from({ length: Math.min(Math.max(1, Math.floor(input.parallelism ?? 4)), sections.length) }, () => worker()));
  }
  return sections.flatMap((section) => {
    const doc = results.get(section.slug);
    return doc === undefined || doc.paragraphs.length === 0 ? [] : [doc];
  });
}

async function askSection(
  node: NarrativeNode,
  section: NarrativeSectionPlan,
  known: ReadonlySet<string>,
  fail: (reason: string) => void,
  total: number,
): Promise<NarrativeParagraph[] | null> {
  const meta = { sectionSlug: section.slug, index: section.order, total };
  try {
    let base = await node.ask(narrativeInstruction(section), meta);
    if (base === null) {
      fail("the model returned no JSON object");
      return null;
    }
    let verdict = validateNarrative(base, known);
    for (let repairs = 0; "problems" in verdict && repairs < MAX_NARRATIVE_REPAIRS; repairs += 1) {
      const response = await node.repair(verdict.problems, meta);
      if (response === null) {
        verdict = { problems: ["the repair reply was not a JSON object"] };
        continue;
      }
      try {
        // The whole section sent again instead of a patch is read, not refused.
        base = "problems" in validateNarrative(response, known) ? (applyJsonPatch(base, parsePatchResponse(unwrapReply(response))) as Record<string, unknown>) : response;
      } catch (error) {
        verdict = { problems: [`the patch was rejected: ${error instanceof JsonPatchError ? error.message : String(error)}`] };
        continue;
      }
      verdict = validateNarrative(base, known);
    }
    if ("problems" in verdict) {
      fail(verdict.problems.join("; "));
      return null;
    }
    return verdict.paragraphs;
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
    return null;
  }
}

/** The offline narrative: plain sentences built from the facts, every paragraph citing what it states. */
export function deriveNarrative(facts: NarrativeFacts): NarrativeSectionDoc[] {
  const known = knownIdsOf(facts);
  return narrativeSections(facts).flatMap((section) => {
    const doc = deriveSection(section, facts, known);
    return doc.paragraphs.length === 0 ? [] : [doc];
  });
}

function keepKnown(ids: readonly (string | undefined)[], known: ReadonlySet<string>): string[] {
  return [...new Set(ids.filter((id): id is string => id !== undefined && known.has(id)))];
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size));
  return out;
}

function deriveSection(section: NarrativeSectionPlan, facts: NarrativeFacts, known: ReadonlySet<string>): NarrativeSectionDoc {
  const paragraphs: NarrativeParagraph[] = [];
  const add = (text: string, cites: readonly (string | undefined)[]): void => {
    const ids = keepKnown(cites, known);
    if (text.trim().length > 0 && ids.length > 0) paragraphs.push({ text: text.trim(), cites: ids });
  };
  const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();
  switch (section.kind) {
    case "overview": {
      for (const decision of productDecisions(facts.decisions)) {
        add(`${decision.title}: ${oneLine(decision.text.length > 0 ? decision.text : decision.title)}`, [decision.id]);
      }
      if (facts.features.length > 0) {
        add(`The product is built as ${String(facts.features.length)} features: ${facts.features.map((item) => item.title).join(", ")}.`, facts.features.map((item) => item.id));
      }
      if (facts.stack.length > 0) {
        add(`It runs on ${facts.stack.map((item) => `${item.name} ${item.version}`.trim()).join(", ")}.`, [...facts.extraIds.filter((id) => id === "arch:topology"), ...facts.features.slice(0, 1).map((item) => item.id)]);
      }
      break;
    }
    case "flow": {
      const flow = facts.flows.find((item) => item.id === section.flowId);
      if (flow === undefined) break;
      // The prose names no ids; the step's contract and entity are cited instead, and the reader sees them under Sources.
      const steps = flow.steps.map((step, index) => `${String(index + 1)}. ${step.actor} ${oneLine(step.action)}.`);
      add(`${flow.title} runs in ${String(flow.steps.length)} ${flow.steps.length === 1 ? "step" : "steps"}. ${steps.join(" ")}`, [flow.id, ...flow.steps.flatMap((step) => [step.contract, step.entity])]);
      if (flow.failureModes.length > 0) add(`What can go wrong: ${flow.failureModes.map(oneLine).join("; ")}.`, [flow.id]);
      break;
    }
    case "auth": {
      const ctx = section.context as { contracts?: NarrativeFacts["contracts"]; rules?: NarrativeFacts["rules"]; adrs?: NarrativeFacts["adrs"]; authNode?: string | null };
      for (const adr of ctx.adrs ?? []) add(`${adr.title}: ${oneLine(adr.choice)}`, [adr.id]);
      for (const rule of ctx.rules ?? []) add(oneLine(rule.text), [rule.id]);
      for (const group of chunk(ctx.contracts ?? [], 4)) {
        add(`Access is handled by ${group.map((item) => `${item.method ?? ""} ${item.route}`.trim()).join(", ")}.`, group.map((item) => item.id));
      }
      if (paragraphs.length === 0 && ctx.authNode) add("Authentication, tenant and session handling is described in the architecture's auth node.", [ctx.authNode]);
      break;
    }
    case "data": {
      for (const group of chunk(facts.entities, 3)) {
        const text = group
          .map((entity) => {
            const columns = entity.columns.slice(0, 8).map((column) => `${column.name} (${column.type})`).join(", ");
            const machine = entity.stateMachine === undefined ? "" : ` Its ${entity.stateMachine.column} moves through ${entity.stateMachine.states.join(", ")}.`;
            return `Table ${entity.table}, owned by ${entity.owner}, holds ${columns}.${entity.appendOnly === true ? " Rows are only ever added." : ""}${machine}`;
          })
          .join(" ");
        add(text, group.map((entity) => entity.id));
      }
      break;
    }
    case "api": {
      for (const group of chunk(facts.contracts.filter((item) => item.route !== ""), 4)) {
        const text = group
          .map((item) => `${`${item.method ?? ""} ${item.route}`.trim()} (${item.id})${item.producer ? ` is produced by ${item.producer}` : ""}${item.responseType === undefined ? "" : ` and returns ${item.responseType}`}${item.statuses === undefined || item.statuses.length === 0 ? "" : `; it answers ${item.statuses.map((status) => String(status.code)).join(", ")}`}.`)
          .join(" ");
        add(text, group.map((item) => item.id));
      }
      break;
    }
    case "payments": {
      const ctx = section.context as { flows?: NarrativeFacts["flows"]; contracts?: NarrativeFacts["contracts"]; entities?: NarrativeFacts["entities"] };
      for (const flow of ctx.flows ?? []) {
        add(`${flow.title}: ${flow.steps.map((step) => `${step.actor} ${oneLine(step.action)}`).join("; ")}.`, [flow.id, ...flow.steps.flatMap((step) => [step.contract, step.entity])]);
      }
      for (const group of chunk(ctx.contracts ?? [], 4)) {
        add(`Payment routes: ${group.map((item) => `${item.method ?? ""} ${item.route}`.trim()).join(", ")}.`, group.map((item) => item.id));
      }
      break;
    }
  }
  return { slug: section.slug, title: section.title, kind: section.kind, order: section.order, basis: "derived", paragraphs };
}
