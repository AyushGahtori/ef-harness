/**
 * The walk through the accepted design (PRODUCT-PLAN-STAGE.md, section 5): a reviewer walks every case, what blocks a
 * case is patched by section once, and only those cases are walked again. It never stops planning.
 */
import { applyRepairResponse, buildRepairInstruction, inVersionOne, violation, type ProductPlan } from "@ef-harness/planner";
import type { ProjectStateDb } from "@ef-harness/db";
import type { ModelGateway } from "../models/model-gateway.js";
import { ARCHITECTURE_WALK_PROMPT } from "../prompts/plan-review.js";
import { SYSTEM_ARCHITECT_PROMPT_ENTRY } from "../prompts/system-architect.js";
import type { ArchitectureStage, ArchitectureStageInput, ArchitectureStageResult } from "./architecture-stage.js";
import { savePlanReview, walkAsk, type WalkFinding } from "./plan-walk.js";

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
      statuses: list(contract.statuses).map((status) => `${String(status.code)} ${String(status.when ?? "")}`),
    })),
    entities: list(draft.entities).map((entity) => ({ ...pick(entity, "table", "unique_together", "state_machine", "append_only"), columns: list(entity.fields).map(column) })),
    rules: list(draft.rules).map((rule) => rule.text),
    conventions: draft.conventions,
  };
}

export function casesForWalk(deps: Pick<ArchitectureReviewDeps, "plan" | "brief" | "decisions">): Json {
  const plan = deps.plan;
  if (plan === undefined) {
    return { owner_brief: deps.brief.slice(0, 4_000), settled_answers: deps.decisions.slice(0, 40).map((item) => `${item.title}: ${item.value}`.slice(0, 300)) };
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
  const isLater = (item: WalkFinding): boolean => item.needsNewFeature || left.has(item.case);
  return { now: findings.filter((item) => !isLater(item)), later: findings.filter(isLater) };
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
  const blocks = now.filter((item) => item.severity === "blocks");
  const weak = now.filter((item) => item.severity === "weak");
  if (blocks.length === 0) {
    save({ open: weak, later });
    return first;
  }

  deps.say?.(`Repairing ${String(blocks.length)} ${blocks.length === 1 ? "thing that stops" : "things that stop"} a case`);
  const repaired = await repair(stage, deps, input, draft, blocks);
  if (repaired === null) {
    save({ open: now, later });
    return first;
  }
  // The second walk is for the broken cases only.
  const named = new Set(blocks.map((item) => item.case));
  const only = Array.isArray(cases.cases) ? { ...cases, cases: (cases.cases as Json[]).filter((item) => named.has(String(item.case))) } : cases;
  const again = await ask({ ...only, design: designForWalk(repaired.draft), check_again: blocks.map((item) => ({ case: item.case, step: item.step, problem: item.problem })) }, "Architecture · walk-through again");
  const still = Array.isArray(again) ? split(again, deps.plan).now.filter((item) => item.severity === "blocks" && named.has(item.case)) : [];
  // Without a second walk the repair is not proven: the findings stay, said as they were.
  const open = Array.isArray(again) ? [...still, ...weak] : now;
  save({ repaired: Array.isArray(again) ? Math.max(0, blocks.length - still.length) : 0, open, later });
  return repaired.result;
}

/** One patch call for the sections at fault, then every check of the design stage on the patched draft. */
async function repair(
  stage: ArchitectureStage,
  deps: ArchitectureReviewDeps,
  input: ArchitectureStageInput,
  draft: string,
  blocks: readonly WalkFinding[],
): Promise<{ draft: string; result: ArchitectureStageResult } | null> {
  const violations = blocks.map((item) => violation("walk_blocked", `In ${item.section || "the design"}: ${item.problem} ${item.change}`, [item.case]));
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
    const { initialDraftRaw: _seed, initialViolations: _found, ...clean } = input;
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
