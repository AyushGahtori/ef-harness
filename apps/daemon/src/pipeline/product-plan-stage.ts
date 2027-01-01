/**
 * The product plan step at the end of spec expansion: one model call, checks by code, one repair round. Its result is
 * kept in the project and its items are stored as spec_item nodes, so features can implement them.
 */
import { SHOP_WORDING } from "@ef-harness/shared-contracts";
import { parseJsonRecord } from "./planning-stage-support.js";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { bindKnowledgeGraph, type ProjectStateDb } from "@ef-harness/db";
import {
  addLaterItems, settleByDesign, changedRules, fitOwnerWords, keepLifecycles, keepReviewLater, keptMessages, lostLifecycles, lostRules,
  inVersionOne,
  isPasswordRule,
  markCodeRules,
  NEWEST_CHANGE,
  keepSettings,
  keepUnconcerned,
  namesTheChange,
  quotedSentence,
  sentencesOf,
  withoutCodeWritten,
  protectManagers,
  withoutEmptyPromises,
  isUsableProductPlan,
  keepBuilt,
  keepCapabilities,
  lostCapabilities,
  lostMessage,
  parseProductPlan,
  productRequirements,
  putOffWishes,
  renderProductMd,
  unbuiltTitles,
  settleIds,
  validateProductPlan,
  withRetentionAssumption,
  PRODUCT_DOC,
  type ProductCapability,
  type ProductLifecycle,
  type ProductRule,
  type ProductDecision,
  type ProductPlan,
  type ProductPlanRecord,
} from "@ef-harness/planner";
import { buildCatalogPack, readProjectLocalQuestions } from "../discovery/discovery-catalog.js";
import { describeError } from "../diagnostics/describe-error.js";
import { ownerSources, type OwnerSource } from "../discovery/owner-text.js";
import type { ModelGateway } from "../models/model-gateway.js";
import { saveWeakParts } from "./plan-walk.js";
import { PRODUCT_OPEN_PAGES_PROMPT, PRODUCT_PLAN_PROMPT } from "../prompts/product-plan.js";
import { runStopSignal } from "./run-stop.js";
import { researchProduct } from "./product-research.js";
import { hasScreens } from "./pipeline-planning-inputs.js";
import type { ExpandedSpecArtifact } from "./spec-expansion-stage.js";

const META_PRODUCT_PLAN = "product_plan";
/** Earlier plans by what they were made from, so that an answer changed back brings its plan back. */
const META_HISTORY = "product_plan_history";
const HISTORY_SIZE = 6;
/** How much of the owner's conversation and of their documents one call is given. */
const MESSAGE_CHARS = 16_000;
const DOCUMENT_CHARS = 40_000;
const NODE_RECORD = "product_plan_item";

interface StoredProductPlan extends ProductPlanRecord {
  /** What it was made from; the same inputs are never paid for twice. */
  readonly inputHash: string;
}

/** A plan stored before rules carried EF's mark gets it here, by EF's own wording. */
const marked = (record: StoredProductPlan): StoredProductPlan => (record?.plan?.rules ? { ...record, plan: markCodeRules(record.plan) } : record);

export function readProductPlan(stateDb: Pick<ProjectStateDb, "getMeta">): StoredProductPlan | null {
  try {
    const parsed = JSON.parse(stateDb.getMeta(META_PRODUCT_PLAN) || "null") as StoredProductPlan | null;
    return parsed?.plan?.capabilities ? marked(parsed) : null;
  } catch {
    return null;
  }
}

function readHistory(stateDb: Pick<ProjectStateDb, "getMeta">): Record<string, StoredProductPlan> {
  try {
    const kept = (JSON.parse(stateDb.getMeta(META_HISTORY) || "{}") ?? {}) as Record<string, StoredProductPlan>;
    return Object.fromEntries(Object.entries(kept).map(([key, record]) => [key, marked(record)]));
  } catch {
    return {};
  }
}

/** Keeps the record as the current plan and in the history, newest last. */
function saveRecord(stateDb: ProjectStateDb, record: StoredProductPlan): void {
  const history = readHistory(stateDb);
  const before = readProductPlan(stateDb);
  for (const item of before ? [before, record] : [record]) {
    delete history[item.inputHash];
    history[item.inputHash] = item;
  }
  stateDb.setMeta(META_HISTORY, JSON.stringify(Object.fromEntries(Object.entries(history).slice(-HISTORY_SIZE))));
  stateDb.setMeta(META_PRODUCT_PLAN, JSON.stringify(record));
}

/** Every document gets a share: the short ones whole, the longest ones cut. */
function fitDocuments(sources: readonly OwnerSource[]): { readonly documents: OwnerSource[]; readonly cut: string[] } {
  let left = DOCUMENT_CHARS;
  let count = sources.length;
  const share = new Map<OwnerSource, number>();
  for (const source of [...sources].sort((a, b) => a.text.length - b.text.length)) {
    const take = Math.min(source.text.length, Math.floor(left / count));
    share.set(source, take);
    left -= take;
    count -= 1;
  }
  return {
    documents: sources.map((source) => ({ from: source.from, text: source.text.slice(0, share.get(source)) })),
    cut: sources.filter((source) => share.get(source)! < source.text.length).map((source) => source.from),
  };
}

/** The titles of the features that are built, which a first product plan must not leave out. */
function builtFeatures(stateDb: ProjectStateDb): string[] {
  const rows = stateDb.writer.all(
    `SELECT DISTINCT n.title AS title FROM nodes n JOIN task_runtime t ON t.feature = n.id
      WHERE n.kind = 'feature' AND n.status = 'active' AND n.id <> 'phase0-foundation' AND t.state IN ('ACCEPTED', 'MERGED_TO_FEATURE')
      ORDER BY n.title`,
  ) as readonly Record<string, unknown>[];
  return rows.map((row) => String(row.title));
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
    ...input.expandedSpec.decisions.map((item) => ({ id: item.id, title: item.title, value: saidWhole(item.value), basis: item.basis })),
    ...input.changes.map((item) => ({ id: item.id, title: "Change the owner asked for (newer wins)", value: item.text, basis: "explicit" })),
  ];
  const sources = ownerSources(input.stateDb);
  const inputHash = createHash("sha256")
    .update(JSON.stringify({ decisions, exclusions: input.exclusions, ...(sources.length > 0 ? { sources } : {}) }))
    .digest("hex")
    .slice(0, 24);
  if (stored?.inputHash === inputHash) return stored;
  const screens = hasScreens(input.expandedSpec.profile);
  const history = ownerHistory(input.ownerWords, inOwnerWords(input.stateDb, decisions), input.changes);
  // An answer changed back: the plan made from these inputs before is the plan again.
  const earlier = readHistory(input.stateDb)[inputHash];
  // Not one that leaves pages open on words the owner has added to since.
  if (earlier !== undefined && (earlier.plan.access ?? []).every((entry) => entry.confirmed !== true || entry.checked === digest(writtenAfter(history, entry.open_by)))) {
    const again = stored ? { ...earlier, plan: keepReviewLater(stored.plan, earlier.plan) } : earlier;
    storeItems(input.stateDb, again.plan, decisions, screens);
    saveRecord(input.stateDb, again);
    return again;
  }
  if (!input.modelGateway) return stored;

  // The model copies short ids (D1, D2) far more reliably than node ids.
  const short = new Map(decisions.map((item, index) => [item.id, `D${String(index + 1)}`]));
  const real = new Map([...short].map(([id, name]) => [name, id]));
  const asked = decisions.map((item) => ({ ...item, id: short.get(item.id)! }));
  const messagesGiven = fitOwnerWords(input.ownerWords, MESSAGE_CHARS);
  const documentsGiven = fitDocuments(sources);
  const cut = [...(messagesGiven.cut ? ["the middle of the messages"] : []), ...documentsGiven.cut.map((from) => `the end of ${from}`)];
  const built = stored === null ? builtFeatures(input.stateDb) : [];
  const before = stored ? renameDecisions(stored.plan, short) : null;
  const stops = [input.signal, runStopSignal()].filter((signal): signal is AbortSignal => signal !== undefined);
  const stop = AbortSignal.any(stops);
  // Looked up once; a changed plan of the same project uses the same facts.
  const lookUp = stored?.research?.length
    ? { facts: stored.research }
    : await endOnStop(stop, researchProduct({ modelGateway: input.modelGateway, outline: input.expandedSpec.domainOutline, signal: stop, ...(input.onNote ? { onNote: input.onNote } : {}), ...(input.network ? { network: input.network } : {}), ...(input.onLog ? { onLog: input.onLog } : {}) }));
  const research = lookUp.facts;
  const request = {
    title: input.expandedSpec.title,
    owner_messages: messagesGiven.text,
    ...(documentsGiven.documents.length > 0 ? { owner_documents: documentsGiven.documents } : {}),
    ...(cut.length > 0 ? { cut_for_length: cut } : {}),
    ...(built.length > 0 ? { already_built: built } : {}),
    decisions: asked,
    ruled_out: input.exclusions,
    domain_outline: input.expandedSpec.domainOutline ?? null,
    // Without what EF wrote into it: none of that is the owner's.
    ...(before ? { earlier_plan: forModelOf(before) } : {}),
    ...(research.length > 0 ? { web_research: research } : {}),
    ...(input.changes.length > 0 ? { changes_asked: input.changes.map((item) => item.text) } : {}),
  };
  const facts = { decisions: asked, exclusions: input.exclusions, ownerWords: [input.ownerWords, ...sources.map((source) => source.text), ...input.changes.map((item) => item.text)].join("\n") };
  // What is new or says something else since the plan before: only that explains a capability going away.
  const changed = new Set(stored ? decisions.filter((item) => stored.sources[item.id] !== item.value.slice(0, 160)).map((item) => short.get(item.id)!) : []);
  const keptFacts = { ...facts, changed };
  const taken = new Set(
    (input.stateDb.writer.all("SELECT id FROM nodes WHERE COALESCE(json_extract(fields, '$.record_type'), '') <> ?", [NODE_RECORD]) as readonly Record<string, unknown>[]).map((row) => String(row.id)),
  );
  // Every capability seen so far: the plan before, then each answer.
  const seen = new Map<string, ProductCapability>((before?.capabilities ?? []).filter((item) => inVersionOne(item.priority)).map((item) => [item.id.toLowerCase(), item]));
  const permitted = [...(before?.permissions ?? [])];
  const seenRules = new Map((before?.rules ?? []).filter((item) => !isPasswordRule(item)).map((item) => [item.id.toLowerCase(), item]));
  const seenLives = new Map((before?.lifecycles ?? []).map((item) => [item.thing.toLowerCase(), item]));
  const factsFor = (plan: ProductPlan) => ({ ...keptFacts, ...(plan.removed ? { removed: plan.removed } : {}) });
  const lost = (plan: ProductPlan) => ({
    capabilities: lostCapabilities([...seen.values()], plan, factsFor(plan)),
    rules: lostRules([...seenRules.values()], plan, factsFor(plan)),
    lifecycles: lostLifecycles([...seenLives.values()], plan, factsFor(plan)),
  });

  // What any answer left out. Put back by code, or by the model because it was told to, the owner hears of it.
  const droppedOnce = { capabilities: new Map<string, ProductCapability>(), rules: new Map<string, ProductRule>(), lifecycles: [] as ProductLifecycle[] };
  const noteDropped = (gone: ReturnType<typeof lost>): void => {
    for (const item of gone.capabilities) droppedOnce.capabilities.set(item.id, item);
    for (const item of gone.rules) droppedOnce.rules.set(item.id, item);
    droppedOnce.lifecycles.push(...gone.lifecycles);
  };

  const reworded = (plan: ProductPlan): string[] =>
    changedRules([...seenRules.values()], plan, factsFor(plan)).map(({ old, now }) => `rule ${old.id} said "${old.text.slice(0, 160)}" before and now says "${now.text.slice(0, 160)}", with no answer that changed it.`);

  // The second question's answers, by sentence, pages and what was written since: none is asked twice for the same words.
  const ownerTexts = [facts.ownerWords, ...decisions.filter((item) => item.basis === "explicit").map((item) => item.value)];
  // null: asked in this run and not answered.
  const answered = new Map<string, boolean | null>();
  const openKey = (actor: string, sentence: string, checked: string): string => `${actor.toLowerCase()}|${sentence}|${checked}`;
  for (const entry of stored?.plan.access ?? []) {
    const sentence = quotedSentence(entry.open_by, ownerTexts);
    if (sentence !== undefined && entry.confirmed !== undefined && entry.checked !== undefined) answered.set(openKey(entry.actor, sentence, entry.checked), entry.confirmed);
  }
  const confirmAccess = async (plan: ProductPlan): Promise<ProductPlan> => {
    if (plan.access === undefined) return plan;
    const access: { actor: string; open_by: string; confirmed?: boolean; checked?: string }[] = [];
    for (const { actor, open_by } of plan.access) {
      const sentence = quotedSentence(open_by, ownerTexts);
      if (sentence === undefined) {
        access.push({ actor, open_by });
        continue;
      }
      const later = writtenAfter(history, open_by);
      const checked = digest(later);
      let confirmed = answered.get(openKey(actor, sentence, checked));
      if (confirmed === undefined) {
        confirmed = (await asksForOpenPages(input, stop, { sentence, written_later: later, people: plan.actors.map((item) => item.name), pages_of: actor })) ?? null;
        answered.set(openKey(actor, sentence, checked), confirmed);
      }
      // No answer is a no for this plan; without `checked` a later one asks again.
      access.push({ actor, open_by, ...(confirmed === null ? {} : { confirmed, checked }) });
    }
    return { ...plan, access };
  };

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
      const parsed = parseProductPlan(answer, new Set(research.map((fact) => fact.url)));
      const plan = parsed === null || !isUsableProductPlan(parsed) ? parsed : await confirmAccess(before ? keepSettings(before, parsed) : parsed);
      let problems = ['The answer was not a usable plan. Return one JSON object with "actors" and at least one "must" capability with id, title, actor and story.'];
      if (isUsableProductPlan(plan)) {
        const settled = settleIds(plan, taken);
        const faults = validateProductPlan(plan, facts);
        const gone = lost(settled);
        if (before) noteDropped(gone);
        problems = [
          ...faults,
          ...gone.capabilities.map(lostMessage),
          ...gone.rules.map((item) => `rule ${item.id} ("${item.text.slice(0, 160)}") was in the plan before and is now gone. Keep it with the same id. Only when a change the owner asked for takes it out, list it in "removed".`),
          ...gone.lifecycles.map((item) => {
            const moves = item.moves.map((move) => `${move.from} to ${move.to}`);
            return `lifecycle ${item.thing}: the plan before had ${[...item.states.map((state) => `state "${state}"`), ...moves.map((move) => `the move ${move}`)].join(", ")}. Keep that. Only when a change the owner asked for takes it out, list the thing in "removed".`;
          }),
          ...reworded(settled),
          ...(before && !namesTheChange(settled, changed) ? [`Nothing in your plan names ${[...changed].join(", ")} as its reason. Put it in "basis" of everything that change alters or adds, or in "removed" with what it takes out.`] : []),
          ...(keepBuilt(settled, built) === settled ? [] : [`capabilities: every feature in "already_built" is a capability of version 1 with that title. Missing: ${keepBuilt(settled, built).capabilities.slice(settled.capabilities.length).map((item) => item.title).join(", ")}.`]),
        ];
        for (const item of settled.capabilities) if (inVersionOne(item.priority) && !seen.has(item.id.toLowerCase())) seen.set(item.id.toLowerCase(), item);
        permitted.push(...settled.permissions);
        // A rule or lifecycle that is itself at fault is not one to hold on to.
        for (const item of settled.rules) if (!seenRules.has(item.id.toLowerCase()) && !faults.some((fault) => fault.startsWith(`rule ${item.id}:`))) seenRules.set(item.id.toLowerCase(), item);
        for (const item of settled.lifecycles) if (!seenLives.has(item.thing.toLowerCase()) && !faults.some((fault) => fault.startsWith(`lifecycle ${item.thing}:`))) seenLives.set(item.thing.toLowerCase(), item);
        if (best === null || problems.length < best.problems.length) best = { plan: settled, problems };
      }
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

  saveWeakParts(input.stateDb, { product: best !== null ? undefined : stored ? "earlier" : "failed" });
  if (best === null) {
    if (stored) {
      input.onNote?.("The product plan could not be updated with your latest change. The earlier one is used, and your change is given to the design as it is.");
      return stored;
    }
    input.onNote?.("EF could not make a product plan this time, so the design is made from the general requirement list.");
    return null;
  }

  // What is still missing after the repair is put back by code, and the open points are those of the plan kept.
  const gone = lost(best.plan);
  noteDropped(gone);
  const back = keepCapabilities(best.plan, gone.capabilities, permitted);
  const restored = gone.rules.length + gone.lifecycles.length === 0 ? back : { ...back, rules: [...back.rules, ...gone.rules], lifecycles: keepLifecycles(back.lifecycles, gone.lifecycles) };
  const complete = keepBuilt(restored, built);
  const reviewed = before ? keepReviewLater(before, complete, factsFor(best.plan)) : complete;
  // Told and told again: what the model still leaves open to strangers is closed by code.
  const written = withoutEmptyPromises(protectManagers(reviewed, [facts.ownerWords], decisions.map((item) => item.value)));
  // What the change does not concern is the plan before, letter by letter.
  const whole = before
    ? keepUnconcerned(before, written, { changed, known: new Set(asked.map((item) => item.id)), words: asked.filter((item) => changed.has(item.id)).map((item) => item.value) }, (item) => !best!.plan.capabilities.some((one) => one.id === item.id))
    : written;
  if (whole !== best.plan) input.onLog?.("warn", "product_plan.capabilities_kept", { count: whole.capabilities.length - best.plan.capabilities.length + gone.rules.length + gone.lifecycles.length });
  // Built features and what a review put off, added by code where the model left them out.
  const added = whole.capabilities.filter((item) => !restored.capabilities.some((one) => one.id === item.id));
  const open = [...keptMessages(stillIn(whole, droppedOnce, added)), ...validateProductPlan(whole, facts), ...putOffWishes(whole, asked), ...reworded(whole)];
  // Back to the real ids, in the plan and in the messages about it.
  const problems = open.map((item) => item.replace(/\bD\d+\b/g, (name) => decisions.find((one) => one.id === real.get(name))?.title ?? name));
  const record: StoredProductPlan = {
    inputHash,
    screens,
    // What a change took out is done with once the plan is made.
    plan: withRetentionAssumption({ ...renameDecisions(whole, real), removed: undefined }, decisions.map((item) => item.value)),
    problems,
    ...(research.length > 0 ? { research } : {}),
    ...("noSource" in lookUp && lookUp.noSource ? { noSource: lookUp.noSource } : {}),
    sources: Object.fromEntries(decisions.map((item) => [item.id, item.value.slice(0, 160)])),
  };
  // The items first: a record without them would be taken as done and never stored again.
  storeItems(input.stateDb, record.plan, decisions, screens);
  saveRecord(input.stateDb, record);
  if (problems.length > 0) input.onNote?.(`The product plan still has ${String(problems.length)} open point(s); they are listed in PRODUCT.md.`);
  return record;
}

/** Of what was left out on the way, the part the finished plan holds. */
function stillIn(
  plan: ProductPlan,
  dropped: { readonly capabilities: ReadonlyMap<string, ProductCapability>; readonly rules: ReadonlyMap<string, ProductRule>; readonly lifecycles: readonly ProductLifecycle[] },
  added: readonly ProductCapability[],
): Parameters<typeof keptMessages>[0] {
  const lives = new Map<string, { thing: string; states: Set<string>; moves: Map<string, ProductLifecycle["moves"][number]>; basis: readonly string[] }>();
  for (const item of dropped.lifecycles) {
    const now = plan.lifecycles.find((one) => one.thing === item.thing);
    if (!now) continue;
    const life = lives.get(item.thing) ?? { thing: item.thing, states: new Set<string>(), moves: new Map(), basis: item.basis };
    for (const state of item.states) if (now.states.includes(state)) life.states.add(state);
    for (const move of item.moves) if (now.moves.some((one) => one.from === move.from && one.to === move.to)) life.moves.set(`${move.from}>${move.to}`, move);
    lives.set(item.thing, life);
  }
  return {
    capabilities: [...[...dropped.capabilities.values()].filter((item) => plan.capabilities.some((one) => one.id === item.id && inVersionOne(one.priority))), ...added.filter((item) => !dropped.capabilities.has(item.id))],
    rules: [...dropped.rules.values()].filter((item) => plan.rules.some((one) => one.id === item.id)),
    lifecycles: [...lives.values()].map((item) => ({ ...item, states: [...item.states], moves: [...item.moves.values()] })).filter((item) => item.states.length + item.moves.length > 0),
  };
}

/** Keeps with the plan what no task delivers, so PRODUCT.md says it, also when it is written again later. */
export function noteUnbuilt(stateDb: ProjectStateDb, featurePlans: readonly unknown[]): StoredProductPlan | null {
  const record = readProductPlan(stateDb);
  if (record === null) return null;
  const next = { ...record, unbuilt: unbuiltTitles(record.plan, featurePlans) };
  saveRecord(stateDb, next);
  return next;
}

/**
 * A walk-through found something that needs more than version 1: it goes into the plan as "later", and PRODUCT.md is
 * written again where it was already written.
 */
export function addReviewLaterItems(
  stateDb: ProjectStateDb,
  found: readonly { readonly case: string; readonly problem: string; readonly change: string }[],
  plansDir: string,
): void {
  const record = readProductPlan(stateDb);
  if (record === null || found.length === 0) return;
  // A case that is already a later item needs no second one.
  const listed = new Set(record.plan.capabilities.filter((item) => !inVersionOne(item.priority)).map((item) => item.id));
  const plan = addLaterItems(record.plan, found.filter((item) => !listed.has(item.case)));
  if (plan === record.plan) return;
  const next = { ...record, plan };
  saveRecord(stateDb, next);
  const file = path.join(plansDir, PRODUCT_DOC);
  if (fs.existsSync(file)) fs.writeFileSync(file, renderProductMd(next), "utf8");
}

/** Once the design is accepted: what it settled is said in the product plan and its requirement texts too. */
export function settleProductPlan(stateDb: ProjectStateDb): void {
  const record = readProductPlan(stateDb);
  if (record === null) return;
  const calls = (stateDb.writer.all("SELECT fields FROM nodes WHERE kind = 'contract' AND status = 'active'") as readonly Record<string, unknown>[]).map((row) => {
    const fields = parseJsonRecord(row.fields);
    return { method: String(fields.method ?? ""), route: String(fields.route ?? ""), requestType: String(fields.request_type ?? "") };
  });
  const plan = settleByDesign(record.plan, calls);
  if (plan === record.plan) return;
  saveRecord(stateDb, { ...record, plan });
  const texts = new Map(productRequirements(plan, [], { screens: record.screens ?? false }).map((item) => [item.id, item.text]));
  const rows = stateDb.writer.all("SELECT id, title, text, fields FROM nodes WHERE status = 'active' AND kind = 'spec_item'") as readonly Record<string, unknown>[];
  const changed = rows.filter((row) => parseJsonRecord(row.fields).record_type === NODE_RECORD && texts.has(String(row.id)) && texts.get(String(row.id)) !== row.text);
  if (changed.length === 0) return;
  bindKnowledgeGraph(stateDb).commitChangeSet({
    origin: "planner",
    author: "product-plan@1",
    summary: "the product plan says what the design settled",
    nodes: changed.map((row) => ({ op: "update" as const, class: "compatible" as const, id: String(row.id), title: String(row.title), text: texts.get(String(row.id))!, status: "active" as const, fields: parseJsonRecord(row.fields) })),
    edges: [],
  });
}

/** Undefined when the question got no answer; the password stays then, and a later plan may ask again. */
async function asksForOpenPages(input: ProductPlanInput, stop: AbortSignal, asked: { readonly sentence: string; readonly written_later: readonly string[]; readonly people: readonly string[]; readonly pages_of: string }): Promise<boolean | undefined> {
  try {
    const response = await endOnStop(stop, input.modelGateway!.adapterForRole("architect").completeJson({
      signal: stop,
      systemPrompt: PRODUCT_OPEN_PAGES_PROMPT.text,
      promptVersion: `${PRODUCT_OPEN_PAGES_PROMPT.id}@${PRODUCT_OPEN_PAGES_PROMPT.version}`,
      messages: [{ role: "user", text: `<data source="sentence">\n${escapeData(JSON.stringify(asked))}\n</data>` }],
      feature: "spec-expansion:product-plan",
      stage: "spec_expansion",
      activityLabel: "Product Plan",
      taskProfile: { kind: "spec_expansion" },
      attempt: 1,
    }));
    const answer = (response.parsed as { open_to_anyone?: unknown } | null)?.open_to_anyone;
    // "unclear" is an answer too: the password stays, and the same words are not asked about again.
    if (answer === "yes" || answer === true) return true;
    return answer === "no" || answer === "unclear" || answer === false ? false : undefined;
  } catch (error) {
    stop.throwIfAborted();
    input.onLog?.("warn", "product_plan.open_pages_unanswered", describeError(error));
    return undefined;
  }
}

/** The plan as the model is shown it: nothing EF wrote, and none of the second question's answers. */
function forModelOf(plan: ProductPlan): ProductPlan {
  const clean = withoutCodeWritten(plan);
  return clean.access === undefined ? clean : { ...clean, access: clean.access.map(({ actor, open_by }) => ({ actor, open_by })) };
}

/** "owner_only" says too little on its own: the plan writer is given the whole sentence. */
export function saidWhole(value: string): string {
  return value.trim() === "owner_only" ? SHOP_WORDING["auth.needed"]!.options.owner_only! : value;
}

/** An answer that is an option's id counts by the option's label; an id no question has is nobody's words. */
function inOwnerWords(stateDb: ProjectStateDb, decisions: readonly ProductDecision[]): ProductDecision[] {
  const labels = new Map(buildCatalogPack([], readProjectLocalQuestions(stateDb)).questions.flatMap((question) => question.options.map((option) => [option.id, option.label] as const)));
  return decisions.flatMap((item) => {
    const value = item.value.trim();
    const label = value === "not_applicable" ? undefined : labels.get(value);
    if (label !== undefined) return [{ ...item, value: label }];
    return /^[a-z0-9]+(?:_[a-z0-9]+)+$/.test(value) ? [] : [item];
  });
}

/** The owner's sentences in the order written: the conversation, then answers and changes that are not in it. */
function ownerHistory(words: string, decisions: readonly ProductDecision[], changes: ProductPlanInput["changes"]): string[] {
  const said = sentencesOf(words.replaceAll(NEWEST_CHANGE, ""));
  const all = said.join(" ");
  const more = [...decisions.filter((item) => item.basis === "explicit" && !changes.some((change) => change.id === item.id)).map((item) => item.value), ...changes.map((item) => item.text)];
  return [...said, ...more.flatMap(sentencesOf).filter((part) => !all.includes(part))];
}

/** What follows the first place the quoted words stand, so that no later taking back is missed; everything when they stand only in a document. */
function writtenAfter(history: readonly string[], quote: string): string[] {
  const at = history.findIndex((sentence) => quotedSentence(quote, [sentence]) !== undefined);
  return history.slice(at + 1);
}

const digest = (lines: readonly string[]): string => createHash("sha256").update(JSON.stringify(lines)).digest("hex").slice(0, 16);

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
