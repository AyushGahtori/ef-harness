/**
 * Who else reaches the app. When strangers without an account and somebody who manages things use one app, the managing
 * pages ask for a password unless the owner said in so many words that they want none.
 */
import type { ProductActor, ProductPermission, ProductPlan } from "./types.js";

const same = (left: string, right: string): boolean => left.trim().toLowerCase() === right.trim().toLowerCase();

const usingActors = (plan: ProductPlan): ProductActor[] => plan.actors.filter((actor) => plan.permissions.some((item) => item.allowed && same(item.actor, actor.name)));

export interface Manager {
  readonly actor: ProductActor;
  /** What they may do to what others entered or what everybody uses. */
  readonly does: readonly string[];
  readonly other: string;
}

const thing = (text: string): string => text.toLowerCase().replace(/\b(?:a|an|the)\b/g, " ").replace(/s\b/g, "").replace(/\s+/g, " ").trim();

/**
 * For permissions that do not say what they reach: does this actor do something another is refused, or move a thing
 * along that another one starts (moves it more often than somebody else who has to do with it)?
 */
function managesByStructure(plan: ProductPlan, actor: ProductActor): boolean {
  const mine = plan.permissions.filter((item) => item.allowed && same(item.actor, actor.name) && item.reaches === undefined);
  if (mine.length === 0) return false;
  const others = plan.permissions.filter((item) => !same(item.actor, actor.name));
  if (others.some((no) => !no.allowed && mine.some((yes) => thing(yes.action) === thing(no.action) || thing(yes.object) === thing(no.object)))) return true;
  return plan.lifecycles.some((life) => {
    const moves = (name: string): number => life.moves.filter((move) => same(move.actor, name)).length;
    return moves(actor.name) > 0 && others.some((item) => item.allowed && thing(item.object).includes(thing(life.thing)) && moves(item.actor) < moves(actor.name));
  });
}

const NO_ACCOUNT = /\b(?:need(?:s)? no|(?:do|does)(?: not|n't) need(?: an?y?)?|without(?: an?y?)?|brauch\w* (?:kein\w*|nicht)|ohne)\s+(?:account|log(?:ging)?[ -]?in|sign(?:ing)?[ -]?(?:in|up)|password|konto|anmeld\w*|passwort)/i;
const MAY_NOT = /\b(?:cannot|can't|can not|mustn't)\b/i;

/** The owner's own sentence that this actor, named and alone in it, needs no account. */
function needsNoAccount(plan: ProductPlan, actor: string, said: readonly string[]): boolean {
  const sentences = said.flatMap((text) => text.split(/(?<=[.!?\n])|\bbut\b|\baber\b/i)).map((text) => text.toLowerCase());
  return sentences.some(
    (sentence) =>
      sentence.includes(actor.toLowerCase()) && NO_ACCOUNT.test(sentence) && !KEEPS_OUT.test(sentence) && !MAY_NOT.test(sentence) &&
      !plan.actors.some((one) => !same(one.name, actor) && sentence.includes(one.name.toLowerCase())),
  );
}

/**
 * Who manages: by what the permissions say they reach, else by the plan's structure, never by a name. Not every actor
 * of an app: then only those the structure shows, else those the plan has sign in. An actor the owner said needs no
 * account is none, and an app one person uses has no manager.
 */
export function managers(plan: ProductPlan, said: readonly string[] = []): Manager[] {
  const using = usingActors(plan);
  if (using.length < 2) return [];
  const marked = (actor: ProductActor): boolean =>
    plan.permissions.some((item) => item.allowed && same(item.actor, actor.name) && (item.reaches === "others" || item.reaches === "shared_change"));
  const signsIn = using.filter((actor) => actor.signs_in);
  let found = using.filter((actor) => marked(actor) || managesByStructure(plan, actor));
  if (found.length === using.length) found = using.filter((actor) => managesByStructure(plan, actor));
  if (found.length === using.length || (found.length === 0 && undecided(plan))) found = signsIn;
  return found
    .filter((actor) => !needsNoAccount(plan, actor.name, said))
    .map((actor) => ({
      actor,
      does: plan.permissions.filter((item) => item.allowed && same(item.actor, actor.name) && item.reaches !== "own" && item.reaches !== "shared_view").map((item) => `${item.action} ${item.object}`),
      other: using.find((one) => one !== actor)!.name,
    }));
}

/** More than one kind of person, and a permission that does not say what it reaches. */
function undecided(plan: ProductPlan): boolean {
  return usingActors(plan).length > 1 && plan.permissions.some((item) => item.allowed && item.reaches === undefined);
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
  return { ...plan, assumptions: [...plan.assumptions, { text, why: "The plan did not say who manages, so EF went by what one may do and another may not", if_wrong: "Say whose pages need a password" }] };
}

const SIGNING_IN = /password|passwort|kennwort|sign(?:s|ed|ing)?[ -]?in|log(?:s|ged|ging)?[ -]?in|anmeld\w*|einlogg\w*/i;
/** A sentence that keeps somebody out: never a wish to be open. These only ever tighten. */
const KEEPS_OUT = /\b(?:nobody|no one|no-one|niemand\w*|strangers?|fremde\w*|unbefugte\w*)\b|\b(?:only|nur)\b[^.!?]*\b(?:with|mit)\b|(?:\b(?:never|nie|nicht|not)\b|n't\b)[^.!?]*\b(?:without|ohne)\b/i;
/** Said by the owner of themselves, of the whole app, or as a bare wish. */
const OF_OWN = /^\W*(?:(?:and|und|please|bitte)\s+)?(?:no|without|kein\w*|ohne)\b|\b(?:i|my|me|we|our|ich|mein\w*|mir|wir|unser\w*)\b|\b(?:app|all pages|everything|alles|alle seiten)\b/i;

const plainQuote = (text: string): string => text.toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d"]/g, "").replace(/\s+/g, " ").replace(/^[\s'.,;:!?]+|[\s'.,;:!?]+$/g, "");

/**
 * Whether the owner left this actor's pages open: the plan quotes their words for it, the quote stands in their own
 * messages, and the sentence around it is about these pages and keeps nobody out. Anything else: a password.
 */
export function leftOpen(plan: ProductPlan, actor: string, said: readonly string[]): boolean {
  const sentences = said.flatMap((text) => text.split(/(?<=[.!?\n])/)).map(plainQuote).filter((text) => text !== "");
  return (plan.access ?? []).some((entry) => {
    if (!same(entry.actor, actor) && !same(entry.actor, "all")) return false;
    const quote = plainQuote(entry.open_by);
    const around = quote === "" ? undefined : sentences.find((sentence) => sentence.includes(quote));
    if (around === undefined || !SIGNING_IN.test(quote) || KEEPS_OUT.test(around)) return false;
    const someoneElse = plan.actors.some((one) => !same(one.name, actor) && around.includes(one.name.toLowerCase()));
    return !someoneElse && (OF_OWN.test(around) || around.includes(actor.toLowerCase()));
  });
}

const slugOf = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24) || "manager";
const SAYS_OPEN = /\b(?:no|without) (?:sign[ -]?in|log[ -]?in|password)|\bneed(?:s)? no (?:sign[ -]?in|password)/i;

/** By the deployment decision's option, else what the model says the answer means; unsaid is the default, this computer. */
export function hosted(plan: ProductPlan, said: readonly string[]): boolean {
  const options = said.map((value) => value.trim());
  if (options.includes("local_machine")) return false;
  return options.some((value) => value === "managed_host" || value === "own_servers") || plan.runs_on === "managed_host" || plan.runs_on === "own_servers";
}

/** A password rule `protectManagers` wrote: it is made again for each plan, so a plan without it lost nothing. */
export const isPasswordRule = (rule: { readonly id: string; readonly basis: readonly string[] }): boolean =>
  /^RULE-.*-(?:password|first-password|setup-code)$/.test(rule.id) && rule.basis.join() === "proposed";

/**
 * The plan with the managing pages protected, and the owner told so. For a plan the model left open after being told:
 * the rule and the assumption are what the design and the owner see.
 */
export function protectManagers(plan: ProductPlan, said: readonly string[], answers: readonly string[] = said): ProductPlan {
  let next = plan;
  const locked = managers(plan, [...said, ...answers]).filter((item) => !leftOpen(plan, item.actor.name, said));
  for (const { actor } of locked) {
    const add = (id: string, text: string): void => {
      if (!next.rules.some((rule) => same(rule.id, id))) next = { ...next, rules: [...next.rules, { id, text, basis: ["proposed"] }] };
    };
    if (!actor.signs_in) {
      next = { ...next, actors: next.actors.map((item) => (item.name === actor.name ? { ...item, signs_in: true } : item)) };
      add(`RULE-${slugOf(actor.name)}-password`, `The pages of the ${actor.name} ask for a password first: without it nothing on them is shown or changed. The ${actor.name} chooses it when the app is first set up.`);
    }
    // Where the network reaches the app, the first visitor could otherwise choose the password before the owner does.
    if (usedByOthers(next)) {
      if (hosted(next, answers)) add(`RULE-${slugOf(actor.name)}-setup-code`, `The first password of the ${actor.name} is accepted only together with the setup code the server prints in its log, checked with isSetupCode (src/http/router.ts); the setup page asks for it and says to look in the server's log.`);
      else add(`RULE-${slugOf(actor.name)}-first-password`, `The first password of the ${actor.name} is accepted from the computer the app runs on and from nowhere else (checked with fromThisComputer); the page says so and tells them to open it there.`);
    }
    const text = `The pages of the ${actor.name} are protected by a password.`;
    next = {
      ...next,
      assumptions: [
        ...next.assumptions.filter((item) => !SAYS_OPEN.test(item.text) || !item.text.toLowerCase().includes(actor.name.toLowerCase())),
        ...(next.assumptions.some((item) => item.text === text)
          ? []
          : [{ text, why: "Others use the same app, and you did not say to leave it open", if_wrong: "Say that you want no password, and anyone who can reach the app can see and change what is there" }]),
      ],
    };
  }
  return undecided(plan) ? withDecision(next, locked.map((item) => item.actor.name)) : next;
}

/** Whether more than one kind of person uses it, so it has to be reachable from their own devices. */
export function usedByOthers(plan: ProductPlan): boolean {
  return usingActors(plan).length > 1;
}

const ONE_MACHINE = /\b(?:loopback|localhost|127\.0\.0\.1)\b|\bonly\b[^.]{0,30}\b(?:on|from) (?:this|that|the(?: owner's)?) (?:one )?computer\b/i;

/** A line of the plan that would shut others out of an app they are meant to use. */
export const shutsOthersOut = (text: string): boolean => ONE_MACHINE.test(text);

/** Who can open an app that runs on the owner's computer, in the owner's words. */
export function reachLine(plan: ProductPlan): string {
  const start = "To use it, run \"npm run start\" in the app's folder.";
  return usedByOthers(plan)
    ? `${start} Anyone on the same Wi-Fi as that computer can open it, at the address printed as Network; only the built pages and /api are sent to them. From the internet nobody can: for that it has to be put on a hosting service. EF's Preview shows it on this computer only.`
    : `${start} Only the computer it runs on can open it.`;
}
