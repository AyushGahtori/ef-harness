/**
 * A decision is convincing when it says what else was possible, why that lost, what the choice costs and when to look
 * again. Code cannot judge the answers; it can see that they are there and are not the decision said twice.
 */
import { type ArchitectureViolation, type AdrSpec, violation } from "./types.js";

const words = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** The same words again: one text holds nearly all words of the other and adds next to nothing. */
export function repeats(text: string, decision: string): boolean {
  const mine = new Set(words(text));
  const theirs = new Set(words(decision));
  const shared = [...mine].filter((word) => theirs.has(word)).length;
  return mine.size === 0 || shared / mine.size >= 0.85;
}

function gaps(adr: AdrSpec): string[] {
  const found: string[] = [];
  const said = `${adr.title} ${adr.choice}`;
  const options = (adr.other_options ?? []).filter((one) => !repeats(one.option, said) && !repeats(one.why_not, said) && !repeats(one.why_not, one.option));
  if (options.length === 0) found.push("other_options (at least one real alternative, and why it was not taken)");
  if (adr.worse === undefined || repeats(adr.worse, said)) found.push("worse (what gets worse because of the choice)");
  if (adr.rethink_when === undefined || repeats(adr.rethink_when, said)) found.push("rethink_when (when to think again)");
  return found;
}

export function unweighedDecisions(adrs: readonly AdrSpec[]): ArchitectureViolation[] {
  const found = adrs.map((adr) => ({ id: adr.id, gaps: gaps(adr) })).filter((one) => one.gaps.length > 0);
  if (found.length === 0) return [];
  const list = found.map((one) => `${one.id}: ${one.gaps.join(", ")}`).join("; ");
  return [violation("decision_unweighed", `These adrs do not weigh their choice. Add what is named, in new words and not the choice again: ${list}.`, found.map((one) => one.id))];
}
