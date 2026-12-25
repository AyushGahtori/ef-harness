import { callOf } from "./check-fit.js";
import { browserImports } from "./sides.js";
import type { JourneyStep } from "../feature-plan/journey-steps.js";
import {
  catalogFrom,
  focusRequirements,
  groupMapFrom,
  withoutGroupIds,
  type RequirementGroupMember,
} from "../feature-plan/requirement-groups.js";
import { RULE_CATALOG, matchingRules } from "../slicer/rules.js";

/** A check as the author sees it. */
export interface AuthorCheck {
  readonly id: string;
  readonly kind: string;
  readonly entryPoint: string;
  readonly input: string;
  readonly expected: string;
  readonly assertion: string;
  /** The export a unit check calls. */
  readonly exportName?: string;
  /** That call in one line, as the task author is shown it. */
  readonly call?: string;
}

export interface AuthorTask {
  /** Sentences the text must deal with beside the requirements (the walk-through's findings). */
  readonly alsoMust?: readonly string[];
  readonly id: string;
  readonly title: string;
  readonly featureId: string;
  readonly level: string;
  /** `leaf`, `wiring`, `feature_integration`, `phase0` or `completion`. */
  readonly type: string;
  readonly goal: string;
  readonly writeScope: readonly string[];
  readonly files: readonly string[];
  readonly dependsOn: readonly string[];
  readonly checks: readonly AuthorCheck[];
  readonly behaviors: readonly string[];
  readonly contractIds: readonly string[];
  readonly entityIds: readonly string[];
  /** What the task says it delivers. */
  readonly delivers?: readonly string[];
  readonly requirementIds: readonly string[];
  readonly touches: readonly string[];
  readonly exports: readonly string[];
  /** Phase 0 recipe steps (seed) and outputs. */
  readonly seedSteps: readonly string[];
  readonly expectedOutputs: readonly string[];
}

export interface AuthorContract {
  readonly id: string;
  readonly producer: string;
  readonly consumers: readonly string[];
  readonly schema: string;
  readonly route: string;
  readonly method?: string;
  readonly requestType?: string;
  readonly responseType?: string;
  readonly statuses?: readonly { readonly code: number; readonly errorCode?: string; readonly when: string }[];
}

export interface AuthorColumn {
  readonly name: string;
  readonly type: string;
  readonly nullable: boolean;
  readonly unique?: boolean;
  readonly enum?: readonly string[];
  readonly references?: { readonly table: string; readonly column: string };
}

export interface AuthorEntity {
  readonly id: string;
  readonly table: string;
  readonly owner: string;
  readonly columns: readonly AuthorColumn[];
  readonly appendOnly?: boolean;
  readonly uniqueTogether?: readonly (readonly string[])[];
  readonly stateMachine?: {
    readonly column: string;
    readonly states: readonly string[];
    readonly transitions: readonly { readonly from: string; readonly to: string; readonly trigger: string; readonly guard?: string }[];
  };
}

export interface AuthorRule {
  readonly id: string;
  readonly text: string;
  /** Touch tags that select this rule. Empty: the rule is matched only by an explicit citation. */
  readonly touches: readonly string[];
}

export interface AuthorFlow {
  readonly id: string;
  readonly title: string;
  readonly steps: readonly { readonly actor: string; readonly action: string; readonly contract?: string; readonly entity?: string }[];
  readonly failureModes?: readonly string[];
}

/** Everything the author may cite. Built by the caller from the stored plan. */
export interface AuthorWorld {
  readonly tasks: readonly AuthorTask[];
  readonly contracts: readonly AuthorContract[];
  readonly entities: readonly AuthorEntity[];
  /** System rules from the architecture (`rule:...`). The built-in catalog (X-01...) is always added. */
  readonly rules: readonly AuthorRule[];
  readonly adrs: readonly { readonly id: string; readonly title: string; readonly choice: string }[];
  readonly decisions: readonly { readonly id: string; readonly title: string; readonly text: string }[];
  readonly flows: readonly AuthorFlow[];
  readonly conventions: readonly string[];
  readonly errorEnvelope: string;
  /** Set when route handlers have the starter's one form (phase0/handlers.ts). */
  readonly handlers?: boolean;
  /** Set for a Vite app: pages run in the browser and must not reach server files (sides.ts). */
  readonly browser?: boolean;
  /** False for an existing repository, which has its own way of testing. */
  readonly efRunner?: boolean;
  /** What is done on the finished app to check it, for every feature: a message one shows may come from another. */
  readonly finalChecks?: readonly { readonly feature: string; readonly steps: readonly JourneyStep[] }[];
  readonly stack: readonly { readonly name: string; readonly version: string; readonly boundary: string }[];
  readonly featureRootOf: (featureId: string) => string;
  /**
   * Member sentences for leaf groups. The plan's requirement ids may stay as group ids;
   * the packet the model reads uses these members instead.
   */
  readonly requirementMembers?: readonly RequirementGroupMember[];
  readonly memberIdsByGroupId?: ReadonlyMap<string, readonly string[]>;
}

export interface TaskContextPacket {
  /** Same for every task of the plan: the first, most cacheable part. */
  readonly shared: {
    readonly stack: AuthorWorld["stack"];
    readonly conventions: readonly string[];
    readonly errorEnvelope: string;
    readonly final_checks?: NonNullable<AuthorWorld["finalChecks"]>;
  };
  /** Same for every task of one feature. */
  readonly feature: {
    readonly featureId: string;
    readonly featureRoot: string;
    readonly adrs: AuthorWorld["adrs"];
    readonly flows: readonly AuthorFlow[];
  };
  /** Different for every task. */
  readonly task: {
    readonly task: AuthorTask;
    readonly contracts: readonly (AuthorContract & { readonly role: "produces" | "consumes" | "calls" })[];
    readonly entities: readonly AuthorEntity[];
    readonly rules: readonly AuthorRule[];
    readonly decisions: AuthorWorld["decisions"];
    readonly upstream: readonly { readonly task: AuthorTask; readonly exports: readonly string[] }[];
    /** For a page: where to import each thing from, or that it must not. */
    readonly imports?: readonly string[];
    readonly downstream: readonly AuthorTask[];
    readonly featureRoot: string;
    /** Every id an invariant's `source_id` may cite for this task. */
    readonly citable: readonly string[];
    /** One to five member requirements. Absent when this task has no leaf group. */
    readonly must?: readonly { readonly id: string; readonly text: string }[];
    readonly other_requirements?: string;
  };
}

/** The plan-wide ids a citation may use, whatever the task. */
export const ALWAYS_CITABLE = ["arch:conventions", "arch:topology"] as const;

type FocusedMust = readonly { readonly id: string; readonly text: string }[];

/**
 * Prose as a model may read it. It never sees a planner group id or the spec's `not_applicable` token: it would
 * repeat either one, and the validator rejects an answer that does. Ids are not prose and are never passed here.
 */
function readable(text: string): string {
  return withoutGroupIds(text).replace(/\bnot_applicable\b/g, "does not apply");
}

function readableTask(task: AuthorTask): AuthorTask {
  return {
    ...task,
    title: readable(task.title),
    goal: readable(task.goal),
    behaviors: task.behaviors.map(readable),
    checks: task.checks.map((check) => ({
      ...check,
      ...(check.kind === "unit" && check.exportName && check.assertion !== "module_contract" ? { call: readable(callOf(check)) } : {}),
      input: readable(check.input),
      expected: readable(check.expected),
      assertion: readable(check.assertion),
    })),
  };
}

function shownTask(world: AuthorWorld, raw: AuthorTask): { task: AuthorTask; must: FocusedMust; other: string | null } {
  const task = readableTask(raw);
  const map = groupMapFrom(world.memberIdsByGroupId);
  const focused = focusRequirements(
    {
      featureId: task.featureId,
      requirementIds: task.requirementIds,
      ...(task.delivers ? { delivers: task.delivers } : {}),
      entityIds: task.entityIds,
      touches: task.touches,
      exports: task.exports,
      goal: task.goal,
      files: task.files,
    },
    map,
    catalogFrom(world.requirementMembers),
  );
  if (!focused.grouped) return { task, must: [], other: null };
  return {
    task: { ...task, requirementIds: focused.ids },
    must: focused.must.map((item) => ({ id: item.id, text: readable(item.text) })),
    other: focused.other,
  };
}

export function buildTaskContextPacket(world: AuthorWorld, taskId: string): TaskContextPacket {
  const stored = world.tasks.find((item) => item.id === taskId);
  if (stored === undefined) throw new Error(`Unknown task ${taskId}`);
  const view = shownTask(world, stored);
  const task = view.task;
  const featureRoot = world.featureRootOf(task.featureId);
  const contractById = new Map(world.contracts.map((contract) => [contract.id, contract]));
  const cited = new Map<string, AuthorContract & { role: "produces" | "consumes" | "calls" }>();
  for (const id of task.contractIds) {
    const contract = contractById.get(id);
    if (contract === undefined) continue;
    const produces = contract.producer === task.featureId && task.type !== "feature_integration";
    cited.set(id, { ...contract, role: produces ? "produces" : "consumes" });
  }
  // A check that calls a route names that contract even when the plan did not cite it.
  const checkText = task.checks.map((check) => `${check.entryPoint} ${check.input} ${check.assertion}`).join(" ");
  for (const contract of world.contracts) {
    if (cited.has(contract.id) || contract.route === "") continue;
    const route = contract.route.replace(/^(?:GET|POST|PUT|PATCH|DELETE)\s+/i, "");
    if (route !== "" && checkText.includes(route)) cited.set(contract.id, { ...contract, role: "calls" });
  }
  const entities = world.entities.filter((entity) => task.entityIds.includes(entity.id));
  const catalog = matchingRules(task.touches).map((rule) => ({ id: rule.id, text: rule.text, touches: task.touches }));
  const system = world.rules.filter((rule) => rule.touches.some((tag) => task.touches.includes(tag)));
  const rules = [...catalog.filter((rule) => RULE_CATALOG.some((entry) => entry.id === rule.id)), ...system];
  const downstream = world.tasks.filter((other) => other.dependsOn.includes(stored.id)).map((other) => shownTask(world, other).task);
  const upstream = stored.dependsOn.flatMap((id) => {
    const found = world.tasks.find((other) => other.id === id);
    return found === undefined ? [] : [{ task: shownTask(world, found).task, exports: found.exports }];
  });
  const imports = (world.browser ? browserImports(world.tasks, stored.id) : []).map((one) =>
    one.side === "server" ? `${one.name}: server code (${one.from}), a page must not import it; ask its /api route` : `${one.name}: import from ${one.from}`,
  );
  const also = (stored.alsoMust ?? []).map((text, index) => ({ id: `walk-${String(index + 1)}`, text }));
  const decisions = world.decisions.slice(0, 4);
  const citable = [
    ...ALWAYS_CITABLE,
    ...rules.map((rule) => rule.id),
    ...world.rules.map((rule) => rule.id),
    ...world.adrs.map((adr) => adr.id),
    ...world.decisions.map((decision) => decision.id),
    ...[...cited.keys()],
    ...entities.map((entity) => entity.id),
    ...task.requirementIds,
  ];
  return {
    shared: { stack: world.stack, conventions: world.conventions, errorEnvelope: world.errorEnvelope, ...(world.finalChecks === undefined || world.finalChecks.length === 0 ? {} : { final_checks: world.finalChecks }) },
    feature: {
      featureId: task.featureId,
      featureRoot,
      adrs: world.adrs,
      flows: world.flows,
    },
    task: {
      task,
      contracts: [...cited.values()],
      entities,
      rules,
      decisions,
      upstream,
      ...(imports.length > 0 ? { imports } : {}),
      downstream,
      featureRoot,
      citable: [...new Set(citable)],
      ...(view.must.length + also.length > 0 ? { must: [...view.must, ...also] } : {}),
      ...(view.other !== null ? { other_requirements: view.other } : {}),
    },
  };
}

/** Every id the plan knows, for the validator. */
export function knownSourceIds(world: AuthorWorld): Set<string> {
  return new Set([
    ...ALWAYS_CITABLE,
    ...RULE_CATALOG.map((rule) => rule.id),
    ...world.rules.map((rule) => rule.id),
    ...world.adrs.map((adr) => adr.id),
    ...world.decisions.map((decision) => decision.id),
    ...world.contracts.map((contract) => contract.id),
    ...world.entities.map((entity) => entity.id),
    ...world.tasks.flatMap((task) => task.requirementIds),
    ...(world.requirementMembers ?? []).map((member) => member.id),
    ...[...groupMapFrom(world.memberIdsByGroupId).values()].flat(),
  ]);
}
