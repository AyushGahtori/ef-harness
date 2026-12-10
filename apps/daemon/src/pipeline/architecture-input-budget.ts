import type { SynthesisInput } from "@ef-harness/planner";

/**
 * The architect gets every settled decision, always. When the whole input is larger than the model can take in one call,
 * the wording is shortened instead of the content dropped: each requirement, research fact and decision keeps its id and
 * title and a shortened text, tier by tier, until the input fits. Nothing is removed and no decision is skipped, so the
 * long discovery (80+ questions) reaches the architect in full; only the long prose behind each record gets shorter.
 *
 * Sizes are in characters (about four characters per token), because the guard runs before any model is chosen.
 */

/** About 50k tokens of input. The architect model also needs room for its own reasoning and a large answer. */
export const DEFAULT_ARCHITECT_INPUT_BUDGET_CHARS = 200_000;

/** Longest text kept per record at each tier. Tier 0 is the input as it is. */
const TIERS: readonly { readonly requirement: number; readonly research: number; readonly decision: number }[] = [
  { requirement: 1_200, research: 1_200, decision: 1_500 },
  { requirement: 600, research: 600, decision: 800 },
  { requirement: 300, research: 300, decision: 400 },
  { requirement: 160, research: 160, decision: 240 },
  // Last tier: a requirement or research fact keeps its id and title only. Every id still reaches the architect, which is
  // what the traceability check needs; the decisions keep their text.
  { requirement: 80, research: 80, decision: 240 },
];

export interface ArchitectInputFit {
  readonly input: SynthesisInput;
  readonly report: {
    readonly budgetChars: number;
    readonly beforeChars: number;
    readonly afterChars: number;
    /** 0: sent as it is. 1 to 5: the text per record was shortened to that tier (5: titles only for requirements). */
    readonly tier: number;
    readonly fits: boolean;
    readonly decisions: number;
    readonly requirements: number;
    readonly researchFacts: number;
  };
}

function shorten(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

/** The size the model sees: the JSON of everything the synthesizer is given. */
export function architectInputChars(input: SynthesisInput): number {
  return JSON.stringify(input).length;
}

export function fitArchitectInput(
  input: SynthesisInput,
  budgetChars: number = DEFAULT_ARCHITECT_INPUT_BUDGET_CHARS,
): ArchitectInputFit {
  const beforeChars = architectInputChars(input);
  const counts = {
    decisions: input.decisions.length,
    requirements: input.requirements.length,
    researchFacts: input.researchFacts.length,
  };
  if (beforeChars <= budgetChars) {
    return { input, report: { budgetChars, beforeChars, afterChars: beforeChars, tier: 0, fits: true, ...counts } };
  }
  let best = input;
  let afterChars = beforeChars;
  let tier = 0;
  for (let index = 0; index < TIERS.length; index += 1) {
    const limits = TIERS[index] as (typeof TIERS)[number];
    best = {
      ...input,
      decisions: input.decisions.map((decision) => ({ ...decision, text: shorten(decision.text, limits.decision) })),
      requirements: input.requirements.map((item) => ({
        ...item,
        text: index === TIERS.length - 1 ? shorten(item.title, limits.requirement) : shorten(item.text, limits.requirement),
      })),
      researchFacts: input.researchFacts.map((fact) => ({
        ...fact,
        text: index === TIERS.length - 1 ? shorten(fact.title, limits.research) : shorten(fact.text, limits.research),
      })),
    };
    afterChars = architectInputChars(best);
    tier = index + 1;
    if (afterChars <= budgetChars) break;
  }
  return {
    input: best,
    report: { budgetChars, beforeChars, afterChars, tier, fits: afterChars <= budgetChars, ...counts },
  };
}
