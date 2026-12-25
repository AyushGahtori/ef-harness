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

/**
 * Who manages: by what the permissions say they reach, never by a name. An unmarked permission counts as reaching
 * what others entered. An app one person uses has no manager.
 */
export function managers(plan: ProductPlan): Manager[] {
  const using = usingActors(plan);
  if (using.length < 2) return [];
  return using.flatMap((actor) => {
    const does = plan.permissions
      .filter((item) => item.allowed && same(item.actor, actor.name) && item.reaches !== "own" && item.reaches !== "shared_view")
      .map((item) => `${item.action} ${item.object}`);
    return does.length > 0 ? [{ actor, does, other: using.find((one) => one !== actor)!.name }] : [];
  });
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
  for (const { actor } of managers(plan).filter((item) => !leftOpen(plan, item.actor.name, said))) {
    const add = (id: string, text: string): void => {
      if (!next.rules.some((rule) => same(rule.id, id))) next = { ...next, rules: [...next.rules, { id, text, basis: ["proposed"] }] };
    };
    if (!actor.signs_in) {
      next = { ...next, actors: next.actors.map((item) => (item.name === actor.name ? { ...item, signs_in: true } : item)) };
      add(`RULE-${slugOf(actor.name)}-password`, `The pages of the ${actor.name} ask for a password first: without it nothing on them is shown or changed. The ${actor.name} chooses it when the app is first set up.`);
    }
    // Where the network reaches the app, the first visitor could otherwise choose the password before the owner does.
    if (usedByOthers(next)) {
      if (hosted(next, answers)) add(`RULE-${slugOf(actor.name)}-setup-code`, `The first password of the ${actor.name} is accepted only together with the setup code the server prints in its log when it first starts; the setup page asks for it and says where to find it.`);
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
  return next;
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
