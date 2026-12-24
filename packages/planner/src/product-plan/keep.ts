/** What code does to a plan the model wrote, so that nothing is dropped without a word. */
import { inVersionOne } from "./parse.js";
import type { ProductCapability, ProductDecision, ProductPermission, ProductPlan } from "./types.js";
import { CAPABILITY_ID, EXCLUDED, PLATFORM_WORDS, RULE_ID, sameName } from "./validate.js";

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
  // The answer it rested on is gone or says something else now.
  if (old.basis.some((id) => id !== "proposed" && (!known.has(id) || facts.changed.has(id)))) return true;
  const said = `${old.title}. ${old.story}`;
  if (PLATFORM_WORDS.test(`${old.id} ${old.title}`) || facts.exclusions.some((exclusion) => EXCLUDED[exclusion]?.test(said))) return true;
  const about = new Set(words(old.title));
  return facts.decisions.some((item) => facts.changed.has(item.id) && REMOVES.test(item.value) && words(item.value).some((word) => about.has(word)));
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

/** What a walk-through found that version 1 does not cover: it is listed as later, not lost in a note. */
export function addLaterItems(plan: ProductPlan, found: readonly { readonly problem: string; readonly change: string }[]): ProductPlan {
  const fresh = found.filter((item) => !plan.capabilities.some((one) => sameName(one.title, item.problem.slice(0, 120))));
  if (fresh.length === 0) return plan;
  const capabilities = fresh.map(
    (item): ProductCapability => ({
      id: "", title: item.problem.slice(0, 120), actor: plan.actors[0]?.name ?? "", story: item.change, priority: "later",
      reason: "Found while walking through the plan; it needs something outside version 1", basis: ["proposed"], acceptance: [], failure_cases: [],
    }),
  );
  return settleIds({ ...plan, capabilities: [...plan.capabilities, ...capabilities] }, new Set());
}
