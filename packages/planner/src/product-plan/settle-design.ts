/**
 * What the design has decided, the product plan says too. A second tap that the plan expected to make two orders makes
 * one where the design gives each order a key: two documents must not tell the owner two things.
 */
import type { ProductPlan } from "./types.js";

export interface DesignedCall {
  readonly method?: string;
  readonly route: string;
  readonly requestType?: string;
}

const TWICE = /\btwice\b|\bdouble[- ]?(?:tap|click|press|submit)/i;
const MAKES_TWO = /\b(?:two|twice|both|duplicate[ds]?|second|identical)\b/i;
const ALREADY_ONE = /\b(?:only one|just one|one only|not two|not twice|once)\b/i;

/** "order" for POST /api/orders: what one call makes. */
function madeBy(call: DesignedCall): string {
  const last = call.route.split("/").filter((part) => part !== "" && !part.startsWith("{") && !part.startsWith(":")).at(-1) ?? "";
  return last.replace(/ies$/, "y").replace(/s$/, "");
}

export function settleByDesign(plan: ProductPlan, calls: readonly DesignedCall[]): ProductPlan {
  const once = calls.filter((call) => /^post$/i.test(call.method ?? "") && /idempoten/i.test(call.requestType ?? "")).map(madeBy).filter((noun) => noun !== "");
  if (once.length === 0) return plan;
  let changed = false;
  const capabilities = plan.capabilities.map((item) => {
    const failure_cases = item.failure_cases.map((one) => {
      if (!TWICE.test(one.goes_wrong) || !MAKES_TWO.test(one.sees) || ALREADY_ONE.test(one.sees)) return one;
      // The case's own words say what is made twice; the title is read only when they name nothing.
      const noun = once.find((word) => new RegExp(`\\b${word}(?:s|es)?\\b`, "i").test(`${one.goes_wrong} ${one.sees}`));
      if (noun === undefined) return one;
      changed = true;
      return { ...one, sees: `one ${noun} only: the second tap is answered like the first and nothing is saved twice` };
    });
    return { ...item, failure_cases };
  });
  return changed ? { ...plan, capabilities } : plan;
}
