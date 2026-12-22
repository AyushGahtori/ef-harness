import type { GateCapability } from "./plan-completeness-gate.js";

/**
 * Capabilities a plan must cover (G6), named by keyword. A settled decision whose title or text names one
 * of these words makes the capability one the plan must build. The words are matched case-insensitively.
 */
export const CAPABILITY_KEYWORDS: readonly { readonly id: string; readonly words: readonly string[] }[] = [
  { id: "cap:refunds", words: ["refund"] },
  { id: "cap:account-deletion", words: ["account deletion", "delete account", "erasure", "purge"] },
  { id: "cap:unsubscribe", words: ["unsubscribe", "opt-out"] },
  { id: "cap:rate-limit", words: ["rate limit", "rate-limit"] },
  { id: "cap:waitlist", words: ["waitlist"] },
  { id: "cap:notifications", words: ["notification"] },
  { id: "cap:payments-webhook", words: ["payment", "webhook", "stripe"] },
];

/** The feature a capability with no decision feature is attributed to: the foundation scaffold. */
const FALLBACK_FEATURE = "phase0-foundation";

export interface CapabilityNode {
  readonly kind: string;
  readonly status: string;
  readonly title: string;
  readonly text: string;
  readonly fields: Readonly<Record<string, unknown>>;
}

/** An answer that turns its question down outright: "No.", "None (no server)", "Not applicable — local only". */
const DECLINED_ANSWER = /^\s*(?:none|n\/a|no|nope|skip|disabled|off|not\s+(?:applicable|needed|required))\s*(?:$|[.,;:!(—–]|-\s)/i;

/** "no refunds", "without any rate limit", "will not offer a waitlist": the negator sits just before the word. */
const NEGATED_BEFORE = /\b(?:no(?!-)|not(?!\s+only\b)|without|never)\b(?:\s+[\w'-]+){0,3}\s*$/i;

/** "refunds are not needed", "account deletion does not apply", "payments: none": the negation follows the word. */
const NEGATED_AFTER =
  /^[\w-]*(?:(?:\s+[\w'-]+){0,2}?\s+(?:(?:is|are|will\s+be)\s+)?(?:not\s+(?:applicable|needed|required|supported|used|offered|planned)|disabled|excluded|out\s+of\s+scope)\b|(?:\s+[\w'-]+){0,2}?\s+(?:does|do)\s+not\s+apply\b|\s*[:=]\s*(?:none|no(?![-\w])|n\/a|not\s+applicable|off|disabled))/i;

/** Every place one of the words appears in the sentence-sized pieces of `text`, and whether that piece negates it. */
function mentions(text: string, words: readonly string[]): { readonly affirmed: boolean; readonly negated: boolean } {
  let affirmed = false;
  let negated = false;
  for (const clause of text.toLowerCase().split(/[.;!?()\n—–]|\s-\s|\bbut\b/)) {
    for (const word of words) {
      for (let at = clause.indexOf(word); at !== -1; at = clause.indexOf(word, at + word.length)) {
        if (NEGATED_BEFORE.test(clause.slice(0, at)) || NEGATED_AFTER.test(clause.slice(at + word.length))) negated = true;
        else affirmed = true;
      }
    }
  }
  return { affirmed, negated };
}

/**
 * True when a settled decision asks for the capability. Negation is judged for this capability only:
 * "No accounts — guests pay with Stripe" still needs payments.
 */
function decisionRequires(node: CapabilityNode, words: readonly string[]): boolean {
  if (node.fields.not_applicable === true || node.fields.excluded === true) return false;
  const title = mentions(node.title, words);
  if (title.affirmed && DECLINED_ANSWER.test(node.text)) return false;
  const answer = mentions(node.text, words);
  if (answer.affirmed) return true;
  // Only the question names it: the answer chose it unless it negates it.
  return !answer.negated && title.affirmed;
}

/**
 * Derives the G6 capability list from the settled (active) decision nodes. A capability appears once,
 * attributed to the first decision that asks for it and carries a feature that is planned; otherwise
 * the foundation. A feature nobody plans cannot be re-planned, so it must not own a blocking gap.
 * Decisions that turn a capability down ("not applicable", "no payments") do not ask for it.
 */
export function capabilitiesFromDecisions(nodes: readonly CapabilityNode[], plannedFeatureIds?: ReadonlySet<string>): GateCapability[] {
  const decisions = nodes.filter((node) => node.kind === "decision" && node.status === "active");
  const ownerOf = (node: CapabilityNode): string | null => {
    const feature = node.fields.feature;
    if (typeof feature !== "string" || feature.length === 0) return null;
    return plannedFeatureIds === undefined || plannedFeatureIds.has(feature) ? feature : null;
  };
  const out: GateCapability[] = [];
  for (const entry of CAPABILITY_KEYWORDS) {
    const matching = decisions.filter((node) => decisionRequires(node, entry.words));
    if (matching.length === 0) continue;
    const featureId = matching.map(ownerOf).find((owner) => owner !== null) ?? FALLBACK_FEATURE;
    out.push({ id: entry.id, featureId, keywords: [...entry.words] });
  }
  return out;
}
