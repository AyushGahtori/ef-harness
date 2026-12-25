/**
 * Contradictions inside a finished plan, found by code. Each finding names the place, both sides and what must change;
 * only the trusted ones (`block`) may start a repair.
 */
import { checkChanged } from "./changed.js";
import { checkCode } from "./code.js";
import { checkOneResult, checkProof } from "./proof.js";
import { checkRoutes } from "./routes.js";
import { checkWords } from "./words.js";
import type { ConsistencyPlan, Finding } from "./types.js";

export function findInconsistencies(plan: ConsistencyPlan): Finding[] {
  return [...checkProof(plan), ...checkOneResult(plan), ...checkRoutes(plan), ...checkCode(plan), ...checkWords(plan), ...checkChanged(plan)].sort(
    (a, b) => Number(b.trust === "block") - Number(a.trust === "block") || a.check.localeCompare(b.check),
  );
}

/** One finding as the owner reads it. */
export function findingText(finding: Finding): string {
  return `${finding.place}: ${finding.sides[0]}, but ${finding.sides[1]}. ${finding.change}`;
}

/** What stays open, for the owner: the trusted findings in plain words, each sentence once. */
export function openForOwner(findings: readonly Finding[]): string[] {
  return [...new Set(findings.filter((finding) => finding.trust === "block").map((finding) => finding.plain))];
}

export { consistencyPlanOf } from "./from-gold.js";
export { consistencyPlanOfDesign } from "./design.js";
export type * from "./types.js";
