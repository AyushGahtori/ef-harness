/**
 * A plan made again after a change is written anew by the model: it rewords, drops and adds things the change has
 * nothing to do with. What the change concerns is what names it (or a changed answer) as its reason. Everything else is
 * the plan before, letter by letter.
 */
import type { ProductCapability, ProductPermission, ProductPlan } from "./types.js";
import { sameName } from "./validate.js";

export interface ChangeFacts {
  /** Ids of the answers and changes that are new or say something else since the plan before. */
  readonly changed: ReadonlySet<string>;
  /** Ids of every answer and change there is now. */
  readonly known: ReadonlySet<string>;
  /** What the new answers and changes say. */
  readonly words: readonly string[];
}

type Cited = { readonly basis: readonly string[] };

const wordsOf = (value: string): Set<string> => new Set(value.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 3).map((word) => word.replace(/s$/, "")));
const shared = (a: string, b: string): number => {
  const other = wordsOf(b);
  return [...wordsOf(a)].filter((word) => other.has(word)).length;
};
const alike = (a: string, b: string): boolean => shared(a, b) * 2 > Math.min(wordsOf(a).size, wordsOf(b).size);

/** Whether the model tied anything at all to the change. When it did not, its answer cannot be told apart by this. */
export function namesTheChange(plan: ProductPlan, changed: ReadonlySet<string>): boolean {
  const cites = (items: readonly Cited[]): boolean => items.some((item) => item.basis.some((id) => changed.has(id)));
  return (
    changed.size === 0 ||
    cites(plan.capabilities) ||
    cites(plan.rules) ||
    cites(plan.permissions) ||
    cites(plan.lifecycles) ||
    plan.settled_conflicts.some((item) => item.inputs.some((id) => changed.has(id))) ||
    (plan.removed ?? []).some((item) => changed.has(item.by))
  );
}

const permissionKey = (item: ProductPermission): string => [item.actor, item.action, item.object].map((part) => part.trim().toLowerCase()).join("|");

/**
 * `plan` with everything the change does not concern as it was in `before`, in the earlier order; new things come last.
 * A new thing that names no change is left out: it is the model's own, or one taken out earlier and written back.
 * `byCode` says which new capabilities EF added itself.
 */
export function keepUnconcerned(before: ProductPlan, plan: ProductPlan, facts: ChangeFacts, byCode: (item: ProductCapability) => boolean = () => false): ProductPlan {
  if (facts.changed.size === 0 || !namesTheChange(plan, facts.changed)) return plan;
  const named = (basis: readonly string[]): boolean => basis.some((id) => facts.changed.has(id));
  // The answer it rested on is gone or says something else now.
  const stale = (basis: readonly string[]): boolean => basis.some((id) => id !== "proposed" && (!facts.known.has(id) || facts.changed.has(id)));
  const takenOut = (id: string): boolean => (plan.removed ?? []).some((item) => facts.changed.has(item.by) && sameName(item.id.split(":")[0]!.trim(), id));
  const concerned = new Set<string>();

  function merge<T extends Cited>(old: readonly T[], now: readonly T[], key: (item: T) => string, out: (item: T) => boolean, extra: (item: T) => boolean = () => false, removes: (item: T) => boolean = () => false): T[] {
    const newer = new Map(now.map((item) => [key(item), item]));
    const kept = old.flatMap((item) => {
      const next = newer.get(key(item));
      newer.delete(key(item));
      const touched = stale(item.basis) || (next !== undefined && named(next.basis)) || out(item);
      if (!touched) return [item];
      concerned.add(key(item));
      // Taken out by the change: the model cannot write it back in the same breath without saying why.
      return next === undefined || (out(item) && !named(next.basis) && removes(item)) ? [] : [next];
    });
    return [...kept, ...[...newer.values()].filter((item) => named(item.basis) || extra(item))];
  }

  const whole = (id: string): boolean => (plan.removed ?? []).some((item) => facts.changed.has(item.by) && sameName(item.id, id));
  const capabilities = merge(before.capabilities, plan.capabilities, (item) => item.id.toLowerCase(), (item) => takenOut(item.id), byCode, (item) => whole(item.id));
  const touchedCapability = (id: string): boolean => concerned.has(id.toLowerCase()) || capabilities.some((item) => sameName(item.id, id) && named(item.basis));
  const permissions = merge(before.permissions, plan.permissions, permissionKey, (item) => item.capability.some(touchedCapability), (item) => item.capability.some(touchedCapability));
  const lifecycles = merge(before.lifecycles, plan.lifecycles, (item) => item.thing.toLowerCase(), (item) => takenOut(item.thing));
  const rules = merge(before.rules, plan.rules, (item) => item.id.toLowerCase(), (item) => takenOut(item.id), (item) => item.by_code === true, (item) => whole(item.id));

  // Who the change concerns, as a person: by what they may do or move now that they could not, or the other way round.
  const people = new Set(
    [
      ...[...before.capabilities, ...capabilities].filter((item) => touchedCapability(item.id)).map((item) => item.actor),
      ...[...before.permissions, ...permissions].filter((item) => named(item.basis) || item.capability.some(touchedCapability)).map((item) => item.actor),
    ].map((name) => name.toLowerCase()),
  );
  const actors = [
    // What they want is as it was; only whether they sign in can turn with a change.
    ...before.actors.map((item) => {
      const next = people.has(item.name.toLowerCase()) ? plan.actors.find((one) => sameName(one.name, item.name)) : undefined;
      return next === undefined || next.signs_in === item.signs_in ? item : { ...item, signs_in: next.signs_in };
    }),
    ...plan.actors.filter((item) => people.has(item.name.toLowerCase()) && !before.actors.some((one) => sameName(one.name, item.name))),
  ];

  // An assumption has no reason of its own: it goes only when the change speaks of what it says.
  const spoken = (text: string): boolean => facts.words.some((words) => shared(text, words) > 0);
  const kept = before.assumptions.filter((item) => plan.assumptions.some((one) => sameName(one.text, item.text)) || !(spoken(item.text) || (item.offers !== undefined && touchedCapability(item.offers))));
  const fresh = plan.assumptions.filter((item) => !before.assumptions.some((one) => sameName(one.text, item.text) || (kept.includes(one) && alike(one.text, item.text))));

  return {
    ...plan,
    problem: before.problem,
    success: before.success,
    patterns: before.patterns,
    actors,
    capabilities,
    permissions,
    lifecycles,
    rules,
    assumptions: [...kept, ...fresh],
    settled_conflicts: [...before.settled_conflicts, ...plan.settled_conflicts.filter((item) => item.inputs.some((id) => facts.changed.has(id)))],
  };
}
