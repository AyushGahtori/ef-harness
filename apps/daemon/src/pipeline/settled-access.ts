import type { ProductPlan } from "@ef-harness/planner";

/** An answer that asks for many separate businesses. "No multi-tenant" and "single-tenant" do not count. */
const MANY_SPACES = /\bmany_spaces\b|\bmany separate (?:business|organi[sz]ation|shop|compan)|(?<!\b(?:no|not|not a|without) )\bmulti[- ]?tenan/i;

/**
 * What the shared access task may hold. Tenancy is only asked when the owner's words raise it, so an app has one
 * space unless an answer says otherwise. Nobody signs in only when the product plan says so for every actor; where
 * one does, a feature builds the sign-in (it owns that requirement), so the setup does not.
 */
export function settledAccess(
  decisions: readonly { readonly value: string }[],
  plan?: ProductPlan,
): { readonly oneSpace: boolean; readonly noSignIn: boolean; readonly featureSignIn: boolean } {
  return {
    oneSpace: !decisions.some((decision) => MANY_SPACES.test(decision.value)),
    noSignIn: plan !== undefined && plan.actors.length > 0 && plan.actors.every((actor) => !actor.signs_in),
    featureSignIn: plan !== undefined && plan.actors.some((actor) => actor.signs_in),
  };
}
