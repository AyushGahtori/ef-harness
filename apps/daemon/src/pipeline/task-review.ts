/**
 * The walk through each feature's tasks (PRODUCT-PLAN-STAGE.md, section 5). What blocks a case is patched by the
 * existing task repair, the plan is checked and compiled again, and only those cases are walked again.
 * Each feature's repair stands or falls on its own, and one that is not used is said. It never stops planning.
 */
import { efFaults, openForOwner, type ConsistencyFinding, type FeaturePlanDocument, type PlannedTask } from "@ef-harness/planner";
import type { ProjectStateDb } from "@ef-harness/db";
import type { ModelGateway } from "../models/model-gateway.js";
import { serializeSharedFirst } from "../models/prompt-serialize.js";
import { TASK_WALK_PROMPT } from "../prompts/plan-review.js";
import type { DevCompletedFeature } from "../resume/checkpoint-store.js";
import { REPAIR_PATCH_GUIDE, applyValidatedPatch } from "./planning-repair-patch.js";
import type { PlanningContractSpec, PlanningRequirementSpec, PlanningStageResult, PlanningStageSuccess } from "./planning-stage.js";
import { readUnsettledMoves } from "./plan-moves.js";
import { saveConsistency, saveWalkFixes, putOff, savePlanReview, walkAsk, type WalkFinding } from "./plan-walk.js";

const AT_ONCE = 3;
const MAX_ROUNDS = 3;
const APP_TASK = "FI-APP";

/** A finding, the feature whose walk saw it and the feature that can change what it names. */
interface Found {
  readonly walked: string;
  readonly owner: string;
  readonly item: WalkFinding;
}

/** What only the app's own wiring can do: FI-APP is written by code from the plan, so no patch of a feature does it. */
const forTheApp = (item: WalkFinding): boolean =>
  item.section === APP_TASK || (item.severity === "blocks" && /FI-APP|src\/server\.ts|app entry|no (task|step) (calls|reads|passes|starts)/i.test(`${item.problem} ${item.change}`));

/** A weak finding that says two parts of the plan disagree: worth one patch even alone. */
const disagrees = (item: WalkFinding): boolean => /\b(but|whereas|while)\b|contract (names|says|asks)|does not match|disagree|differs?\b/i.test(item.problem);

const faultWords = (item: WalkFinding): Set<string> => new Set(`${item.problem} ${item.change}`.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 3));

/** The same fault, however each walk words it: the same section and mostly the same words. */
function sameFault(a: WalkFinding, b: WalkFinding): boolean {
  if (a.section !== b.section) return false;
  const [one, two] = [faultWords(a), faultWords(b)];
  const shared = [...one].filter((word) => two.has(word)).length;
  return shared >= 0.35 * (one.size + two.size - shared);
}

const once = (items: readonly WalkFinding[]): WalkFinding[] => items.filter((item, index) => !items.slice(0, index).some((earlier) => sameFault(earlier, item)));

const fixLine = (item: WalkFinding): string => `${item.problem} ${item.change}`;

export interface TaskReviewInput {
  readonly gateway: ModelGateway | undefined;
  readonly stateDb: ProjectStateDb;
  readonly result: PlanningStageSuccess;
  /** The saved plans the next planning run reuses; a repair is written here. */
  readonly completedFeatures: Record<string, DevCompletedFeature>;
  readonly requirements: readonly PlanningRequirementSpec[];
  readonly contracts: readonly PlanningContractSpec[];
  /** Saves a feature's plan where a later run reads it: the checkpoint and the plan file. */
  readonly keep: (featureId: string, feature: DevCompletedFeature) => void;
  /** Runs planning again from the saved plans: gates, records, task details and briefs. */
  readonly rerun: () => Promise<PlanningStageResult>;
  /** Every check of the saved plans that needs no task text, at no model call: why they are refused, or null. */
  readonly check: () => Promise<string | null>;
  readonly log?: (event: string, data: Record<string, unknown>) => void;
  readonly signal?: AbortSignal;
  readonly say?: (text: string) => void;
  /** The contradictions code finds in the plan as last written; null when there is no written plan to read. */
  readonly findings?: () => readonly ConsistencyFinding[] | null;
}

const tasksOf = (plan: FeaturePlanDocument): readonly PlannedTask[] => [...plan.tasks, plan.integration];

function detailsOf(stateDb: ProjectStateDb): ReadonlyMap<string, string[]> {
  const rows = stateDb.writer.all("SELECT id, json_extract(fields, '$.detail') AS detail FROM nodes WHERE json_extract(fields, '$.detail') IS NOT NULL") as readonly Record<string, unknown>[];
  return new Map(
    rows.map((row) => {
      const detail = JSON.parse(String(row.detail)) as { scope_steps?: readonly { file: string; detail: string }[] };
      return [String(row.id), (detail.scope_steps ?? []).map((step) => `${step.file}: ${step.detail}`)] as const;
    }),
  );
}

/**
 * What every feature builds: what is there already is no hole, and must not be built twice. The list is the same for
 * every feature, its own tasks included, so the calls about one plan share it from the provider's cache.
 */
function builtInApp(features: TaskReviewInput["completedFeatures"]): { task: string; feature: string; builds: string; files: readonly string[]; exports: readonly string[] }[] {
  return Object.entries(features).flatMap(([id, feature]) =>
    tasksOf(feature.featurePlan).map((task) => ({
      task: task.id,
      feature: id,
      builds: task.goal.length > 200 ? `${task.goal.slice(0, 199)}…` : task.goal,
      files: task.files.filter((file) => !file.startsWith("tests/")),
      exports: task.exports ?? [],
    })),
  );
}

/** What one feature's walk needs: its cases, its contracts, its task texts and its journey. */
export function featureForWalk(
  plan: FeaturePlanDocument,
  input: Pick<TaskReviewInput, "requirements" | "contracts" | "completedFeatures"> & { readonly stateDb?: Pick<TaskReviewInput["stateDb"], "getMeta"> },
  details: ReadonlyMap<string, string[]>,
): Record<string, unknown> {
  const used = new Set(tasksOf(plan).flatMap((task) => task.contractIds));
  const ids = new Set(tasksOf(plan).map((task) => task.id));
  const unsettled = input.stateDb ? readUnsettledMoves(input.stateDb).filter((item) => ids.has(item.task)) : [];
  const app = builtInApp(input.completedFeatures);
  return {
    ...(app.some((item) => item.feature !== plan.featureId) ? { all_tasks: app } : {}),
    ...(unsettled.length > 0 ? { contradicts_contract: unsettled } : {}),
    feature: plan.featureId,
    cases: input.requirements.filter((item) => item.featureId === plan.featureId).map((item) => ({ case: item.id, text: item.ears })),
    contracts: input.contracts
      .filter((item) => item.featureId === plan.featureId || used.has(item.id))
      .map((item) => ({
        id: item.id,
        method: item.method,
        route: item.route,
        request: item.requestType,
        response: item.responseType,
        statuses: item.statuses?.map((status) => `${String(status.code)} ${status.when}`),
      })),
    tasks: tasksOf(plan).map((task) => ({
      id: task.id,
      goal: task.goal,
      files: task.files,
      depends_on: task.dependsOn,
      behaviors: task.behaviors,
      exports: task.exports,
      checks: task.checks.map((check) => `${check.entryPoint} ${check.example.input} => ${check.example.expected}`),
      steps: details.get(task.id),
    })),
    journey: plan.journey,
  };
}

async function inBatches<T, R>(items: readonly T[], run: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let start = 0; start < items.length; start += AT_ONCE) out.push(...(await Promise.all(items.slice(start, start + AT_ONCE).map(run))));
  return out;
}

const PAGE_NAME = /^[A-Z]\w*(?:Page|Screen|View)$/;

/** An empty patch is an answer: asking the same again only costs money. */
function changesNothing(patch: unknown): boolean {
  if (typeof patch !== "object" || patch === null || !Array.isArray((patch as { changeTasks?: unknown }).changeTasks)) return false;
  const rest: Record<string, unknown> = { ...(patch as Record<string, unknown>) };
  delete rest.reasons;
  delete rest.schema;
  return Object.values(rest).every((value) => value === null || value === undefined || (Array.isArray(value) && value.length === 0));
}

/** Why a repair is refused that adds a page another feature builds, or null. */
function builtTwice(before: FeaturePlanDocument, after: FeaturePlanDocument, others: ReturnType<typeof builtInApp>): string | null {
  const had = new Set(before.tasks.map((task) => task.id));
  for (const task of after.tasks.filter((item) => !had.has(item.id))) {
    const page = (task.exports ?? []).find((name) => PAGE_NAME.test(name));
    const owner = page === undefined ? undefined : others.find((item) => item.exports.includes(page));
    if (owner !== undefined) return `${page!} is already built by the task ${owner.task} of ${owner.feature}: link to that page, and let the task that needs it depend on ${owner.task}`;
  }
  return null;
}

/** The list of the whole app first, then this feature's plan, and last what this one repair is about. */
const PATCH_ORDER = ["all_tasks", "feature", "tasks", "feature_integration", "journey", "gaps"];

/** The existing task repair for one feature: one patch call, told why its last one was refused. */
async function patchFeature(
  input: Pick<TaskReviewInput, "gateway" | "signal" | "requirements" | "contracts" | "completedFeatures">,
  current: DevCompletedFeature,
  blocks: readonly WalkFinding[],
  knownTaskIds: ReadonlySet<string>,
  refused?: string,
): Promise<{ readonly next: DevCompletedFeature } | { readonly why: string; readonly nothing?: true }> {
  const plan = current.featurePlan;
  const app = builtInApp(input.completedFeatures);
  const others = app.filter((item) => item.feature !== plan.featureId);
  try {
    const reply = await input.gateway!.adapterForRole("featurePlanner").completeJson({
      systemPrompt: REPAIR_PATCH_GUIDE,
      messages: [{ role: "user", text: serializeSharedFirst({ gaps: blocks.map((item) => ({ task: item.section, problem: item.problem, change: item.change })), tasks: plan.tasks, feature_integration: plan.integration, journey: plan.journey, ...(others.length > 0 ? { all_tasks: app, feature: plan.featureId } : {}), ...(refused === undefined ? {} : { your_last_patch_was_refused: refused }) }, PATCH_ORDER) }],
      stage: "planning",
      feature: plan.featureId,
      activityLabel: `${plan.featureId} · walk repair`,
      taskProfile: { kind: "patch_repair" },
      ...(input.signal ? { signal: input.signal } : {}),
    });
    if (changesNothing(reply.parsed)) return { why: "the planner sees nothing the tasks can change here", nothing: true };
    const patched = applyValidatedPatch(plan, reply.parsed, [], knownTaskIds, {
      requirements: input.requirements.filter((item) => item.featureId === plan.featureId).map((item) => ({ id: item.id, title: item.title, text: item.ears })),
      contracts: input.contracts,
    });
    if (typeof patched === "string") return { why: patched };
    const twice = builtTwice(plan, patched.plan, others);
    if (twice !== null) return { why: twice };
    // A patch rewrites what a task does, not where the app reaches it.
    const before = new Map(tasksOf(plan).map((task) => [task.id, task] as const));
    const keep = (task: PlannedTask): PlannedTask => {
      const wiring = before.get(task.id)?.wiringNeeds;
      return wiring === undefined || task.wiringNeeds !== undefined ? task : { ...task, wiringNeeds: wiring };
    };
    const stale = new Set(patched.changedIds);
    return {
      next: {
        ...current,
        featurePlan: { ...patched.plan, tasks: patched.plan.tasks.map(keep), integration: keep(patched.plan.integration) },
        workerBriefs: current.workerBriefs.filter(([taskId]) => !stale.has(taskId)),
      },
    };
  } catch (error) {
    if (input.signal?.aborted) throw error;
    return { why: error instanceof Error ? error.message : String(error) };
  }
}

/** Whether the project's spending cap is used up, so that no further round is started. */
function spent(gateway: ModelGateway | undefined): boolean {
  const summary = gateway?.routingSummary?.() as { capMicroUsd?: number; spentMicroUsd?: number; reservedMicroUsd?: number } | undefined;
  return (summary?.capMicroUsd ?? 0) > 0 && (summary?.spentMicroUsd ?? 0) + (summary?.reservedMicroUsd ?? 0) >= summary!.capMicroUsd!;
}

/** The trusted contradictions, or null when the plan could not be checked. It never stops planning. */
function contradictions(input: TaskReviewInput): readonly ConsistencyFinding[] | null {
  try {
    return input.findings?.()?.filter((item) => item.trust === "block") ?? null;
  } catch (error) {
    input.log?.("planning.consistency.failed", { why: error instanceof Error ? error.message : String(error) });
    return null;
  }
}

/** At most this many doubts per feature: more would drown the cases the walk is there for. */
const MAX_DOUBTS = 12;

/** What code is unsure about: it rests on words, so it starts nothing itself. The walk reads both places and judges. */
function doubtsByFeature(input: TaskReviewInput): ReadonlyMap<string, string[]> {
  const doubts = new Map<string, string[]>();
  let found: readonly ConsistencyFinding[] | null = null;
  try {
    found = input.findings?.() ?? null;
  } catch {
    return doubts; // said where the trusted findings are read
  }
  for (const finding of found ?? []) {
    if (finding.trust !== "warn" || finding.part.kind !== "feature") continue;
    const lines = doubts.get(finding.part.featureId) ?? [];
    const line = `${finding.part.taskId === "" ? "" : `task ${finding.part.taskId}: `}${finding.place}: ${finding.sides[0]}, but ${finding.sides[1]}?`;
    if (lines.length < MAX_DOUBTS && !lines.includes(line)) doubts.set(finding.part.featureId, [...lines, line]);
  }
  return doubts;
}

/** What a feature's repair can set right, said the way a walk says it. */
function fromCheck(input: TaskReviewInput, found: readonly ConsistencyFinding[]): Found[] {
  // No model, or no money: nothing is repaired, and what is open is still said.
  if (input.gateway?.routingSummary?.().configured !== true || spent(input.gateway)) return [];
  return found.flatMap((finding): Found[] => {
    if (finding.part.kind !== "feature") return [];
    const { featureId, taskId } = finding.part;
    const plan = input.completedFeatures[featureId]?.featurePlan;
    if (plan === undefined) return [];
    const item: WalkFinding = {
      case: `plan check ${finding.check}`,
      step: finding.place,
      section: taskId === "" ? plan.integration.id : taskId,
      problem: `${finding.place}: ${finding.sides[0]}, but ${finding.sides[1]}.`,
      change: finding.change,
      severity: "blocks",
      needsNewFeature: false,
    };
    return [{ walked: featureId, owner: featureId, item }];
  });
}

type Change = (featureId: string, feature: DevCompletedFeature) => void;

/** Patches each feature once and keeps what the checks accept. Returns the plans as they were, of the features changed. */
async function patchFeatures(
  input: Pick<TaskReviewInput, "gateway" | "signal" | "requirements" | "contracts" | "completedFeatures" | "check">,
  owners: readonly string[],
  faults: (featureId: string) => WalkFinding[],
  known: ReadonlySet<string>,
  use: Change,
  notUsed: (featureId: string, why: string) => void,
): Promise<Map<string, DevCompletedFeature>> {
  const originals = new Map<string, DevCompletedFeature>();
  const patches = new Map<string, DevCompletedFeature>();
  // Each reads the plan as it is now, so they are asked for side by side, and taken over one after the other.
  const made = await inBatches(owners, async (featureId) => {
    const current = input.completedFeatures[featureId]!;
    const patch = await patchFeature(input, current, faults(featureId), known);
    return { featureId, current, patch: "why" in patch && patch.nothing !== true ? await patchFeature(input, current, faults(featureId), known, patch.why) : patch };
  });
  for (const { featureId, current, patch: first } of made) {
    // Two repairs made side by side may both have added the same page: the later one is made again, now knowing the other.
    const twice = "why" in first ? null : builtTwice(current.featurePlan, first.next.featurePlan, builtInApp(input.completedFeatures).filter((item) => item.feature !== featureId));
    const patch = twice === null ? first : await patchFeature(input, current, faults(featureId), known, twice);
    if ("why" in patch) {
      notUsed(featureId, patch.why);
      continue;
    }
    originals.set(featureId, current);
    patches.set(featureId, patch.next);
    use(featureId, patch.next);
  }
  if (patches.size > 0 && (await input.check()) !== null) {
    // One of them is wrong: each is tried on its own beside those already accepted. Checking costs no model call.
    for (const [featureId, original] of originals) use(featureId, original);
    for (const [featureId, next] of patches) {
      const original = originals.get(featureId)!;
      use(featureId, next);
      let why = await input.check();
      if (why !== null) {
        use(featureId, original);
        const second = await patchFeature(input, original, faults(featureId), known, why);
        if ("why" in second) why = second.why;
        else {
          use(featureId, second.next);
          why = await input.check();
          if (why !== null) use(featureId, original);
        }
      }
      if (why !== null) {
        originals.delete(featureId);
        notUsed(featureId, why);
      }
    }
    // What the checks recorded matches the plans that are kept again.
    if (originals.size === 0) await input.check();
  }
  return originals;
}

/**
 * The same walk before any task text is written. A hole found here costs one patch; found later, it costs the text of
 * every task the patch touches a second time. It records nothing: the walk through the written tasks has the last word.
 */
export async function reviewBeforeTexts(input: Omit<TaskReviewInput, "result" | "rerun" | "findings">): Promise<number> {
  const features = Object.entries(input.completedFeatures);
  if (features.length === 0 || input.gateway?.routingSummary?.().configured !== true || spent(input.gateway)) return 0;
  input.say?.("Walking through the plan before the task texts are written");
  const ask = walkAsk(input.gateway, TASK_WALK_PROMPT, "planning", input.signal);
  const none = new Map<string, string[]>();
  const walks = await inBatches(features, async ([featureId, feature]) => ({
    featureId,
    found: await ask({ texts_written: false, ...featureForWalk(feature.featurePlan, input, none) }, `${featureId} · first walk-through`),
  }));
  const versionOne = new Set(["journey", ...input.requirements.map((item) => item.id)]);
  const ownerOf = new Map(features.flatMap(([id, feature]) => tasksOf(feature.featurePlan).map((task) => [task.id, id] as const)));
  const groups = new Map<string, WalkFinding[]>();
  for (const { featureId, found } of walks) {
    for (const item of Array.isArray(found) ? found : []) {
      if (item.section === APP_TASK || putOff(item, versionOne)) continue;
      const owner = ownerOf.get(item.section) ?? featureId;
      groups.set(owner, [...(groups.get(owner) ?? []), item]);
    }
  }
  const owners = [...groups.keys()].filter((owner) => groups.get(owner)!.some((item) => item.severity === "blocks" || disagrees(item)));
  if (owners.length === 0 || input.signal?.aborted) return 0;
  input.say?.("Repairing the tasks that stop a case");
  const changed = await patchFeatures(
    input,
    owners,
    (owner) => once(groups.get(owner)!),
    new Set(ownerOf.keys()),
    (featureId, feature) => {
      input.completedFeatures[featureId] = feature;
      input.keep(featureId, feature);
    },
    (featureId, why) => input.log?.("planning.first_walk_repair.refused", { featureId, why }),
  );
  return changed.size;
}

/** Walks every feature's tasks and returns the plan to show: the repaired one, or the one given. */
export async function reviewTasks(input: TaskReviewInput): Promise<PlanningStageSuccess> {
  const ask = walkAsk(input.gateway, TASK_WALK_PROMPT, "planning", input.signal);
  const features = Object.entries(input.completedFeatures);
  if (features.length === 0) {
    // Said, so that the notes of an earlier plan do not stand for this one.
    savePlanReview(input.stateDb, "tasks", { ran: false, reason: "no feature has a saved plan", repaired: 0, open: [], later: [] });
    return input.result;
  }
  input.say?.("Walking through each feature's tasks");
  const details = detailsOf(input.stateDb);
  const doubts = doubtsByFeature(input);
  const walks = await inBatches(features, async ([featureId, feature]) => ({
    featureId,
    found: await ask({ ...featureForWalk(feature.featurePlan, input, details), ...(doubts.has(featureId) ? { maybe_wrong: doubts.get(featureId) } : {}) }, `${featureId} · walk-through`),
  }));

  const failed = walks.flatMap((walk) => (Array.isArray(walk.found) ? [] : [{ featureId: walk.featureId, why: walk.found.failed }]));
  const found = walks.flatMap((walk) => (Array.isArray(walk.found) ? walk.found.map((item) => ({ featureId: walk.featureId, item })) : []));
  const versionOne = new Set(["journey", ...input.requirements.map((item) => item.id)]);
  const later = found.filter(({ item }) => putOff(item, versionOne)).map(({ item }) => item);
  const ownerOf = new Map(features.flatMap(([id, feature]) => tasksOf(feature.featurePlan).map((task) => [task.id, id] as const)));
  const place = (walked: string, item: WalkFinding): Found => ({ walked, owner: ownerOf.get(item.section) ?? walked, item });
  const now = found.filter(({ item }) => !putOff(item, versionOne)).map(({ featureId, item }) => place(featureId, item));
  let open = now.map(({ item }) => item);
  let repaired = 0;
  let handed = 0;
  let result = input.result;
  const refused: string[] = [];
  const save = (): void =>
    savePlanReview(input.stateDb, "tasks", {
      ran: failed.length === 0,
      ...(failed.length > 0 ? { reason: `${failed[0]!.why} (${String(failed.length)} of ${String(walks.length)} features)` } : {}),
      repaired,
      open,
      later,
      ...(refused.length > 0 ? { refused } : {}),
      ...(handed > 0 ? { handed: `${String(handed)} ${handed === 1 ? "problem" : "problems"} the walk-through could not settle in the plan ${handed === 1 ? "is" : "are"} written into the task that has to solve it while it is built.` } : {}),
    });
  const notUsed = (featureId: string, why: string): void => {
    const line = `The repair of the ${featureId} tasks was not used: ${why.slice(0, 300)}`;
    refused.push(line);
    input.log?.("planning.walk_repair.refused", { featureId, why });
    input.say?.(line);
  };
  /** Saved at once: planning writes a reused plan nowhere, and a stop now must not lose it. */
  const use = (featureId: string, feature: DevCompletedFeature): void => {
    input.completedFeatures[featureId] = feature;
    input.keep(featureId, feature);
  };

  const fixes = new Map<string, string[]>();
  const hand = (taskId: string, item: WalkFinding): void => {
    const lines = fixes.get(taskId) ?? [];
    if (!lines.includes(fixLine(item))) fixes.set(taskId, [...lines, fixLine(item)]);
  };
  for (const { item } of now) if (item.severity === "blocks" && forTheApp(item)) hand(APP_TASK, item);
  saveWalkFixes(input.stateDb, fixes);

  // What code found contradicting itself is repaired with the walk's findings, once: no second walk judges it.
  const checked = contradictions(input);
  const coded = fromCheck(input, checked ?? []);
  const byCheck = new Set(coded.map(({ item }) => item));
  const walkedOnly = <T extends Found>(items: readonly T[]): T[] => items.filter((one) => !byCheck.has(one.item));
  // By the feature that owns the named task, over all walks, each fault once. FI-APP itself has no patch.
  const patchable = [...coded, ...now.filter(({ item }) => item.section !== APP_TASK)];
  const wanted = new Set(patchable.filter(({ item }) => item.severity === "blocks" || disagrees(item)).map(({ owner }) => owner));
  let remaining = patchable.filter(({ owner }) => wanted.has(owner));
  const stuck: Found[] = [];
  const known = new Set(Object.values(input.completedFeatures).flatMap((feature) => tasksOf(feature.featurePlan).map((task) => task.id)));
  // What stopped a case in any round, what the last round set out to solve, and what was solved on the way.
  const everBlocking = now.map(({ item }) => item).filter((item) => item.severity === "blocks");
  const solved: WalkFinding[] = [];
  let previous: WalkFinding[] = [];
  let planned = false;

  for (let round = 1; round <= MAX_ROUNDS && remaining.length > 0 && !input.signal?.aborted; round += 1) {
    const blocking = remaining.filter(({ item }) => item.severity === "blocks").map(({ item }) => item);
    // Another round only for what stops a case, and while the last one solved something and undid nothing.
    if (round > 1) {
      const gone = previous.filter((item) => !blocking.some((one) => sameFault(one, item)));
      const back = blocking.some((item) => solved.some((one) => sameFault(one, item)));
      solved.push(...gone);
      if (blocking.length === 0 || gone.length === 0 || back || spent(input.gateway)) break;
    }
    // A later round is for features where a case still stops. A mere blemish had its repair: it is said, not paid for again.
    if (round > 1) {
      const stops = new Set(remaining.filter(({ item }) => item.severity === "blocks").map(({ owner }) => owner));
      stuck.push(...remaining.filter(({ owner }) => !stops.has(owner)));
      remaining = remaining.filter(({ owner }) => stops.has(owner));
    }
    previous = blocking.filter((item) => !byCheck.has(item));
    const groups = new Map<string, Found[]>();
    for (const one of remaining) groups.set(one.owner, [...(groups.get(one.owner) ?? []), one]);
    const faults = (owner: string): WalkFinding[] => once(groups.get(owner)!.map((one) => one.item));

    input.say?.("Repairing the tasks that stop a case");
    const originals = await patchFeatures(input, [...groups.keys()], faults, known, use, notUsed);
    stuck.push(...remaining.filter(({ owner }) => !originals.has(owner)));
    remaining = remaining.filter(({ owner }) => originals.has(owner));
    if (originals.size === 0) break;
    const again = await input.rerun();
    if (!again.ok) {
      for (const [featureId, feature] of originals) {
        use(featureId, feature);
        notUsed(featureId, `${again.reason}: ${again.message}`);
      }
      const back = await input.rerun();
      if (back.ok) result = back;
      else input.log?.("planning.walk_repair.went_back_failed", { why: `${back.reason}: ${back.message}` });
      stuck.push(...remaining);
      remaining = [];
      break;
    }
    result = again;
    planned = true;
    remaining = walkedOnly(remaining);
    const after = detailsOf(input.stateDb);
    const tasks = new Map(Object.values(input.completedFeatures).flatMap((feature) => tasksOf(feature.featurePlan).map((task) => [task.id, task] as const)));
    const rechecked = await inBatches([...new Set(remaining.map(({ walked }) => walked))], async (walked) => {
      const mine = remaining.filter((one) => one.walked === walked);
      const named = new Set(mine.map(({ item }) => item.case));
      const feature = featureForWalk(input.completedFeatures[walked]!.featurePlan, input, after);
      // A repair made in another feature is shown to the walk that found the fault.
      const elsewhere = [...new Set(mine.filter((one) => one.owner !== walked).map(({ item }) => item.section))].flatMap((id) => {
        const task = tasks.get(id);
        return task === undefined ? [] : [{ id, goal: task.goal, files: task.files, behaviors: task.behaviors, steps: after.get(id) }];
      });
      const found2 = await ask(
        {
          ...feature,
          ...(elsewhere.length > 0 ? { tasks: [...(feature.tasks as unknown[]), ...elsewhere] } : {}),
          cases: (feature.cases as { case: string }[]).filter((item) => named.has(item.case)),
          check_again: mine.map(({ item }) => ({ case: item.case, step: item.step, problem: item.problem })),
        },
        `${walked} · walk-through again`,
      );
      // Without a second walk the repair is not proven: the findings stay.
      if (!Array.isArray(found2)) return mine;
      const weakCases = new Set(mine.filter(({ item }) => item.severity === "weak").map(({ item }) => item.case));
      return found2
        .filter((item) => !putOff(item, versionOne) && named.has(item.case) && (item.severity === "blocks" || weakCases.has(item.case)))
        .map((item) => place(walked, item));
    });
    remaining = rechecked.flat();
    everBlocking.push(...remaining.map(({ item }) => item).filter((item) => item.severity === "blocks"));
  }

  const left = walkedOnly([...stuck, ...remaining]);
  const untouched = now.filter((one) => one.item.section === APP_TASK || !wanted.has(one.owner));
  open = once([...left, ...untouched].map((one) => one.item));
  // Every blocker that was ever found and is not there any more.
  repaired = once(everBlocking).filter((item) => !open.some((one) => sameFault(one, item))).length;
  const still = checked === null ? null : contradictions(input);
  // What the plan could not settle is said in the task that has to solve it.
  for (const one of fromCheck(input, still ?? [])) hand(one.item.section, one.item);
  if (input.findings !== undefined) {
    saveConsistency(input.stateDb, still === null ? ["The plan was not checked for contradictions."] : openForOwner(still));
    input.log?.("planning.consistency.done", { found: checked?.length ?? null, open: still?.length ?? null });
    const own = efFaults(still ?? []);
    if (own.length > 0) input.log?.("planning.consistency.ef_fault", { faults: own.slice(0, 20) });
  }
  // What still stops a case is put into the brief of the task it names, or of the walked feature's last task.
  for (const one of [...left, ...untouched]) {
    if (one.item.severity !== "blocks" || forTheApp(one.item)) continue;
    const plan = input.completedFeatures[one.owner]!.featurePlan;
    hand(ownerOf.has(one.item.section) ? one.item.section : plan.integration.id, one.item);
  }
  saveWalkFixes(input.stateDb, fixes);
  handed = [...fixes.values()].reduce((sum, lines) => sum + lines.length, 0);
  // Nothing was planned again, yet FI-APP's text has something new to do.
  if (!planned && fixes.has(APP_TASK) && !input.signal?.aborted) {
    const again = await input.rerun();
    if (again.ok) result = again;
  }
  save();
  return result;
}
