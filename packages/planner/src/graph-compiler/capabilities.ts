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

/**
 * Derives the G6 capability list from the settled (active) decision nodes. A capability appears once,
 * attributed to the first decision that names it and carries a feature; otherwise the foundation.
 */
export function capabilitiesFromDecisions(nodes: readonly CapabilityNode[]): GateCapability[] {
  const decisions = nodes.filter((node) => node.kind === "decision" && node.status === "active");
  const out: GateCapability[] = [];
  for (const entry of CAPABILITY_KEYWORDS) {
    const matching = decisions.filter((node) => {
      const text = `${node.title} ${node.text}`.toLowerCase();
      return entry.words.some((word) => text.includes(word));
    });
    if (matching.length === 0) continue;
    const withFeature = matching.find((node) => typeof node.fields.feature === "string" && node.fields.feature.length > 0);
    const featureId = withFeature && typeof withFeature.fields.feature === "string" ? withFeature.fields.feature : FALLBACK_FEATURE;
    out.push({ id: entry.id, featureId, keywords: [...entry.words] });
  }
  return out;
}
