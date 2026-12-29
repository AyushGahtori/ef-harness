/** What a change did to the plan, for the person who asked for it: titles in their words, never ids. */
import { inVersionOne } from "./parse.js";
import type { ProductCapability, ProductPlan } from "./types.js";
import { sameName } from "./validate.js";

const SHOWN = 6;

const listed = (items: readonly string[]): string => (items.length <= SHOWN ? items.join("; ") : `${items.slice(0, SHOWN).join("; ")}; and ${String(items.length - SHOWN)} more`);
const ruleName = (text: string): string => {
  const whole = text.trim().replace(/[.!?]+$/, "");
  if (whole.length <= 80) return `the rule "${whole}"`;
  const cut = whole.lastIndexOf(" ", 80);
  return `the rule "${whole.slice(0, cut > 0 ? cut : 80)} ..."`;
};
const saysTheSame = (a: ProductCapability, b: ProductCapability): boolean =>
  JSON.stringify([a.title, a.actor, a.story, a.acceptance, a.failure_cases]) === JSON.stringify([b.title, b.actor, b.story, b.acceptance, b.failure_cases]);

/**
 * At most five lines: New, Changed, Taken out, Stays, and that data is kept when a thing version 1 did is gone. Empty when version 1 is what it was before.
 */
export function planChangeLines(before: ProductPlan, after: ProductPlan): string[] {
  const added: string[] = [];
  const changed: string[] = [];
  const out: string[] = [];
  const stays: string[] = [];
  const matching = (plan: ProductPlan, item: ProductCapability): ProductCapability | undefined =>
    plan.capabilities.find((one) => sameName(one.id, item.id)) ?? plan.capabilities.find((one) => sameName(one.title, item.title));
  for (const item of after.capabilities.filter((one) => inVersionOne(one.priority))) {
    const old = matching(before, item);
    if (old === undefined || !inVersionOne(old.priority)) added.push(item.title);
    else if (saysTheSame(old, item)) stays.push(item.title);
    else changed.push(sameName(old.title, item.title) ? item.title : `${item.title} (was ${old.title})`);
  }
  for (const old of before.capabilities.filter((one) => inVersionOne(one.priority))) {
    const now = matching(after, old);
    if (now === undefined || now.priority === "no") out.push(old.title);
    else if (now.priority === "later") out.push(`${old.title} (now for later)`);
  }
  for (const rule of after.rules.filter((one) => one.by_code !== true)) {
    const old = before.rules.find((one) => sameName(one.id, rule.id));
    if (old === undefined) added.push(ruleName(rule.text));
    else if (old.text !== rule.text) changed.push(ruleName(rule.text));
  }
  for (const old of before.rules.filter((one) => one.by_code !== true)) {
    if (!after.rules.some((one) => sameName(one.id, old.id) || sameName(one.text, old.text))) out.push(ruleName(old.text));
  }
  for (const actor of after.actors) {
    const old = before.actors.find((one) => sameName(one.name, actor.name));
    if (old !== undefined && old.signs_in !== actor.signs_in) changed.push(`the ${actor.name} ${actor.signs_in ? "now signs in" : "no longer signs in"}`);
  }
  if (added.length + changed.length + out.length === 0) return [];
  // Asked at once by whoever takes something out: what becomes of what was typed into it.
  const dataStays = before.capabilities.some((old) => inVersionOne(old.priority) && !after.capabilities.some((now) => (sameName(now.id, old.id) || sameName(now.title, old.title)) && inVersionOne(now.priority)));
  return [
    ["New", added],
    ["Changed", changed],
    ["Taken out", out],
    ["Stays", stays],
  ]
    .flatMap(([label, items]) => ((items as string[]).length === 0 ? [] : [`${label as string}: ${listed(items as string[])}`]))
    .concat(dataStays ? ["Nothing you entered is deleted, also not for what is taken out."] : []);
}
