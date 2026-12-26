/** The checks of section 3. Every message says what to change and where, so one repair round can do it. */
import { hosted, leftOpen, managers, opensElsewhere, shutsOthersOut, usedByOthers } from "./owner-pages.js";
import { unnamedValues, unsettable } from "./owner-values.js";
import { inVersionOne } from "./parse.js";
import type { ProductDecision, ProductPlan } from "./types.js";

export interface ProductPlanFacts {
  readonly decisions: readonly ProductDecision[];
  /** `no_payments`, `no_messaging`, `no_paid_services`: what the owner ruled out. */
  readonly exclusions: readonly string[];
  /** The owner's own words; only they can leave the managing pages open. */
  readonly ownerWords?: string;
}

const MATRIX_TEXT = /\bALL |\bM\d\d\b|\bea\//;
const SIGN_IN = /\b(?:sign(?:s|ed|ing)?[ -]?(?:in|up)|log(?:s|ged|ging)?[ -]?in|login|password|register(?:s|ed|ing)?|create (?:an )?account)\b/i;
/** A part of a sentence that says something is not needed or not done. */
export const DENIED = /\b(?:no|not|never|without|nobody|cannot)\b[^,.;:]*|\bkein[^,.;:]*|\bohne\b[^,.;:]*/gi;
export const PLATFORM_WORDS = /\b(?:platform|compliance|infrastructure)\b/i;
export const EXCLUDED: Readonly<Record<string, RegExp>> = {
  no_payments: /\b(?:online payments?|pay(?:s|ing)? (?:online|by card|in the app)|card payments?|checkout with|billing|subscriptions?|stripe|paypal)\b/i,
  no_paid_services: /\b(?:stripe|paypal|twilio|paid service)\b/i,
  no_messaging: /\b(?:e-?mails? (?:notifications?|confirmations?|reminders?)|(?:send|sends|receives?|gets?) (?:an? )?(?:e-?mail|sms|text message)|sms|push notifications?)\b/i,
};
export const CAPABILITY_ID = /^CAP-[A-Za-z0-9-]{1,40}$/;
export const RULE_ID = /^RULE-[A-Za-z0-9-]{1,40}$/;

export const sameName = (left: string, right: string): boolean => left.trim().toLowerCase() === right.trim().toLowerCase();
const asksToSignIn = (value: string): boolean => SIGN_IN.test(value.replace(DENIED, " "));

export function validateProductPlan(plan: ProductPlan, facts: ProductPlanFacts): string[] {
  const problems: string[] = [];
  const say = (message: string): void => {
    problems.push(message);
  };
  checkTexts(plan, say);
  checkIds(plan, say);
  checkBasis(plan, facts, say);
  checkCapabilities(plan, facts, say);
  checkPeople(plan, say);
  checkOpenPages(plan, facts, say);
  checkPromises(plan, say);
  for (const message of [...unsettable(plan, facts.ownerWords ?? ""), ...unnamedValues(plan)]) say(message);
  if (usedByOthers(plan)) {
    for (const line of [...plan.rules.map((rule) => [`rule ${rule.id}`, rule.text]), ...plan.assumptions.map((item, i) => [`assumptions[${String(i)}]`, item.text])]) {
      if (shutsOthersOut(line[1]!)) say(`${line[0]!}: "${line[1]!.slice(0, 100)}" shuts out the others who use the app. Where it runs is not who reaches it: they open it from their own devices on the same network. Change or remove it.`);
    }
  }
  else if (!hosted(plan, facts.decisions.map((item) => item.value))) {
    const lines = [...plan.rules.map((rule) => [`rule ${rule.id}`, rule.text]), ...plan.assumptions.map((item, i) => [`assumptions[${String(i)}]`, item.text]), ...plan.capabilities.filter((item) => item.priority === "must" || item.priority === "should").map((item) => [`capability ${item.id}`, item.story])];
    for (const line of lines) {
      if (opensElsewhere(line[1]!)) say(`${line[0]!}: "${line[1]!.slice(0, 100)}" says the app is opened from another device, but as planned only the computer it runs on can open it. When the owner needs it on a phone or a second device set "own_devices": true, otherwise write it so that it is true for that one computer.`);
    }
  }
  checkLifecycles(plan, say);
  checkNames(plan, say);
  const leftOut = plan.capabilities.filter((item) => item.priority === "later" || item.priority === "no");
  if (!leftOut.some((item) => item.priority === "later") && plan.nothing_left_out === "") {
    say('capabilities: nothing is "later". Add the two to five most useful next steps as capabilities with priority "later", each with a "reason": why it can wait and what would make it worth doing. Ruled out ("no") items do not count. If there truly is none, add the key "nothing_left_out" saying why.');
  }
  for (const item of leftOut) if (item.reason === "") say(`capability ${item.id}: add "reason", why it is "${item.priority}".`);
  return [...new Set(problems)];
}

/** Check 7: texts are there, and none is copied from the generated matrix. */
function checkTexts(plan: ProductPlan, say: (message: string) => void): void {
  const need = (where: string, value: string): void => {
    if (value === "") say(`${where} is empty: write it.`);
  };
  need("problem", plan.problem);
  need("success", plan.success);
  plan.actors.forEach((item, i) => {
    need(`actors[${String(i)}].name`, item.name);
    need(`actors[${String(i)}].wants`, item.wants);
  });
  plan.patterns.forEach((item, i) => {
    need(`patterns[${String(i)}].pattern`, item.pattern);
    need(`patterns[${String(i)}].reason`, item.reason);
  });
  for (const item of plan.capabilities) {
    need(`capability ${item.id}: title`, item.title);
    need(`capability ${item.id}: story`, item.story);
  }
  plan.permissions.forEach((item, i) => {
    need(`permissions[${String(i)}].action`, item.action);
    need(`permissions[${String(i)}].object`, item.object);
  });
  for (const item of plan.rules) need(`rule ${item.id}: text`, item.text);
  plan.settled_conflicts.forEach((item, i) => need(`settled_conflicts[${String(i)}].reason`, item.reason));
  plan.assumptions.forEach((item, i) => {
    need(`assumptions[${String(i)}].text`, item.text);
    need(`assumptions[${String(i)}].if_wrong`, item.if_wrong);
  });
  const walk = (value: unknown, where: string): void => {
    if (typeof value === "string") {
      if (MATRIX_TEXT.test(value)) say(`${where}: "${value.slice(0, 80)}" is machine text. Say it in plain words.`);
    } else if (value !== null && typeof value === "object") {
      for (const [key, child] of Object.entries(value)) walk(child, where === "" ? key : `${where}.${key}`);
    }
  };
  walk(plan, "");
}

function checkIds(plan: ProductPlan, say: (message: string) => void): void {
  const seen = new Set<string>();
  const check = (id: string, shape: RegExp, example: string): void => {
    if (!shape.test(id)) say(`id "${id}" must look like ${example}: letters, digits and dashes, at most 44 characters.`);
    if (seen.has(id.toLowerCase())) say(`id "${id}" is used twice: give each its own.`);
    seen.add(id.toLowerCase());
  };
  for (const item of plan.capabilities) check(item.id, CAPABILITY_ID, "CAP-borrow-tool");
  for (const item of plan.rules) check(item.id, RULE_ID, "RULE-one-week");
  const names = plan.actors.map((actor) => actor.name.toLowerCase());
  if (new Set(names).size !== names.length) say("actors: two have the same name. Join them or rename one.");
}

/** Check 1, and that every cited answer exists. */
function checkBasis(plan: ProductPlan, facts: ProductPlanFacts, say: (message: string) => void): void {
  const byId = new Map(facts.decisions.map((item) => [item.id, item]));
  const cited = new Set<string>();
  const cite = (where: string, basis: readonly string[]): void => {
    for (const id of basis) {
      if (id !== "proposed" && !byId.has(id)) say(`${where}: basis "${id}" is not a decision id. Use ids from the decisions list, or "proposed".`);
      cited.add(id);
    }
  };
  for (const item of plan.capabilities) cite(`capability ${item.id}`, item.basis);
  for (const item of plan.rules) cite(`rule ${item.id}`, item.basis);
  plan.permissions.forEach((item, i) => cite(`permissions[${String(i)}]`, item.basis));
  plan.lifecycles.forEach((item) => cite(`lifecycle ${item.thing}`, item.basis));
  for (const conflict of plan.settled_conflicts) {
    cite("settled_conflicts", [...conflict.inputs, conflict.winner].filter((id) => id !== ""));
    const winner = byId.get(conflict.winner);
    const lost = conflict.inputs.filter((id) => id !== conflict.winner).map((id) => byId.get(id));
    if (winner && winner.basis !== "explicit" && lost.some((item) => item?.basis === "explicit")) {
      say(`settled_conflicts: ${conflict.winner} is not the owner's explicit answer, so it cannot win over one. Make the explicit answer the winner.`);
    }
  }
  // A change that takes something out is answered by saying so.
  for (const item of plan.removed ?? []) cited.add(item.by);
  for (const decision of facts.decisions) {
    if (decision.basis === "explicit" && !cited.has(decision.id)) {
      say(`Decision ${decision.id} ("${decision.value.slice(0, 120)}") is the owner's and nothing cites it. Add "${decision.id}" to the basis of the capability, rule, permission or lifecycle it decides (something ruled out is a capability with priority "no"), or name it in settled_conflicts.`);
    }
  }
}

/** Checks 2, 4 and the last part of 6. */
function checkCapabilities(plan: ProductPlan, facts: ProductPlanFacts, say: (message: string) => void): void {
  if (!plan.capabilities.some((item) => item.priority === "must")) say('capabilities: none is "must". Name what version 1 cannot do without.');
  for (const item of plan.capabilities) {
    const where = `capability ${item.id}`;
    if (!["must", "should", "later", "no"].includes(item.priority)) say(`${where}: priority must be "must", "should", "later" or "no".`);
    if (!inVersionOne(item.priority)) continue;
    if (item.priority === "must") {
      if (item.acceptance.length < 2) say(`${where}: a "must" needs at least two acceptance cases (given, when, then).`);
      if (item.failure_cases.length < 1) say(`${where}: a "must" needs at least one failure case (goes_wrong, sees).`);
    }
    if (item.acceptance.some((one) => one.when === "" || one.then === "")) say(`${where}: every acceptance case needs "when" and "then" (what the person sees).`);
    if (item.failure_cases.some((one) => one.goes_wrong === "" || one.sees === "")) say(`${where}: every failure case needs "goes_wrong" and "sees" (what the person sees).`);
    if (PLATFORM_WORDS.test(`${item.id} ${item.title}`)) say(`${where}: "${item.title}" is not something a person does. Remove it, or say what a person can do with it.`);
    const said = `${item.title}. ${item.story}`.replace(DENIED, " ");
    for (const exclusion of facts.exclusions) {
      if (EXCLUDED[exclusion]?.test(said)) say(`${where}: the owner ruled this out (${exclusion.replaceAll("_", " ")}). Set its priority to "no" or change it.`);
    }
  }
}

/** Check 3. */
function checkPeople(plan: ProductPlan, say: (message: string) => void): void {
  if (plan.actors.length === 0) say("actors: name the people who use the app.");
  const actor = (name: string) => plan.actors.find((item) => sameName(item.name, name));
  for (const item of plan.capabilities) {
    if (!actor(item.actor)) say(`capability ${item.id}: actor "${item.actor}" is not in actors. Use one of them or add it.`);
    else if (inVersionOne(item.priority) && !plan.permissions.some((one) => one.allowed && sameName(one.actor, item.actor) && one.capability.some((id) => sameName(id, item.id)))) {
      say(`capability ${item.id}: no permission lets the ${item.actor} do it. Add "capability": "${item.id}" to the permissions entry of the ${item.actor} that allows it, or add one with allowed true.`);
    }
  }
  const known = new Set(plan.capabilities.map((item) => item.id.toLowerCase()));
  plan.permissions.forEach((item, i) => {
    for (const id of item.capability.filter((one) => !known.has(one.toLowerCase()))) say(`permissions[${String(i)}]: "capability" names "${id}", which is not a capability id.`);
  });
  plan.permissions.forEach((item, i) => {
    if (!actor(item.actor)) say(`permissions[${String(i)}]: actor "${item.actor}" is not in actors.`);
  });
  for (const person of plan.actors.filter((item) => !item.signs_in && item.name !== "")) {
    const never = `the ${person.name} has no account (signs_in false), so`;
    plan.permissions.forEach((item, i) => {
      if (sameName(item.actor, person.name) && item.allowed && asksToSignIn(`${item.action} ${item.object}`)) {
        say(`permissions[${String(i)}]: ${never} no permission may ask them to sign in.`);
      }
    });
    for (const item of plan.capabilities.filter((one) => sameName(one.actor, person.name) && inVersionOne(one.priority))) {
      if (item.acceptance.some((one) => asksToSignIn(`${one.given}. ${one.when}. ${one.then}`))) {
        say(`capability ${item.id}: ${never} no acceptance case may ask them to sign in.`);
      }
    }
    for (const rule of plan.rules) {
      if (rule.text.toLowerCase().includes(person.name.toLowerCase()) && asksToSignIn(rule.text)) {
        say(`rule ${rule.id}: ${never} no rule may ask them to sign in.`);
      }
    }
  }
}

/** What the owner's explicit answers and messages say, for the rule about open managing pages. */
export const ownerSaid = (facts: ProductPlanFacts): string[] => [facts.ownerWords ?? "", ...facts.decisions.filter((item) => item.basis === "explicit").map((item) => item.value)];

/** A manager beside others in one app: their pages are not left open unless the owner's own words say so. */
function checkOpenPages(plan: ProductPlan, facts: ProductPlanFacts, say: (message: string) => void): void {
  if (plan.actors.length > 1 && usedByOthers(plan)) {
    plan.permissions.forEach((item, i) => {
      if (item.allowed && item.reaches === undefined) say(`permissions[${String(i)}]: add "reaches": "own" (only what this actor entered), "others" (what another actor entered), "shared_view" (only looks at what everybody uses) or "shared_change" (changes it).`);
    });
  }
  if (plan.actors.length > 1) checkManagedBy(plan, say);
  for (const { actor, does, other } of managers(plan).filter((item) => !item.actor.signs_in && !leftOpen(plan, item.actor.name, ownerSaid(facts)))) {
    const others = other === "" ? "\"own_devices\" is true, so anyone on the same Wi-Fi could open the app and change everything." : `the ${actor.name} may ${does.slice(0, 3).join(", ") || "manage things"}, in the same app as the ${other}, so anyone who opens those pages could do it too.`;
    say(`actors: ${others} Set "signs_in": true for the ${actor.name}, add to one of their capabilities an acceptance case where somebody without the password sees the sign-in instead, and add to "assumptions" that the pages are protected by a password. Only the owner's own words leave them open: "access": [{"actor": "${actor.name}", "open_by": "their exact words"}].`);
  }
}

/** `managed_by` is there, names actors of the plan, and leaves out nobody who reaches what others entered. */
function checkManagedBy(plan: ProductPlan, say: (message: string) => void): void {
  if (plan.managed_by === undefined) {
    say('managed_by: add "managed_by", the names of the actors who manage what others use or entered. If really nobody does, give an empty list and say why in "nobody_manages".');
    return;
  }
  for (const name of plan.managed_by) if (!plan.actors.some((actor) => sameName(actor.name, name))) say(`managed_by: "${name}" is not in actors. Use the names of actors.`);
  if (plan.managed_by.length === 0 && (plan.nobody_manages ?? "") === "") say('managed_by is empty: say why in "nobody_manages", or name who manages.');
  for (const actor of plan.actors) {
    if (!plan.managed_by.some((name) => sameName(name, actor.name)) && plan.permissions.some((item) => item.allowed && item.reaches === "others" && sameName(item.actor, actor.name))) {
      say(`managed_by: the ${actor.name} has a permission that reaches "others", so add "${actor.name}" to managed_by, or correct that "reaches".`);
    }
  }
}

/** An assumption may offer the owner only what version 1 has. */
const offersMissing = (plan: ProductPlan, item: ProductPlan["assumptions"][number]): boolean =>
  item.offers !== undefined && !plan.capabilities.some((one) => inVersionOne(one.priority) && sameName(one.id, item.offers!));

function checkPromises(plan: ProductPlan, say: (message: string) => void): void {
  plan.assumptions.forEach((item, i) => {
    if (offersMissing(plan, item)) say(`assumptions[${String(i)}]: "offers" names "${item.offers!}", which version 1 does not have. Say only what happens (the owner can ask EF to change it), or add the capability.`);
  });
}

/** For a model that will not take such an offer back: the owner is told to ask EF instead. Nothing is taken out. */
export function withoutEmptyPromises(plan: ProductPlan): ProductPlan {
  if (!plan.assumptions.some((item) => offersMissing(plan, item))) return plan;
  return { ...plan, assumptions: plan.assumptions.map((item) => (offersMissing(plan, item) ? { text: item.text, why: item.why, if_wrong: "Ask EF to change it" } : item)) };
}

/**
 * Two places with different access need different names. Only the sure case: a capability's story has its actor use
 * the very words a permission forbids that actor. Short words ("an account") are not names of places.
 */
function checkNames(plan: ProductPlan, say: (message: string) => void): void {
  for (const permission of plan.permissions.filter((item) => !item.allowed)) {
    const places = permission.object.toLowerCase().split(/\s+(?:or|and)\s+|\s*,\s*/).filter((part) => part.split(/\s+/).length >= 3);
    for (const item of plan.capabilities.filter((one) => inVersionOne(one.priority) && sameName(one.actor, permission.actor))) {
      const story = item.story.replace(DENIED, " ").toLowerCase();
      for (const place of places.filter((part) => story.includes(part))) {
        say(`permissions: the ${permission.actor} may not ${permission.action} "${place}", but capability ${item.id} has the ${permission.actor} use it. Give every screen its own name and use it everywhere: two places with different access never share a name.`);
      }
    }
  }
}

/** Check 5. */
function checkLifecycles(plan: ProductPlan, say: (message: string) => void): void {
  for (const life of plan.lifecycles) {
    const where = `lifecycle ${life.thing}`;
    const states = new Set(life.states);
    if (life.thing === "" || states.size === 0) {
      say(`${where}: it needs "thing" and "states".`);
      continue;
    }
    for (const move of life.moves) {
      for (const state of [move.from, move.to]) if (!states.has(state)) say(`${where}: a move uses the unknown state "${state}". Add it to states or fix the move.`);
      if (move.actor !== "system" && !plan.actors.some((item) => sameName(item.name, move.actor))) {
        say(`${where}: move ${move.from} to ${move.to} has actor "${move.actor}", which is not in actors (or "system").`);
      }
    }
    const reached = new Set([life.states[0]!]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const move of life.moves) {
        if (reached.has(move.from) && !reached.has(move.to)) {
          reached.add(move.to);
          grew = true;
        }
      }
    }
    for (const state of states) {
      if (!reached.has(state)) say(`${where}: state "${state}" cannot be reached from "${life.states[0]!}" (the first state is the start). Add a move to it or remove it.`);
    }
  }
}
