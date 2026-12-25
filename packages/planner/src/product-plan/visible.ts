/**
 * What a person sees on a screen and the owner may well not have thought of. An open point about it must not hide in
 * ARCHITECTURE.md: it is an assumption at the top of PRODUCT.md, where the owner can correct it.
 */
import type { ProductPlan } from "./types.js";

export interface ScreenQuestion {
  readonly question: string;
  readonly default: string;
}

const TOPICS: readonly (readonly [string, RegExp])[] = [
  ["currency", /\bcurrenc\w*|\bmoney sign\b/i],
  ["language", /\b(?:which|what) language\b|\blanguage of the (?:app|pages|screens)\b|\bin (?:which|what) language\b/i],
  ["date and time form", /\b(?:date|time) format\b|\bform of (?:the )?dates?\b|\b(?:12|24)[- ]hour\b|\bhow (?:are )?(?:dates|times) (?:are )?(?:shown|written)\b/i],
  ["opening hours", /\bopening (?:hours|times|days)\b|\bwhen (?:is|are) (?:you|the shop) open\b/i],
  ["units", /\bunits? of\b|\b(?:which|what) units?\b|\bmetric or\b/i],
];

export const visibleTopics = (text: string): string[] => TOPICS.filter(([, pattern]) => pattern.test(text)).map(([name]) => name);

/** The questions of the design about something on a screen that no assumption of the product plan settles. */
export function unsettled(plan: ProductPlan, questions: readonly ScreenQuestion[]): ScreenQuestion[] {
  const settled = new Set(plan.assumptions.flatMap((item) => visibleTopics(`${item.text} ${item.why} ${item.if_wrong}`)));
  return questions.filter((item) => visibleTopics(item.question).some((topic) => !settled.has(topic)));
}
