/**
 * The walk through the accepted design (PRODUCT-PLAN-STAGE.md, section 5): a reviewer walks every case, what it
 * finds is patched by section once, and only those cases are walked again. It never stops planning.
 */
import { applyRepairResponse, buildRepairInstruction, consistencyPlanOfDesign, findInconsistencies, fitOwnerWords, inVersionOne, violation, type ProductPlan } from "@ef-harness/planner";
import type { ProjectStateDb } from "@ef-harness/db";
import type { ModelGateway } from "../models/model-gateway.js";
import { ARCHITECTURE_WALK_PROMPT } from "../prompts/plan-review.js";
import { SYSTEM_ARCHITECT_PROMPT_ENTRY } from "../prompts/system-architect.js";
import type { ArchitectureStage, ArchitectureStageInput, ArchitectureStageResult } from "./architecture-stage.js";
import { putOff, savePlanReview, walkAsk, type WalkFinding } from "./plan-walk.js";

export interface ArchitectureReviewDeps {
  readonly gateway: ModelGateway | undefined;
  readonly stateDb: ProjectStateDb;
  readonly plan?: ProductPlan;
  /** Stand in for the product plan when there is none. */
  readonly brief: string;
  readonly decisions: readonly { readonly title: string; readonly value: string }[];
  readonly signal?: AbortSignal;
  readonly say?: (text: string) => void;
}

type Json = Record<string, unknown>;
const list = (value: unknown): Json[] => (Array.isArray(value) ? value.filter((item): item is Json => item !== null && typeof item === "object") : []);
const pick = (item: Json, ...keys: string[]): Json => Object.fromEntries(keys.flatMap((key) => (item[key] === undefined ? [] : [[key, item[key]]])));

/** A column in one line, such as `tool_id uuid -> tools.id unique`. */
function column(field: Json): string {
  const to = field.references as Json | undefined;
  return [
    field.name,
    field.type,
    field.nullable === true ? "nullable" : "",
    field.unique === true ? "unique" : "",
    to === undefined ? "" : `-> ${String(to.table)}.${String(to.column)}`,
    Array.isArray(field.enum) ? `[${field.enum.join("|")}]` : "",
  ].filter(Boolean).join(" ");
}

/** Only what a walk needs: screens, contracts, tables, sign-in and rules. Null when the draft cannot be read. */
export function designForWalk(draftRaw: string): Json | null {
  let draft: Json;
  try {
    draft = JSON.parse(draftRaw) as Json;
  } catch {
    return null;
  }
  return {
    auth: draft.auth,
    screens: list(draft.screens).map((screen) => pick(screen, "route", "purpose", "states", "calls")),
    contracts: list(draft.contracts).map((contract) => ({
      ...pick(contract, "id", "method", "route", "request_type", "response_type"),
      // What the address does, in words. The walk's own repairs are written here: unseen, they stayed "open".
      ...(typeof contract.schema === "string" ? { does: contract.schema.slice(0, 500) } : {}),
      statuses: list(contract.statuses).map((status) => `${String(status.code)} ${String(status.when ?? "")}`),
    })),
    entities: list(draft.entities).map((entity) => ({ ...pick(entity, "table", "unique_together", "state_machine", "append_only", "first_row"), columns: list(entity.fields).map(column) })),
    rules: list(draft.rules).map((rule) => rule.text),
    conventions: draft.conventions,
  };
}

export function casesForWalk(deps: Pick<ArchitectureReviewDeps, "plan" | "brief" | "decisions">): Json {
  const plan = deps.plan;
  if (plan === undefined) {
    return { owner_brief: fitOwnerWords(deps.brief).text, settled_answers: deps.decisions.slice(0, 40).map((item) => `${item.title}: ${item.value}`.slice(0, 300)) };
  }
  return {
    cases: plan.capabilities
      .filter((item) => inVersionOne(item.priority))
      .map((item) => ({ case: item.id, title: item.title, actor: item.actor, acceptance: item.acceptance, failure_cases: item.failure_cases })),
    actors: plan.actors.map((actor) => ({ name: actor.name, signs_in: actor.signs_in })),
    things: plan.lifecycles.map((item) => ({ thing: item.thing, states: item.states })),
    not_in_version_1: plan.capabilities.filter((item) => !inVersionOne(item.priority)).map((item) => item.title),
  };
}

/** A finding about something the product plan left out is not repaired, whatever the reviewer says. */
function split(findings: readonly WalkFinding[], plan: ProductPlan | undefined): { now: WalkFinding[]; later: WalkFinding[] } {
  const left = new Set((plan?.capabilities ?? []).filter((item) => !inVersionOne(item.priority)).map((item) => item.id));
  const now = new Set((plan?.capabilities ?? []).filter((item) => inVersionOne(item.priority)).map((item) => item.id));
  const isLater = (item: WalkFinding): boolean => left.has(item.case) || putOff(item, now);
  return { now: findings.filter((item) => !isLater(item)), later: findings.filter(isLater) };
}

/** Sign-in rules the design contradicts itself about, and values that may change between seeing and saving. No model, no tasks. */
function codedFaults(draft: string): WalkFinding[] {
  try {
    return findInconsistencies(consistencyPlanOfDesign(JSON.parse(draft)))
      .filter((item) => (item.check === "e" || item.check === "n") && item.trust === "block" && item.part.kind === "design")
      .map((item) => ({ case: item.check === "e" ? "sign-in" : "changed-meanwhile", step: item.place, section: "contracts", problem: `${item.place}: ${item.sides[0]}, but ${item.sides[1]}.`, change: item.change, severity: "blocks" as const, needsNewFeature: false }));
  } catch {
    return [];
  }
}

/** Runs the design stage, then walks what it accepted. Returns the repaired design when the repair passes every check. */
export async function runReviewedArchitecture(
  stage: ArchitectureStage,
  deps: ArchitectureReviewDeps,
  input: ArchitectureStageInput,
): Promise<ArchitectureStageResult> {
  const first = await stage.run(input);
  if (first.status !== "accepted" || deps.signal?.aborted) return first;
  const draft = first.synthesis?.lastDraftRaw ?? "";
  const design = designForWalk(draft);
  const ask = walkAsk(deps.gateway, ARCHITECTURE_WALK_PROMPT, "architecture", deps.signal);
  const save = (record: Partial<Parameters<typeof savePlanReview>[2]>): void =>
    savePlanReview(deps.stateDb, "architecture", { ran: true, repaired: 0, open: [], later: [], ...record });

  if (design === null) {
    save({ ran: false, reason: "the design could not be read" });
    return first;
  }
  deps.say?.("Walking through the design case by case");
  const cases = casesForWalk(deps);
  const found = await ask({ ...cases, design }, "Architecture · walk-through");
  if (!Array.isArray(found)) {
    save({ ran: false, reason: found.failed });
    return first;
  }
  const { now, later } = split(found, deps.plan);
  const coded = codedFaults(draft);
  if (now.length + coded.length === 0) {
    save({ later });
    return first;
  }

  // What only works badly is repaired too: a design is cheap to change now and dear to change once it is built.
  const count = now.length + coded.length;
  deps.say?.(`Repairing ${String(count)} ${count === 1 ? "thing" : "things"} the walk found`);
  const repaired = await repair(stage, deps, input, draft, [...now, ...coded]);
  if (repaired === null) {
    save({ open: now, later });
    return first;
  }
  if (now.length === 0) {
    save({ later });
    return repaired.result;
  }
  // The second walk is for the cases with a finding only.
  const named = new Set(now.map((item) => item.case));
  const only = Array.isArray(cases.cases) ? { ...cases, cases: (cases.cases as Json[]).filter((item) => named.has(String(item.case))) } : cases;
  const again = await ask({ ...only, design: designForWalk(repaired.draft), check_again: now.map((item) => ({ case: item.case, step: item.step, problem: item.problem })) }, "Architecture · walk-through again");
  // Without a second walk the repair is not proven: the findings stay, said as they were.
  const open = Array.isArray(again) ? split(again, deps.plan).now.filter((item) => named.has(item.case)) : now;
  save({ repaired: Array.isArray(again) ? Math.max(0, now.length - open.length) : 0, open, later });
  return repaired.result;
}

/** One patch call for the sections at fault, then every check of the design stage on the patched draft. */
async function repair(
  stage: ArchitectureStage,
  deps: ArchitectureReviewDeps,
  input: ArchitectureStageInput,
  draft: string,
  found: readonly WalkFinding[],
): Promise<{ draft: string; result: ArchitectureStageResult } | null> {
  const violations = found.map((item) => violation("walk_blocked", `In ${item.section || "the design"}: ${item.problem} ${item.change}`, [item.case]));
  try {
    const reply = await deps.gateway!.adapterForRole("architect").completeJson({
      systemPrompt: SYSTEM_ARCHITECT_PROMPT_ENTRY.text,
      messages: [{ role: "user", text: `${buildRepairInstruction(violations, 1)}\n\nThe architecture to patch:\n${draft}` }],
      stage: "architecture",
      activityLabel: "Architecture · repair",
      taskProfile: { kind: "patch_repair" },
      ...(deps.signal ? { signal: deps.signal } : {}),
    });
    const outcome = applyRepairResponse(reply.text, draft);
    if (outcome.kind !== "draft") return null;
    // The patched draft stands in for the model: the stage checks it, and keeps the first design when it fails.
    const clean = { ...input };
    delete clean.initialDraftRaw;
    delete clean.initialViolations;
    const result = await stage.run({
      ...clean,
      revisionId: `${input.revisionId ?? "arch"}-walk`,
      model: { complete: () => outcome.draft },
      keepExistingFeatures: true,
    });
    return result.status === "accepted" ? { draft: outcome.draft, result } : null;
  } catch (error) {
    if (deps.signal?.aborted) throw error;
    return null;
  }
}
