/** What code does to a plan the model wrote, so that nothing is dropped without a word. */
import { inVersionOne } from "./parse.js";
import type { ProductCapability, ProductDecision, ProductLifecycle, ProductPermission, ProductPlan, ProductRule } from "./types.js";
import { CAPABILITY_ID, PLATFORM_WORDS, RULE_ID, sameName } from "./validate.js";

/** "cancel", "cancelling", "cancellation" and "cancellable" compare as one word. */
function stem(word: string): string {
  const cut = word.replace(/(?:ations?|ables?|ibles?|ings?|ed|es|s|e)$/u, "");
  return (cut.length >= 4 ? cut : word.replace(/s$/, "")).replace(/(\p{L})\1$/u, "$1");
}

const words = (value: string): string[] =>
  value.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 3).map(stem);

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
  /** What the new plan says a change takes out, and by which decision (`plan.removed`). */
  readonly removed?: ProductPlan["removed"];
}

/** A settled change that accounts for a capability of version 1 being gone or put off. */
function explained(old: ProductCapability, now: ProductCapability | undefined, facts: KeptFacts): boolean {
  const known = new Set(facts.decisions.map((item) => item.id));
  // Said openly: it is still in the plan, as later or no, and names an answer for it.
  if (now !== undefined && now.basis.some((id) => known.has(id))) return true;
  return PLATFORM_WORDS.test(`${old.id} ${old.title}`) || goneForAReason(old.basis, old.id, facts);
}

/**
 * True when what an item rested on changed, or the plan names a changed decision that takes it out. What a sentence
 * asks for is the model's to say: no words are read here.
 */
function goneForAReason(basis: readonly string[], id: string, facts: KeptFacts): boolean {
  const known = new Set(facts.decisions.map((item) => item.id));
  // The answer it rested on is gone or says something else now.
  if (basis.some((one) => one !== "proposed" && (!known.has(one) || facts.changed.has(one)))) return true;
  return (facts.removed ?? []).some((item) => sameName(item.id, id) && facts.changed.has(item.by));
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
      !goneForAReason(old.basis, old.id, facts),
  );
}

/**
 * The lifecycles of `earlier` that are gone, and for those still there the states and moves that are gone, each with
 * nothing that says why.
 */
/** `removed` names a part of a thing: "order: paid" a state, "order: new -> paid" a move. The thing's own name covers neither. */
function partGone(thing: string, part: readonly string[], facts: KeptFacts): boolean {
  return (facts.removed ?? []).some((item) => {
    const colon = item.id.indexOf(":");
    if (colon < 0 || !facts.changed.has(item.by) || !sameName(item.id.slice(0, colon).trim(), thing)) return false;
    const named = item.id.slice(colon + 1).split("->").map((name) => name.trim());
    return named.length === part.length && named.every((name, index) => sameName(name, part[index]!));
  });
}

export function lostLifecycles(earlier: readonly ProductLifecycle[], plan: ProductPlan, facts: KeptFacts): ProductLifecycle[] {
  return earlier.flatMap((old) => {
    const now = plan.lifecycles.find((item) => sameName(item.thing, old.thing));
    if (now === undefined) return goneForAReason(old.basis, old.thing, facts) ? [] : [old];
    // The answer it rests on now is new: it decided how the thing goes.
    if (now.basis.some((id) => facts.changed.has(id))) return [];
    // The answer it rested on is gone or says something else now.
    if (goneForAReason(old.basis, "", facts)) return [];
    const missing = old.states.filter((state) => !now.states.some((one) => sameName(one, state)));
    const states = missing.filter((state) => !partGone(old.thing, [state], facts));
    const moves = old.moves.filter(
      (move) =>
        !now.moves.some((one) => sameName(one.from, move.from) && sameName(one.to, move.to)) &&
        !partGone(old.thing, [move.from, move.to], facts) &&
        // A move to or from a state that was let go goes with it.
        [move.from, move.to].every((state) => now.states.some((one) => sameName(one, state)) || states.some((one) => sameName(one, state))),
    );
    return states.length + moves.length === 0 ? [] : [{ thing: old.thing, states, moves, basis: old.basis }];
  });
}

const WITHOUT_A_REASON = "because the new plan dropped it without a reason. Say so if it should go.";

/** One open point for each thing EF keeps against the new plan, so nothing is put back without the owner hearing of it. */
export function keptMessages(kept: { readonly capabilities: readonly ProductCapability[]; readonly rules: readonly ProductRule[]; readonly lifecycles: readonly ProductLifecycle[] }): string[] {
  const quoted = (values: readonly string[]): string => values.map((value) => `"${value}"`).join(", ");
  return [
    ...kept.capabilities.map((item) => `EF kept "${item.title}" ${WITHOUT_A_REASON}`),
    ...kept.rules.map((item) => `EF kept the rule "${item.text}" ${WITHOUT_A_REASON}`),
    ...kept.lifecycles.map((item) => {
      const what =
        item.states.length > 0
          ? `the ${item.states.length === 1 ? "state" : "states"} ${quoted(item.states)}`
          : `the step ${item.moves.map((move) => `from "${move.from}" to "${move.to}"`).join(" and ")}`;
      return `EF kept ${what} of ${item.thing} ${WITHOUT_A_REASON}`;
    }),
  ];
}

export function keepLifecycles(now: readonly ProductLifecycle[], lost: readonly ProductLifecycle[]): ProductLifecycle[] {
  const back = now.map((item) => {
    const missing = lost.find((one) => sameName(one.thing, item.thing));
    return missing ? { ...item, states: [...item.states, ...missing.states], moves: [...item.moves, ...missing.moves] } : item;
  });
  return [...back, ...lost.filter((one) => !now.some((item) => sameName(item.thing, one.thing)))];
}

const NUMBERS = /\d+|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/gi;
const NEGATION = /\b(?:no|not|never|without|cannot|nobody)\b|n't\b/i;

/** Another number, a "not" that came or went, or mostly other words. */
function saysSomethingElse(old: string, now: string): boolean {
  const numbers = (value: string): string => (value.match(NUMBERS) ?? []).map((item) => item.toLowerCase()).sort().join();
  const fewest = Math.min(new Set(words(old)).size, new Set(words(now)).size);
  return numbers(old) !== numbers(now) || NEGATION.test(old) !== NEGATION.test(now) || sharedWords(old, now) * 2 < fewest;
}

/** Rules that kept their id and now say something else, with no answer that changed it. */
export function changedRules(earlier: readonly ProductRule[], plan: ProductPlan, facts: KeptFacts): { readonly old: ProductRule; readonly now: ProductRule }[] {
  return earlier.flatMap((old) => {
    const now = plan.rules.find((item) => sameName(item.id, old.id));
    if (now === undefined || !saysSomethingElse(old.text, now.text)) return [];
    const settled =
      [...old.basis, ...now.basis].some((id) => facts.changed.has(id)) ||
      goneForAReason(old.basis, old.id, facts) ||
      plan.settled_conflicts.some((item) => old.basis.some((id) => id !== item.winner && item.inputs.includes(id)));
    return settled ? [] : [{ old, now }];
  });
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

/** A picked choice is stored as "card_payments"; people read "card payments". */
const plainWish = (value: string): string => (/^[a-z0-9_]+$/.test(value) ? value.replace(/_/g, " ") : value.slice(0, 160));

const PUT_OFF = /\b(?:no|not|never|without|none|nobody|later|afterwards|next version)\b|n't\b|^(?:no|not|none|never)_|not_in_this_release/i;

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
      return items.length === 0 ? [] : [`You asked for this and it is not in version 1: "${plainWish(decision.value)}" (see ${items.map((item) => item.title).join(", ")}).`];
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
export function keepReviewLater(before: ProductPlan, plan: ProductPlan, facts?: KeptFacts): ProductPlan {
  const put = before.capabilities.filter((item) => item.reason === FOUND_BY_REVIEW);
  if (put.length === 0) return plan;
  const same = (a: ProductCapability, b: ProductCapability): boolean => sameName(a.id, b.id) || sameName(a.title, b.title);
  const capabilities = plan.capabilities.map((item) => (!inVersionOne(item.priority) && put.some((one) => same(one, item)) ? { ...item, reason: FOUND_BY_REVIEW } : item));
  const missing = put.filter((one) => !capabilities.some((item) => same(one, item)) && !(facts?.removed ?? []).some((item) => sameName(item.id, one.id) && facts!.changed.has(item.by)));
  return { ...plan, capabilities: [...capabilities, ...missing] };
}

/** The starter already does these: the app listens on the network and `npm run start` starts it. */
const DEVICES = "(?:(?:other|another) (?:devices?|phones?|computers?)|(?:the )?(?:same (?:wi-?fi|network)|local network))";
const EF_DOES_IT = new RegExp(
  `\\breachable (?:from|on|by|over|to) ${DEVICES}|\\b(?:app|server)\\b (?:is (?:not|never) |)(?:listens?|reachable)\\b(?! \\w+ (?:button|link|page))|` +
    `\\b(?:reach|open)s? (?:the )?(?:running )?(?:app|server) (?:from|on|over) ${DEVICES}|\\b${DEVICES} (?:cannot|can't|can not) (?:reach|open) (?:the )?(?:app|server)\\b|\\bstarts? the (?:running )?(?:app|server)\\b|\\blisten\\w* on ${DEVICES}`,
  "i",
);
const INTERNET = /\binternet\b|\bhost(?:ed|ing)\b|\bfrom anywhere\b|\boutside the (?:wi-?fi|network|shop|home)\b/i;
const TITLE_CHARS = 160;

/** The finding's first sentence, whole. A very long one ends at a comma or a word, never inside one. */
function laterTitle(problem: string): string {
  const said = problem.replace(/\b(?:contract|entity|screen|task|flow|risk|rule):[\w.-]+/gi, "").replace(/\s+/g, " ").trim();
  const first = (/^.*?[.!?](?=\s|$)/.exec(said)?.[0] ?? said).replace(/[.!?]+$/, "");
  if (first.length <= TITLE_CHARS) return first;
  const cut = first.slice(0, TITLE_CHARS);
  const comma = Math.max(cut.lastIndexOf(", "), cut.lastIndexOf("; "));
  return comma > 60 ? cut.slice(0, comma) : `${cut.slice(0, cut.lastIndexOf(" "))} ...`;
}

/** What a walk-through found that version 1 does not cover: it is listed as later, not lost in a note. */
export function addLaterItems(plan: ProductPlan, found: readonly { readonly problem: string; readonly change: string }[]): ProductPlan {
  const provided = (problem: string): boolean => EF_DOES_IT.test(problem) && !INTERNET.test(problem);
  const fresh = found.filter((item) => !provided(item.problem) && !plan.capabilities.some((one) => sameName(one.title, laterTitle(item.problem))));
  if (fresh.length === 0) return plan;
  const capabilities = fresh.map(
    (item): ProductCapability => ({
      id: "", title: laterTitle(item.problem), actor: plan.actors[0]?.name ?? "", story: item.change, priority: "later",
      reason: FOUND_BY_REVIEW, basis: ["proposed"], acceptance: [], failure_cases: [],
    }),
  );
  return settleIds({ ...plan, capabilities: [...plan.capabilities, ...capabilities] }, new Set());
}

/**
 * Who manages, where it runs and which pages the owner wants open stay as they were when a later answer of the model says
 * nothing of them. "removed" with the id "access" takes the open pages back.
 */
export function keepSettings(before: ProductPlan, plan: ProductPlan): ProductPlan {
  const named = before.managed_by?.every((name) => plan.actors.some((actor) => sameName(actor.name, name))) === true;
  const closed = (plan.removed ?? []).some((item) => sameName(item.id, "access"));
  return {
    ...plan,
    ...(plan.managed_by === undefined && named ? { managed_by: before.managed_by, ...(before.nobody_manages ? { nobody_manages: before.nobody_manages } : {}) } : {}),
    ...(plan.runs_on === undefined && before.runs_on !== undefined ? { runs_on: before.runs_on } : {}),
    ...(plan.own_devices === undefined && before.own_devices !== undefined ? { own_devices: before.own_devices } : {}),
    ...(plan.access === undefined && before.access !== undefined && !closed ? { access: before.access } : {}),
  };
}
