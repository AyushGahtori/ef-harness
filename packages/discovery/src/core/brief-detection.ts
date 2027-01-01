import type { DecisionFields, EvidenceSpan } from "./decision-fields.js";
import type { DiscoveryDbRepo, DecisionRecord } from "./discovery-db-repo.js";

/**
 * WP11: tell a task instruction ("Read docs/handoff/11-tests.md and execute it") from a product brief ("Build a shop app
 * for small makers"). Only a brief may settle what the product is for. An instruction names work to do, not the product.
 */

// Spec 16 WP11 pattern, plus: an optional leading "please" / "can you", and code file extensions. Both tuned against the
// table in brief-detection.test.ts.
const INSTRUCTION =
  /^\s*(?:(?:please|now|ok|okay|can you|could you|will you)\s+)*(?:read|execute|run|follow|implement|fix|continue)\b[\s\S]{0,300}\b[\w./\\-]+\.(?:md|txt|json|ya?ml|toml|sql|ts|tsx|js|jsx|py|ps1|sh)\b/i;
// Spec 16 WP11 pattern, plus "write" and "develop" as build verbs.
const BRIEF =
  /\b(?:build|create|make|design|write|develop|i want|i would like)\b[\s\S]{0,200}\b(?:app|application|site|website|platform|tool|service|dashboard)\b/i;

const MAX_INSTRUCTION_LENGTH = 400;

/** Criteria an instruction turn must never settle (WP11.1). */
export const BRIEF_SENSITIVE_CRITERIA: ReadonlySet<string> = new Set([
  "product.purpose",
  "product.audience",
  "workflows.primary",
]);

/** Criteria a newer product brief may replace when the settled value came from an earlier turn (WP11.3). */
export const REPLACEABLE_BRIEF_CRITERIA: ReadonlySet<string> = new Set(["product.purpose", "product.audience"]);

export function isTaskInstruction(text: string): boolean {
  return text.length < MAX_INSTRUCTION_LENGTH && INSTRUCTION.test(text);
}

export function isProductBrief(text: string): boolean {
  return !isTaskInstruction(text) && BRIEF.test(text);
}

export type BriefCreditGate = "settle" | "replace" | "keep" | "block";

/**
 * Decides whether an opening credit from one turn may write a criterion.
 * - `block`: an instruction turn may not settle a sensitive criterion.
 * - `settle`: the criterion is not settled yet; write it.
 * - `replace`: a product brief names a new purpose or audience and the settled value came from another turn.
 * - `keep`: already settled and not replaceable; leave it.
 */
export function briefCreditGate(input: {
  readonly criterionId: string;
  readonly turnText: string;
  readonly turnId: string;
  readonly current: Pick<DecisionFields, "status" | "basis" | "evidence"> | null;
}): BriefCreditGate {
  if (BRIEF_SENSITIVE_CRITERIA.has(input.criterionId) && isTaskInstruction(input.turnText)) return "block";
  if (!input.current || input.current.status !== "settled") return "settle";
  if (input.current.basis === "delegated") return "keep";
  if (
    REPLACEABLE_BRIEF_CRITERIA.has(input.criterionId) &&
    isProductBrief(input.turnText) &&
    (input.current.evidence ?? []).some((span) => span.turnId !== input.turnId)
  ) {
    return "replace";
  }
  return "keep";
}

/**
 * WP11.1: an instruction turn while nothing describes the product yet asks "Which product should I plan?". It is asked
 * once per thread: `askedBefore` is true when an earlier instruction turn in the thread already asked.
 */
export function shouldAskWhichProduct(input: {
  readonly turnText: string;
  readonly purposeSettled: boolean;
  readonly askedBefore: boolean;
}): boolean {
  return isTaskInstruction(input.turnText) && !input.purposeSettled && !input.askedBefore;
}

export const WHICH_PRODUCT_QUESTION = "Which product should I plan?";

/** The turn ids a settled value was read from. */
export function evidenceTurnIds(evidence: readonly EvidenceSpan[] | undefined): string[] {
  return [...new Set((evidence ?? []).map((span) => span.turnId))];
}

/** The visible line for a replaced product purpose or audience. Null when nothing was replaced. */
export function describePlanningChange(previous: string | null, next: string | null): string | null {
  if (!previous || !next || previous === next) return null;
  return `Now planning: ${stripEnd(next)}. (Replaced: ${stripEnd(previous)}.)`;
}

function stripEnd(text: string): string {
  return text.trim().replace(/[.!?\s]+$/, "");
}

/**
 * Sets open `D-proj-*` decisions to not_applicable when every turn that produced them was a replaced or instruction turn.
 * A decision with `source_turns` naming any other turn stays. Settled decisions are never touched.
 */
export function retireBriefScopedDecisions(
  repo: Pick<DiscoveryDbRepo, "listDecisions" | "updateDecision">,
  input: {
    readonly changeSetId: string;
    readonly rev: number;
    readonly retiredTurnIds: ReadonlySet<string>;
  },
): string[] {
  const retired: string[] = [];
  for (const decision of repo.listDecisions()) {
    if (!decision.id.startsWith("D-proj-")) continue;
    if (decision.fields.status === "settled" || decision.fields.status === "not_applicable") continue;
    const sources = decision.fields.source_turns ?? [];
    if (sources.length === 0 || !sources.every((id) => input.retiredTurnIds.has(id))) continue;
    retireDecision(repo, decision, input);
    retired.push(decision.id);
  }
  return retired;
}

function retireDecision(
  repo: Pick<DiscoveryDbRepo, "updateDecision">,
  decision: DecisionRecord,
  input: { readonly changeSetId: string; readonly rev: number },
): void {
  // A basis is only stored with a settled status, so it is dropped with the rest of the settled payload.
  const rest = { ...decision.fields };
  delete rest.basis;
  repo.updateDecision({
    id: decision.id,
    title: decision.title,
    text: decision.text,
    fields: { ...rest, status: "not_applicable", value: null },
    changeSetId: input.changeSetId,
    rev: input.rev,
    expectedVersion: decision.version,
  });
}
