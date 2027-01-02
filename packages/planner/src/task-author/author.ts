import { createHash } from "node:crypto";
import { JsonPatchError, applyJsonPatch, parsePatchResponse } from "@ef-harness/shared-contracts";
import { handlerMisfits, unnamedHandlers, withHandlerForm } from "../phase0/handlers.js";
import { checkMisfits } from "./check-fit.js";
import { sideMisfits, withoutPagesInIndex } from "./sides.js";
import { linkMisfits } from "../system-arch/nav.js";
import { moveLine, repeatedMoves, saysOtherwise } from "./repeated-moves.js";
import { buildTaskContextPacket, type AuthorWorld, type TaskContextPacket } from "./context-packet.js";
import { deterministicTaskDetail } from "./deterministic.js";
import { InternalIdError, assertNoInternalIds } from "./internal-ids.js";
import { TASK_AUTHOR_PROMPT_VERSION } from "./prompt.js";
import { TASK_DETAIL_SCHEMA, parseTaskDetail, type TaskDetail } from "./schema.js";
import { contractWords } from "./contract-words.js";
import { asksForTests, correctTestSteps, validateTaskDetail, validationContextFor } from "./validate.js";
import { testFileOf } from "../feature-plan/task-tests.js";

/** At most this many patch repairs per task before the deterministic author takes over. */
export const MAX_TASK_AUTHOR_REPAIRS = 2;

export interface TaskAuthorCallMeta {
  readonly taskId: string;
  readonly featureId: string;
}

/**
 * One conversation node. The daemon implements it on top of a persisted model session; tests use a
 * recorded fake. Forks share every message of their parent as a prefix.
 */
export interface TaskAuthorNode {
  fork(key: string): TaskAuthorNode;
  /** Appends context to this node's history without a model call; later forks share it. */
  prime(text: string): void;
  ask(instruction: string, meta: TaskAuthorCallMeta): Promise<Record<string, unknown> | null>;
  repair(violations: readonly string[], meta: TaskAuthorCallMeta): Promise<Record<string, unknown> | null>;
}

export interface TaskAuthorPort {
  /** Opens the parent node whose snapshot is the plan-wide part of the context. */
  open(shared: TaskContextPacket["shared"]): TaskAuthorNode;
}

/** What is already stored on a task node. */
export interface StoredTaskDetail {
  readonly detail: unknown;
  readonly hash: string | undefined;
  readonly basis: string | undefined;
}

export interface AuthoredTask {
  readonly taskId: string;
  readonly detail: TaskDetail;
  readonly basis: "model" | "derived";
  readonly hash: string;
  /** True when the stored detail was reused and nothing was called. */
  readonly cached: boolean;
  readonly modelCalls: number;
  readonly repairs: number;
  /** Why the deterministic author was used, when it was. */
  readonly fallbackReason?: string;
}

export interface AuthorTasksInput {
  readonly world: AuthorWorld;
  readonly port: TaskAuthorPort | null;
  readonly stored?: ReadonlyMap<string, StoredTaskDetail>;
  /** A text written for this hash before, when the task has since had another: going back to a plan costs nothing. */
  readonly earlier?: (hash: string) => StoredTaskDetail | undefined;
  readonly parallelism?: number;
  readonly onFallback?: (taskId: string, reason: string) => void;
  /**
   * Called as soon as one task has its detail, before the others finish. The caller stores it right away, so a run that
   * is cut short (a stall, a crash, a stop) loses no paid model work. An error thrown here never fails the run.
   */
  readonly onAuthored?: (task: AuthoredTask) => void;
  /** When aborted, authoring stops before the next model call. */
  readonly signal?: AbortSignal;
  /** True from the moment no further task may be started. The ones being written are finished and kept. */
  readonly stopped?: () => boolean;
}

/**
 * What of the final checks concerns a task: those of its own feature, and what another feature's check does on a page or
 * an address this task has. A task that joins the whole app uses them all.
 */
function finalChecksUsed(packet: TaskContextPacket): TaskContextPacket["shared"]["final_checks"] {
  const { task, contracts } = packet.task;
  const all = packet.shared.final_checks ?? [];
  if (task.type !== "leaf" && task.type !== "feature_integration") return all;
  const own = new Set(
    [...task.checks.map((check) => check.entryPoint.trim().split(/\s+/).find((word) => word.startsWith("/")) ?? ""), ...contracts.map((contract) => contract.route.split(/\s+/).at(-1) ?? "")].filter(Boolean),
  );
  return all.flatMap((check) => {
    if (check.feature === task.featureId) return [check];
    let here = false;
    const steps = check.steps.filter((step) => {
      if (step.do === "goto") here = own.has(step.path);
      return step.do === "request" ? own.has(step.path) : here;
    });
    return steps.length === 0 ? [] : [{ feature: check.feature, steps }];
  });
}

/**
 * `sha256(what the task uses + prompt_version)`: the cache key stored in `task.fields.detail_hash`. The model is shown
 * the whole packet; only what the task builds on decides whether its text is written again. Of the tasks before it that
 * is what they give and where, of the tasks after it only who they are.
 */
export function taskDetailHash(packet: TaskContextPacket, promptVersion: string = TASK_AUTHOR_PROMPT_VERSION): string {
  // `citable` is only the list of ids the text may name, and every new answer or change lengthens it. A stored text
  // that names an id no longer there fails its check and is written again.
  const { upstream, downstream, ...rest } = packet.task;
  const task = Object.fromEntries(Object.entries(rest).filter(([key]) => key !== "citable"));
  const used = {
    shared: { ...packet.shared, final_checks: finalChecksUsed(packet) },
    feature: packet.feature,
    task: {
      ...task,
      upstream: upstream.map((item) => ({ id: item.task.id, files: item.task.files, writeScope: item.task.writeScope, exports: item.exports })),
      downstream: downstream.map((item) => item.id),
    },
  };
  return createHash("sha256").update(JSON.stringify(used)).update("\n").update(promptVersion).digest("hex");
}

/**
 * The records every task of a feature may draw on, written once into the feature fork so the model
 * provider caches them for all of that feature's tasks.
 */
export interface FeatureRecords {
  readonly contracts: readonly TaskContextPacket["task"]["contracts"][number][];
  readonly entities: TaskContextPacket["task"]["entities"];
  readonly rules: TaskContextPacket["task"]["rules"];
  /** Ids any task of the feature may cite. */
  readonly citable: readonly string[];
}

export function featureRecordsOf(packets: readonly TaskContextPacket[]): FeatureRecords {
  const contracts = new Map<string, TaskContextPacket["task"]["contracts"][number]>();
  const entities = new Map<string, TaskContextPacket["task"]["entities"][number]>();
  const rules = new Map<string, TaskContextPacket["task"]["rules"][number]>();
  const citable = new Set<string>();
  for (const packet of packets) {
    for (const id of packet.task.citable) citable.add(id);
    for (const contract of packet.task.contracts) if (!contracts.has(contract.id)) contracts.set(contract.id, contract);
    for (const entity of packet.task.entities) if (!entities.has(entity.id)) entities.set(entity.id, entity);
    for (const rule of packet.task.rules) if (!rules.has(rule.id)) rules.set(rule.id, rule);
  }
  return { contracts: [...contracts.values()], entities: [...entities.values()], rules: [...rules.values()], citable: [...citable].sort() };
}

export function featurePart(packet: TaskContextPacket, records?: FeatureRecords): string {
  const body = records === undefined ? packet.feature : { ...packet.feature, ...records };
  const text = `Feature context (same for every task of this feature):\n${JSON.stringify(body)}`;
  assertNoInternalIds(text);
  return text;
}

/** With feature records, the task part names contracts, entities and rules by id; their text is in the feature part. */
export function taskPart(packet: TaskContextPacket, withRecords = false): string {
  const body = withRecords
    ? {
        ...packet.task,
        contracts: packet.task.contracts.map((contract) => ({ id: contract.id, role: contract.role })),
        entities: packet.task.entities.map((entity) => entity.id),
        rules: packet.task.rules.map((rule) => rule.id),
        citable: undefined,
      }
    : packet.task;
  const text = `Write task-detail@1 for this task.\n${JSON.stringify(body)}`;
  assertNoInternalIds(text);
  return text;
}

/**
 * Authors `task-detail@1` for every task of the world. With a port, tasks go to the model through a
 * session tree (parent: plan-wide part, fork per feature: feature part, fork per task: task part).
 * A task whose packet hash matches the stored one makes no call. A task the model cannot get right
 * within two patch repairs, or whose call fails, gets the deterministic author's detail.
 */
export async function authorTasks(input: AuthorTasksInput): Promise<Map<string, AuthoredTask>> {
  const { world, port } = input;
  const out = new Map<string, AuthoredTask>();
  const pending: { task: AuthorWorld["tasks"][number]; packet: TaskContextPacket; hash: string }[] = [];
  for (const task of world.tasks) {
    const packet = buildTaskContextPacket(world, task.id);
    const hash = taskDetailHash(packet);
    if (task.type === "phase0") {
      const authored = derived(task.id, packet, hash, 0, 0);
      out.set(task.id, authored);
      try {
        input.onAuthored?.(authored);
      } catch {
        // Storing is the caller's job; a storage error must not cost the other tasks.
      }
      continue;
    }
    const reused = reuse(input, task.id, hash, port !== null);
    if (reused !== null) {
      out.set(task.id, { taskId: task.id, detail: reused, basis: reused.basis, hash, cached: true, modelCalls: 0, repairs: 0 });
      continue;
    }
    pending.push({ task, packet, hash });
  }
  if (port === null || pending.length === 0) {
    for (const item of pending) {
      out.set(item.task.id, derived(item.task.id, item.packet, item.hash, 0, 0));
    }
    return out;
  }
  input.signal?.throwIfAborted();
  const first = pending[0];
  if (first === undefined) return out;
  const parent = port.open(first.packet.shared);
  const featureNodes = new Map<string, TaskAuthorNode>();
  for (const item of pending) {
    const featureId = item.packet.feature.featureId;
    if (featureNodes.has(featureId)) continue;
    const node = parent.fork(`feature:${featureId}`);
    node.prime(featurePart(item.packet, featureRecordsOf(pending.filter((other) => other.packet.feature.featureId === featureId).map((other) => other.packet))));
    featureNodes.set(featureId, node);
  }
  const limit = Math.max(1, Math.floor(input.parallelism ?? 4));
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      input.signal?.throwIfAborted();
      if (input.stopped?.() === true) return;
      const index = next;
      next += 1;
      const item = pending[index];
      if (item === undefined) return;
      const feature = featureNodes.get(item.packet.feature.featureId);
      if (feature === undefined) continue;
      const authored = await authorOne(world, item.packet, item.hash, feature.fork(`task:${item.task.id}`), input.onFallback, input.signal);
      out.set(item.task.id, authored);
      try {
        input.onAuthored?.(authored);
      } catch {
        // Storing is the caller's job; a storage error must not cost the other tasks.
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, pending.length) }, () => worker()));
  return new Map(world.tasks.flatMap((task) => (out.has(task.id) ? [[task.id, out.get(task.id) as AuthoredTask] as const] : [])));
}

function reuse(input: AuthorTasksInput, taskId: string, hash: string, modelRun: boolean): TaskDetail | null {
  const current = input.stored?.get(taskId);
  const stored = current?.hash === hash ? current : input.earlier?.(hash);
  if (stored === undefined || stored.hash !== hash) return null;
  // A derived detail does not stop a model run from trying; a model detail is always kept.
  if (modelRun && stored.basis !== "model") return null;
  const parsed = parseTaskDetail(stored.detail);
  if (parsed.detail === null) return null;
  if (validateTaskDetail(parsed.detail, validationContextFor(input.world, taskId)).length > 0) return null;
  return parsed.detail;
}

function derived(taskId: string, packet: TaskContextPacket, hash: string, modelCalls: number, repairs: number, reason?: string): AuthoredTask {
  return {
    taskId,
    detail: deterministicTaskDetail(packet),
    basis: "derived",
    hash,
    cached: false,
    modelCalls,
    repairs,
    ...(reason !== undefined ? { fallbackReason: reason } : {}),
  };
}

const isWhole = (raw: Record<string, unknown>): boolean =>
  !("patch" in raw) && Array.isArray(raw.scope_steps) && Array.isArray(raw.edge_cases) && Array.isArray(raw.invariants) && typeof raw.acceptance === "string";

async function authorOne(
  world: AuthorWorld,
  packet: TaskContextPacket,
  hash: string,
  node: TaskAuthorNode,
  onFallback: ((taskId: string, reason: string) => void) | undefined,
  signal?: AbortSignal,
): Promise<AuthoredTask> {
  const stop = (): void => {
    signal?.throwIfAborted();
  };
  stop();
  const taskId = packet.task.task.id;
  const meta: TaskAuthorCallMeta = { taskId, featureId: packet.feature.featureId };
  const context = validationContextFor(world, taskId);
  let calls = 0;
  let repairs = 0;
  const fail = (reason: string): AuthoredTask => {
    onFallback?.(taskId, reason);
    return derived(taskId, packet, hash, calls, repairs, reason);
  };
  const aborted = (error: unknown): boolean =>
    signal?.aborted === true || (error instanceof Error && error.name === "AbortError");
  // A cheaper model may call the list "steps": the same list under a shorter name, so it is read, not sent back.
  const canonical = (raw: Record<string, unknown>): Record<string, unknown> => {
    if (raw.scope_steps !== undefined || !Array.isArray(raw.steps)) return raw;
    const { steps, ...rest } = raw;
    return { ...rest, scope_steps: steps };
  };
  const own = world.tasks.find((task) => task.id === taskId);
  const checks = own?.checks ?? [];
  // What a move made twice answers, for the contracts this task is given.
  const cited = new Set(packet.task.contracts.map((contract) => contract.id));
  const moves = repeatedMoves(
    world.entities.flatMap((entity) => (entity.stateMachine ? [{ table: entity.table, states: entity.stateMachine.states }] : [])),
    world.contracts.filter((contract) => cited.has(contract.id)),
  );
  const otherwise = (detail: TaskDetail): string[] => {
    const texts = [...detail.scope_steps.map((step) => step.detail), ...detail.edge_cases.map((item) => `${item.case}: ${item.handling}`), ...detail.invariants.map((item) => item.rule)];
    return moves.flatMap((move) => texts.filter((text) => saysOtherwise(text, move)).map((text) => `"${text.slice(0, 120)}" contradicts the contract: ${moveLine(move)}`));
  };
  const cites = world.contracts.filter((contract) => cited.has(contract.id));
  const worded = (detail: TaskDetail) =>
    contractWords(
      [...detail.scope_steps.map((step) => step.detail), ...detail.edge_cases.map((item) => `${item.case}: ${item.handling}`), ...detail.invariants.map((item) => item.rule), ...detail.exports.map((item) => item.signature)],
      cites,
      world.contracts,
    );
  // A detail that is right but for a check that does not fit its signature: kept if no repair does better, and the
  // check is then changed by code.
  let usable: TaskDetail | undefined;
  const check = (raw: Record<string, unknown>): { detail: TaskDetail } | { problems: string[] } => {
    const parsed = parseTaskDetail({ ...raw, schema: TASK_DETAIL_SCHEMA, basis: "model" }, context.minSteps);
    if (parsed.detail === null) return { problems: [...parsed.errors] };
    const fixed = correctTestSteps(parsed.detail, context.writeScope, context.efRunner, context.minSteps);
    // A handoff to a task that does not exist or does not build on this one says nothing: dropped, not asked again.
    const detail = { ...fixed, handoff_to: fixed.handoff_to.filter((item) => context.downstreamTaskIds.has(item.task)) };
    const problems = validateTaskDetail(detail, context);
    if (context.efRunner !== false && testFileOf(context.writeScope) === null && detail.scope_steps.some(asksForTests)) {
      problems.push("a step asks for tests, and this task has no test file: ask for no tests");
    }
    const unfit = [...checkMisfits(checks, detail.exports), ...(world.handlers ? [...handlerMisfits(detail.exports, detail.scope_steps), ...(own ? unnamedHandlers(own, world.contracts, detail.exports) : [])] : []), ...(world.browser ? sideMisfits(world.tasks, taskId, detail) : []), ...linkMisfits(packet.task.task.goal, detail.scope_steps), ...otherwise(detail), ...worded(detail).map((misfit) => `the task's text "${misfit.said}" disagrees with the contract (${misfit.why}). The contract is the truth: ${misfit.truth}`)];
    if (problems.length === 0 && unfit.length > 0) usable = detail;
    return problems.length === 0 && unfit.length === 0 ? { detail } : { problems: [...problems, ...unfit] };
  };
  try {
    stop();
    calls += 1;
    const first = await node.ask(taskPart(packet, true), meta);
    if (first === null) return fail("the model returned no JSON object");
    let base = canonical(first);
    let verdict = check(base);
    while ("problems" in verdict && repairs < MAX_TASK_AUTHOR_REPAIRS) {
      stop();
      repairs += 1;
      calls += 1;
      const response = await node.repair(verdict.problems, meta);
      if (response === null) {
        verdict = { problems: ["the repair reply was not a JSON object"] };
        continue;
      }
      // A model may send the whole object again instead of a patch: a complete one is read, not refused.
      const whole = canonical(response);
      try {
        base = isWhole(whole) ? whole : (applyJsonPatch(base, parsePatchResponse(response)) as Record<string, unknown>);
      } catch (error) {
        verdict = { problems: [`the patch was rejected: ${error instanceof JsonPatchError ? error.message : String(error)}`] };
        continue;
      }
      verdict = check(base);
    }
    // Still unmended: the text stays, and the contract is said beside it.
    if ("problems" in verdict && usable !== undefined) {
      const said = worded(usable).map((misfit) => ({ name: "The contract is the truth", rule: `${misfit.truth}: where this task says otherwise, follow the contract.`, source_id: misfit.contractId }));
      verdict = { detail: { ...usable, invariants: [...usable.invariants, ...said] } };
    }
    if ("problems" in verdict) return fail(verdict.problems.join("; "));
    const formed = world.handlers ? { ...verdict.detail, exports: withHandlerForm(verdict.detail.exports) } : verdict.detail;
    const detail = world.browser ? withoutPagesInIndex(world.tasks, taskId, formed) : formed;
    return { taskId, detail, basis: "model", hash, cached: false, modelCalls: calls, repairs };
  } catch (error) {
    if (aborted(error) || error instanceof InternalIdError) throw error;
    return fail(error instanceof Error ? error.message : String(error));
  }
}
