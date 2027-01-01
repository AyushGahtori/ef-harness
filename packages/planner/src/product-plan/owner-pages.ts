/**
 * Who else reaches the app. When strangers without an account and somebody who manages things use one app, the managing
 * pages ask for a password unless the owner said in so many words that they want none.
 */
import type { ProductActor, ProductPlan } from "./types.js";

const same = (left: string, right: string): boolean => left.trim().toLowerCase() === right.trim().toLowerCase();

const usingActors = (plan: ProductPlan): ProductActor[] => plan.actors.filter((actor) => plan.permissions.some((item) => item.allowed && same(item.actor, actor.name)));

export interface Manager {
  readonly actor: ProductActor;
  /** What they may do to what others entered or what everybody uses. */
  readonly does: readonly string[];
  readonly other: string;
}

const reachesOthers = (plan: ProductPlan, name: string): boolean => plan.permissions.some((item) => item.allowed && same(item.actor, name) && item.reaches === "others");

/** How many things this actor may change that everybody uses; a permission that says no reach counts. */
const changes = (plan: ProductPlan, name: string): number =>
  plan.permissions.filter((item) => item.allowed && same(item.actor, name) && (item.reaches === "shared_change" || item.reaches === undefined)).length;

/** Whether the plan itself says who manages: `managed_by` names only its actors, and is empty only with a reason. */
const saysWhoManages = (plan: ProductPlan): boolean =>
  plan.managed_by !== undefined &&
  plan.managed_by.every((name) => plan.actors.some((actor) => same(actor.name, name))) &&
  (plan.managed_by.length > 0 || (plan.nobody_manages ?? "") !== "");

/**
 * Who manages: the actors of `managed_by`, and whoever reaches what others entered. A plan that still does not say:
 * whoever reaches others; else those it has sign in; else everybody who may change shared things, but for the one who
 * does that least (who only sends something in). Never by a name or a word. An app one person uses has no manager.
 */
export function managers(plan: ProductPlan): Manager[] {
  const using = usingActors(plan);
  // Alone, but reached over a network: whoever else is on it is the stranger.
  if (using.length === 1 && plan.own_devices === true) return [{ actor: using[0]!, does: [], other: "" }];
  if (using.length < 2) return [];
  const others = using.filter((actor) => reachesOthers(plan, actor.name));
  let found: ProductActor[];
  if (saysWhoManages(plan)) found = using.filter((actor) => others.includes(actor) || plan.managed_by!.some((name) => same(name, actor.name)));
  else if (others.length > 0) found = others;
  else if (using.some((actor) => actor.signs_in)) found = using.filter((actor) => actor.signs_in);
  else {
    const changing = using.filter((actor) => changes(plan, actor.name) > 0);
    const most = Math.max(0, ...changing.map((actor) => changes(plan, actor.name)));
    const least = Math.min(...changing.map((actor) => changes(plan, actor.name)));
    found = changing.filter((actor) => least === most || changes(plan, actor.name) > least);
  }
  return found.map((actor) => ({
    actor,
    does: plan.permissions.filter((item) => item.allowed && same(item.actor, actor.name) && item.reaches !== "own" && item.reaches !== "shared_view").map((item) => `${item.action} ${item.object}`),
    other: using.find((one) => one !== actor)!.name,
  }));
}

/** What EF decided where the plan did not say, told to the owner. */
function withDecision(plan: ProductPlan, locked: readonly string[]): ProductPlan {
  const open = usingActors(plan).map((actor) => actor.name).filter((name) => !locked.includes(name));
  const names = (list: readonly string[]): string => list.map((name) => `the ${name}`).join(" and ");
  const text =
    locked.length === 0
      ? "EF could not tell who manages this app, so no page asks for a password."
      : `EF decided that the pages of ${names(locked)} ask for a password${open.length > 0 ? ` and those of ${names(open)} do not` : ""}.`;
  if (plan.assumptions.some((item) => item.text === text)) return plan;
  return { ...plan, assumptions: [...plan.assumptions, { text, why: "The plan did not say who manages, so EF went by what each may do", if_wrong: "Say whose pages need a password", by_code: true }] };
}

/** Where a sentence ends in any script: after "." "!" "?" and a space, or right after a mark that needs none. */
const SENTENCE_END = /(?<=[.!?])\s+|(?<=[。！？｡।॥؟۔])\s*|\n+/u;

export const sentencesOf = (text: string): string[] => text.split(SENTENCE_END).map((part) => part.trim()).filter((part) => part !== "");

/** Marks a copy of a sentence may drop or add: quotation marks, and what stands at either end. */
const QUOTE_MARKS = /["“”„‟«»‹›「」『』]/gu;
const EDGES = /^[\s'.,;:!?。、！？｡।॥؟۔،¿¡]+|[\s'.,;:!?。、！？｡।॥؟۔،]+$/gu;

/** The same characters however they were typed: composed or not, full or half width, without direction marks. */
const plainQuote = (text: string): string =>
  text.normalize("NFKC").toLowerCase().replace(/[‘’]/g, "'").replace(QUOTE_MARKS, "").replace(/[\u200b\u200e\u200f\u061c\u2066-\u2069\ufeff]/g, "").replace(/\s+/g, " ").replace(EDGES, "");

/** The owner's sentence that holds the quote word for word; undefined when they never wrote it. */
export function quotedSentence(quote: string, said: readonly string[]): string | undefined {
  const wanted = plainQuote(quote);
  if (wanted === "") return undefined;
  return said.flatMap(sentencesOf).find((sentence) => plainQuote(sentence).includes(wanted));
}

const entriesFor = (plan: ProductPlan, actor: string, said: readonly string[]) =>
  (plan.access ?? []).filter((entry) => (same(entry.actor, actor) || same(entry.actor, "all")) && quotedSentence(entry.open_by, said) !== undefined);

/**
 * Whether the owner left this actor's pages open: the plan quotes their words, the quote stands in their own messages,
 * and the second question about that sentence said it means so. Anything else: a password.
 */
export function leftOpen(plan: ProductPlan, actor: string, said: readonly string[]): boolean {
  return entriesFor(plan, actor, said).some((entry) => entry.confirmed === true);
}

const slugOf = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24) || "manager";
const SAYS_OPEN = /\b(?:no|without) (?:sign[ -]?in|log[ -]?in|password)|\bneed(?:s)? no (?:sign[ -]?in|password)/i;

/**
 * What the newest plan says in `runs_on`; only without it the deployment answer's option. Unsaid is this computer.
 */
export function hosted(plan: ProductPlan, said: readonly string[]): boolean {
  if (plan.runs_on !== undefined) return plan.runs_on !== "local_machine";
  const options = said.map((value) => value.trim());
  if (options.includes("local_machine")) return false;
  return options.some((value) => value === "managed_host" || value === "own_servers");
}

const passwordRule = (name: string): string => `The pages of the ${name} ask for a password first: without it nothing on them is shown or changed. The ${name} chooses it when the app is first set up.`;
const setupCodeRule = (name: string): string => `The first password of the ${name} is accepted only together with the setup code the server prints in its log when it starts; the server makes and checks that code, and the setup page asks for it and says to look in the server's log.`;
const firstPasswordRule = (name: string): string => `The first password of the ${name} is accepted from the computer the app runs on and from nowhere else (checked with fromThisComputer); the page says so and tells them to open it there.`;

/** Every wording EF ever stored, for plans written before rules carried the mark. */
const storedWordings = (name: string): string[] => [
  passwordRule(name),
  setupCodeRule(name),
  firstPasswordRule(name),
  `The first password of the ${name} is accepted only together with the setup code the server prints in its log when it first starts; the setup page asks for it and says where to find it.`,
  `The first password of the ${name} is accepted only together with the setup code the server prints in its log, checked with isSetupCode (src/http/router.ts); the setup page asks for it and says to look in the server's log.`,
];

/** A stored plan with the mark on the rules that are word for word EF's. The id alone never says so. */
export function markCodeRules(plan: ProductPlan): ProductPlan {
  const written = new Set((plan.actors ?? []).flatMap((actor) => storedWordings(actor.name)));
  return { ...plan, rules: (plan.rules ?? []).map((rule) => (rule.by_code !== true && written.has(rule.text) ? { ...rule, by_code: true } : rule)) };
}

/** A password rule `protectManagers` wrote. */
export const isPasswordRule = (rule: { readonly by_code?: boolean }): boolean => rule.by_code === true;

/** The plan without anything EF wrote into it. */
export const withoutCodeWritten = (plan: ProductPlan): ProductPlan => ({
  ...plan,
  rules: plan.rules.filter((rule) => !isPasswordRule(rule)),
  assumptions: plan.assumptions.filter((item) => item.by_code !== true),
});

/**
 * The plan with the managing pages protected, and the owner told so. For a plan the model left open after being told:
 * the rule and the assumption are what the design and the owner see. What EF wrote before is written again from what
 * the plan says now.
 */
export function protectManagers(plan: ProductPlan, said: readonly string[], answers: readonly string[] = said): ProductPlan {
  let next = withoutCodeWritten(plan);
  const found = managers(next);
  const words = [...said, ...answers];
  const locked = found.filter((item) => !leftOpen(next, item.actor.name, words));
  const tell = (text: string, why: string, ifWrong: string): void => {
    if (!next.assumptions.some((item) => item.text === text)) next = { ...next, assumptions: [...next.assumptions, { text, why, if_wrong: ifWrong, by_code: true }] };
  };
  for (const { actor } of found.filter((item) => !locked.includes(item))) {
    const quote = entriesFor(next, actor.name, words).find((entry) => entry.confirmed === true)!.open_by;
    tell(`The pages of the ${actor.name} are open without a password, because you said: "${quote}"`, "You asked for it", "Say that these pages need a password");
  }
  for (const item of locked) {
    const { actor } = item;
    const add = (id: string, text: string): void => {
      if (next.rules.some((rule) => isPasswordRule(rule) && rule.text === text)) return;
      // A rule of the owner's with this id stays; EF's gets one of its own.
      const own = next.rules.some((rule) => same(rule.id, id)) ? `${id}-by-ef` : id;
      next = { ...next, rules: [...next.rules, { id: own, text, basis: ["proposed"], by_code: true }] };
    };
    // A rule of an earlier round stands for as long as the pages are locked, whoever set signs_in since.
    const mine = plan.rules.some((rule) => isPasswordRule(rule) && rule.text === passwordRule(actor.name));
    if (!actor.signs_in || mine) {
      next = { ...next, actors: next.actors.map((item) => (item.name === actor.name ? { ...item, signs_in: true } : item)) };
      add(`RULE-${slugOf(actor.name)}-password`, passwordRule(actor.name));
    }
    // Where the network reaches the app, the first visitor could otherwise choose the password before the owner does.
    if (usedByOthers(next)) {
      if (hosted(next, answers)) add(`RULE-${slugOf(actor.name)}-setup-code`, setupCodeRule(actor.name));
      else add(`RULE-${slugOf(actor.name)}-first-password`, firstPasswordRule(actor.name));
    }
    const refused = entriesFor(next, actor.name, words)[0];
    next = { ...next, assumptions: next.assumptions.filter((item) => !SAYS_OPEN.test(item.text) || !item.text.toLowerCase().includes(actor.name.toLowerCase())) };
    if (refused) {
      tell(
        `The pages of the ${actor.name} are protected by a password, although you wrote "${quotedSentence(refused.open_by, words)!}"`,
        "EF was not sure that this means these pages are open to anyone",
        `Say that anyone may open the pages of the ${actor.name} without a password`,
      );
    } else tell(`The pages of the ${actor.name} are protected by a password.`, item.other === "" ? "It can be opened from other devices on the same Wi-Fi" : "Others use the same app, and you did not say to leave it open", "Say that you want no password, and anyone who can reach the app can see and change what is there");
  }
  return !saysWhoManages(next) && usingActors(next).length > 1 ? withDecision(next, locked.map((item) => item.actor.name)) : next;
}

/** Whether it has to be reachable from other devices: more than one kind of person uses it, or one with a phone too. */
export function usedByOthers(plan: ProductPlan): boolean {
  return usingActors(plan).length > 1 || plan.own_devices === true;
}

const ONE_MACHINE = /\b(?:loopback|localhost|127\.0\.0\.1)\b|\bonly\b[^.]{0,30}\b(?:on|from) (?:this|that|the(?: owner's)?) (?:one )?computer\b/i;

/** A line of the plan that would shut others out of an app they are meant to use. */
export const shutsOthersOut = (text: string): boolean => ONE_MACHINE.test(text);

const OTHER_DEVICE = /\b(?:on|over|from|in|through)\b[^.]{0,30}(?:\bwi-?fi\b|\b(?:local|same|home|shop) network\b)|\bon (?:the|their|his|her|your) (?:[a-z]+(?:'s)? )?(?:phone|tablet|smartphone)\b/i;

/** A line of a plan for one person at one computer that has them open it somewhere else. */
export const opensElsewhere = (text: string): boolean => text.split(/[;.!?]\s*/).some((part) => OTHER_DEVICE.test(part) && !/\b(?:no|not|never|cannot|nobody|only (?:the|this) computer)\b/i.test(part));

/** Who can open an app that runs on the owner's computer, in the owner's words. */
export function reachLine(plan: ProductPlan): string {
  const start = "To use it, run \"npm run start\" in the app's folder.";
  return usedByOthers(plan)
    ? `${start} Anyone on the same Wi-Fi as that computer can open it, at the address printed as Network; only the built pages and /api are sent to them. From the internet nobody can: for that it has to be put on a hosting service. EF's Preview shows it on this computer only.`
    : `${start} Only the computer it runs on can open it. If you want to use it on your phone too, say so: then it can be opened on your Wi-Fi and asks for a password.`;
}
