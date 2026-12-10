/**
 * The product purpose and audience decisions an overview may state.
 *
 * The exact decision ids win. A title or id match is only the fallback when the exact id is
 * missing, and it uses word boundaries so that "personal-data" never reads as "persona".
 */

export const PRODUCT_PURPOSE_ID = "D-product-purpose";
export const PRODUCT_AUDIENCE_ID = "D-product-audience";

const PURPOSE_FALLBACK = /\bpurpose\b/i;
const AUDIENCE_FALLBACK = /\b(audience|target users?|personas?)\b/i;

export interface DecisionLike {
  readonly id: string;
  readonly title: string;
}

function findDecision<T extends DecisionLike>(decisions: readonly T[], exactId: string, fallback: RegExp): T | undefined {
  return decisions.find((decision) => decision.id === exactId) ?? decisions.find((decision) => fallback.test(`${decision.id} ${decision.title}`));
}

export function findPurposeDecision<T extends DecisionLike>(decisions: readonly T[]): T | undefined {
  return findDecision(decisions, PRODUCT_PURPOSE_ID, PURPOSE_FALLBACK);
}

export function findAudienceDecision<T extends DecisionLike>(decisions: readonly T[]): T | undefined {
  return findDecision(decisions, PRODUCT_AUDIENCE_ID, AUDIENCE_FALLBACK);
}

/** The purpose and audience decisions that exist, purpose first. */
export function productDecisions<T extends DecisionLike>(decisions: readonly T[]): T[] {
  const purpose = findPurposeDecision(decisions);
  const audience = findAudienceDecision(decisions);
  return [...new Set([purpose, audience])].filter((decision): decision is T => decision !== undefined);
}
