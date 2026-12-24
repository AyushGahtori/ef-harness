/** What code does to a plan the model wrote, so that nothing is dropped without a word. */
import { inVersionOne } from "./parse.js";
import type { ProductCapability, ProductDecision, ProductLifecycle, ProductPermission, ProductPlan, ProductRule } from "./types.js";
import { CAPABILITY_ID, DENIED, EXCLUDED, PLATFORM_WORDS, RULE_ID, sameName } from "./validate.js";

const words = (value: string): string[] =>
  value.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 3).map((word) => word.replace(/s$/, ""));

/**
 * Gives every capability and rule an id of its own: an empty, badly shaped, repeated or already taken one is replaced.
 * Nothing is dropped for its id. A permission follows a capability whose id changed.
 */
export function settleIds(plan: ProductPlan, taken: ReadonlySet<string>): ProductPlan {
  const used = new Set([...taken].map((id) => id.toLowerCase()));
  const keeps = <T extends { readonly id: string }>(items: readonly T[], shape: RegExp): Set<T> => {
    const good = new Set<T>();
    for (const item of items) {
      if (!shape.test(item.id) || used.has(item.id.toLowerCase())) continue;
      used.add(item.id.toLowerCase());
      good.add(item);
    }
    return good;
  };
  const goodCapabilities = keeps(plan.capabilities, CAPABILITY_ID);
  const goodRules = keeps(plan.rules, RULE_ID);
  const fresh = (prefix: string, from: string): string => {
    const stem = `${prefix}-${from.normalize("NFKD").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase().slice(0, 30) || "item"}`;
    let id = stem;
    for (let n = 2; used.has(id.toLowerCase()); n += 1) id = `${stem}-${String(n)}`;
    used.add(id.toLowerCase());
    return id;
  };
  const renamed: { readonly item: ProductCapability; readonly id: string }[] = [];
  const capabilities = plan.capabilities.map((item) => {
    if (goodCapabilities.has(item)) return item;
    const id = fresh("CAP", item.title);
    renamed.push({ item, id });
    return { ...item, id };
  });
  const permissions = plan.permissions.map((permission) => {
    const added = renamed
      .filter(({ item }) => item.id !== "" && sameName(item.actor, permission.actor) && permission.capability.some((id) => sameName(id, item.id)))
      .map(({ id }) => id);
    return added.length === 0 ? permission : { ...permission, capability: [...permission.capability, ...added] };
  });
  return { ...plan, capabilities, permissions, rules: plan.rules.map((item) => (goodRules.has(item) ? item : { ...item, id: fresh("RULE", item.text) })) };
}

export interface KeptFacts {
  readonly decisions: readonly ProductDecision[];
  readonly exclusions: readonly string[];
  /** Ids of the answers and changes that are new or different since the earlier plan. */
  readonly changed: ReadonlySet<string>;
}

const REMOVES = /^\s*no\b|\b(?:remove|delete|drop|without|no longer|not (?:need|want)|n't (?:need|want)|take out|leave out|get rid|stop|no more|instead of|cancel|for now)\b/i;

/** A settled change that accounts for a capability of version 1 being gone or put off. */
function explained(old: ProductCapability, now: ProductCapability | undefined, facts: KeptFacts): boolean {
  const known = new Set(facts.decisions.map((item) => item.id));
  // Said openly: it is still in the plan, as later or no, and names an answer for it.
  if (now !== undefined && now.basis.some((id) => known.has(id))) return true;
  return (
    PLATFORM_WORDS.test(`${old.id} ${old.title}`) ||
    goneForAReason(old.basis, `${old.title}. ${old.story}`, old.title, 1, facts)
  );
}

/** True when what an item rested on changed, it was ruled out, or a change asks to remove what it is `about`. */
function goneForAReason(basis: readonly string[], said: string, about: string, shared: number, facts: KeptFacts): boolean {
  const known = new Set(facts.decisions.map((item) => item.id));
  // The answer it rested on is gone or says something else now.
  if (basis.some((id) => id !== "proposed" && (!known.has(id) || facts.changed.has(id)))) return true;
  if (facts.exclusions.some((exclusion) => EXCLUDED[exclusion]?.test(said.replace(DENIED, " ")))) return true;
  return facts.decisions.some((item) => facts.changed.has(item.id) && REMOVES.test(item.value) && sharedWords(about, item.value) >= Math.min(shared, words(about).length));
}

function sharedWords(a: string, b: string): number {
  const have = new Set(words(b));
  return new Set(words(a).filter((word) => have.has(word))).size;
}

/** The rules in `earlier` that `plan` no longer has, under no id or wording, with nothing that says why. */
export function lostRules(earlier: readonly ProductRule[], plan: ProductPlan, facts: KeptFacts): ProductRule[] {
  return earlier.filter(
    (old) =>
      !plan.rules.some((item) => sameName(item.id, old.id) || sameName(item.text, old.text)) &&
      // A newer answer that says it another way, or a settled conflict it lost.
      !plan.rules.some((item) => item.basis.some((id) => facts.changed.has(id)) && sharedWords(old.text, item.text) > 0) &&
      !plan.settled_conflicts.some((item) => old.basis.some((id) => id !== item.winner && item.inputs.includes(id))) &&
      !goneForAReason(old.basis, old.text, old.text, 2, facts),
  );
}

export function lostLifecycles(earlier: readonly ProductLifecycle[], plan: ProductPlan, facts: KeptFacts): ProductLifecycle[] {
  return earlier.filter((old) => !plan.lifecycles.some((item) => sameName(item.thing, old.thing)) && !goneForAReason(old.basis, old.thing, old.thing, 1, facts));
}

/** The capabilities of version 1 in `earlier` that `plan` no longer has, with nothing that says why. */
export function lostCapabilities(earlier: readonly ProductCapability[], plan: ProductPlan, facts: KeptFacts): ProductCapability[] {
  return earlier.filter((old) => {
    if (!inVersionOne(old.priority)) return false;
    const now = plan.capabilities.find((item) => sameName(item.id, old.id)) ?? plan.capabilities.find((item) => sameName(item.title, old.title));
    return (now === undefined || !inVersionOne(now.priority)) && !explained(old, now, facts);
  });
}

export const lostMessage = (item: ProductCapability): string =>
  `capability ${item.id} ("${item.title}") was in the plan before and is now gone or put off. Keep it with the same id and priority "${item.priority}". Only when the owner asked to remove it, give it priority "no" and put that decision's id in "basis".`;

/** The plan with the lost capabilities back, and the permissions that let their people use them. */
export function keepCapabilities(plan: ProductPlan, lost: readonly ProductCapability[], permissions: readonly ProductPermission[]): ProductPlan {
  if (lost.length === 0) return plan;
  const back = new Set(lost.map((item) => item.id.toLowerCase()));
  const missing = permissions.filter(
    (permission) =>
      permission.capability.some((id) => back.has(id.toLowerCase())) &&
      !plan.permissions.some((one) => sameName(one.actor, permission.actor) && sameName(one.action, permission.action) && sameName(one.object, permission.object)),
  );
  return {
    ...plan,
    capabilities: [...plan.capabilities.filter((item) => !back.has(item.id.toLowerCase())), ...lost],
    permissions: [...plan.permissions, ...missing],
  };
}

const PUT_OFF = /\b(?:no|not|never|without|none|nobody|later|afterwards|next version)\b|n't\b|^no_|not_in_this_release/i;

/**
 * An answer of the owner that only a "later" or "no" item cites is not in version 1: they are told. An answer that
 * itself says no or later is what such an item is for.
 */
export function putOffWishes(plan: ProductPlan, decisions: readonly ProductDecision[]): string[] {
  const elsewhere = new Set([
    ...plan.capabilities.filter((item) => inVersionOne(item.priority)).flatMap((item) => item.basis),
    ...[...plan.rules, ...plan.permissions, ...plan.lifecycles].flatMap((item) => item.basis),
    ...plan.settled_conflicts.flatMap((item) => [...item.inputs, item.winner]),
  ]);
  return decisions
    .filter((decision) => decision.basis === "explicit" && !elsewhere.has(decision.id) && !PUT_OFF.test(decision.value))
    .flatMap((decision) => {
      const items = plan.capabilities.filter((item) => !inVersionOne(item.priority) && item.basis.includes(decision.id));
      return items.length === 0 ? [] : [`You asked for this and it is not in version 1: "${decision.value.slice(0, 160)}" (see ${items.map((item) => item.title).join(", ")}).`];
    });
}

/** Features that are already built stay in the product: one the plan names nowhere is added to version 1. */
export function keepBuilt(plan: ProductPlan, built: readonly string[]): ProductPlan {
  const actor = plan.actors[0]?.name ?? "";
  const said = plan.capabilities.filter((item) => inVersionOne(item.priority)).map((item) => new Set(words(`${item.title} ${item.story}`)));
  const missing = built.filter((title) => {
    const about = words(title);
    return !PLATFORM_WORDS.test(title) && !plan.capabilities.some((item) => sameName(item.title, title)) && !(about.length > 0 && said.some((have) => about.every((word) => have.has(word))));
  });
  if (missing.length === 0 || actor === "") return plan;
  const capabilities = missing.map(
    (title): ProductCapability => ({ id: "", title, actor, story: `${title} is already built and stays as it is.`, priority: "should", reason: "Already built", basis: ["proposed"], acceptance: [], failure_cases: [] }),
  );
  return settleIds({ ...plan, capabilities: [...plan.capabilities, ...capabilities] }, new Set());
}

const FOUND_BY_REVIEW = "Found while walking through the plan; it needs something outside version 1";

/** A remade plan keeps what a review put off: the model never saw the review, so it may drop or reword it. */
export function keepReviewLater(before: ProductPlan, plan: ProductPlan): ProductPlan {
  const put = before.capabilities.filter((item) => item.reason === FOUND_BY_REVIEW);
  if (put.length === 0) return plan;
  const same = (a: ProductCapability, b: ProductCapability): boolean => sameName(a.id, b.id) || sameName(a.title, b.title);
  const capabilities = plan.capabilities.map((item) => (!inVersionOne(item.priority) && put.some((one) => same(one, item)) ? { ...item, reason: FOUND_BY_REVIEW } : item));
  const missing = put.filter((one) => !capabilities.some((item) => same(one, item)));
  return { ...plan, capabilities: [...capabilities, ...missing] };
}

/** What a walk-through found that version 1 does not cover: it is listed as later, not lost in a note. */
export function addLaterItems(plan: ProductPlan, found: readonly { readonly problem: string; readonly change: string }[]): ProductPlan {
  const fresh = found.filter((item) => !plan.capabilities.some((one) => sameName(one.title, item.problem.slice(0, 120))));
  if (fresh.length === 0) return plan;
  const capabilities = fresh.map(
    (item): ProductCapability => ({
      id: "", title: item.problem.slice(0, 120), actor: plan.actors[0]?.name ?? "", story: item.change, priority: "later",
      reason: FOUND_BY_REVIEW, basis: ["proposed"], acceptance: [], failure_cases: [],
    }),
  );
  return settleIds({ ...plan, capabilities: [...plan.capabilities, ...capabilities] }, new Set());
}
