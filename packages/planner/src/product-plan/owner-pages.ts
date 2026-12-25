/**
 * Who else reaches the app. When strangers without an account and somebody who manages things use one app, the managing
 * pages ask for a password unless the owner said in so many words that they want none.
 */
import { inVersionOne } from "./parse.js";
import type { ProductActor, ProductPermission, ProductPlan } from "./types.js";

/** People who only use the app: nothing they may do makes them its manager. */
const PUBLIC = /\b(?:customer|client|visitor|guest|public|anyone|everyone|buyer|shopper|neighbou?r|member|user|participant|attendee|patient|parent|reader|kunde|kundin|gast|gäste|besucher|mitglied)s?\b/iu;
const MANAGES = /\b(?:add|change|edit|delete|remove|hide|mark|move|cancel|approve|confirm|reject|assign|manage|set|update|see|view|read|list)/i;
const NO_PASSWORD = /(?:\b(?:no|without|kein\w*|ohne)\b|\b(?:don'?t|do not|does not) (?:need|want)\b)[^.!?;,]{0,30}?\b(?:passwords?|passwort|sign(?:ing)?[ -]?in|log(?:ging)?[ -]?in|anmeld\w*)/i;

const same = (left: string, right: string): boolean => left.trim().toLowerCase() === right.trim().toLowerCase();

function has(plan: ProductPlan, actor: ProductActor, wanted: ProductPermission): boolean {
  return plan.permissions.some(
    (item) =>
      item.allowed &&
      same(item.actor, actor.name) &&
      (item.capability.some((id) => wanted.capability.some((other) => same(id, other))) || (same(item.action, wanted.action) && same(item.object, wanted.object))),
  );
}

export interface Manager {
  readonly actor: ProductActor;
  /** What they may do that somebody else using the app may not. */
  readonly does: readonly string[];
  readonly other: string;
}

/** The people who manage what others, who only use the app, may not. An app one person uses has none. */
export function managers(plan: ProductPlan): Manager[] {
  const using = plan.actors.filter((actor) => plan.permissions.some((item) => item.allowed && same(item.actor, actor.name)));
  const out: Manager[] = [];
  for (const actor of using.filter((one) => !PUBLIC.test(one.name))) {
    for (const other of using.filter((one) => one !== actor && PUBLIC.test(one.name))) {
      const does = plan.permissions
        .filter((item) => item.allowed && same(item.actor, actor.name) && MANAGES.test(item.action) && !has(plan, other, item))
        .map((item) => `${item.action} ${item.object}`);
      if (does.length > 0) {
        out.push({ actor, does, other: other.name });
        break;
      }
    }
  }
  return out;
}

/** Whether the owner said they want no password. A sentence about the public ("customers need no account") does not count. */
export function ownerWantsNoPassword(said: readonly string[]): boolean {
  return said.some((text) => text.split(/(?<=[.!?;\n])|\bbut\b|\baber\b/i).some((part) => NO_PASSWORD.test(part) && !PUBLIC.test(part)));
}

const slugOf = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24) || "manager";
const SAYS_OPEN = /\b(?:no|without) (?:sign[ -]?in|log[ -]?in|password)|\bneed(?:s)? no (?:sign[ -]?in|password)/i;

/**
 * The plan with the managing pages protected, and the owner told so. For a plan the model left open after being told:
 * the rule and the assumption are what the design and the owner see.
 */
export function protectManagers(plan: ProductPlan, said: readonly string[]): ProductPlan {
  const found = managers(plan);
  if (found.length === 0) return plan;
  if (ownerWantsNoPassword(said)) return plan;
  let next = plan;
  for (const { actor } of found) {
    const password = /\b(?:password|passwort|sign(?:s|ed|ing)?[ -]?in|log(?:s|ged|ging)?[ -]?in)\b/i;
    if (!actor.signs_in) {
      const id = `RULE-${slugOf(actor.name)}-password`;
      next = {
        ...next,
        actors: next.actors.map((item) => (item.name === actor.name ? { ...item, signs_in: true } : item)),
        rules: next.rules.some((rule) => same(rule.id, id))
          ? next.rules
          : [...next.rules, { id, text: `The pages of the ${actor.name} ask for a password first: without it nothing on them is shown or changed. The ${actor.name} chooses it when the app is first set up.`, basis: ["proposed"] }],
      };
    }
    // On a shared network the first visitor could otherwise choose the password before the owner does.
    const first = `RULE-${slugOf(actor.name)}-first-password`;
    if (usedByOthers(next) && runsAtHome(said) && !next.rules.some((rule) => same(rule.id, first))) {
      next = {
        ...next,
        rules: [...next.rules, { id: first, text: `The first password of the ${actor.name} is accepted only from the computer the app runs on (checked with fromThisComputer), and the page says so.`, basis: ["proposed"] }],
      };
    }
    // Asked for by the owner: their own words, not an assumption.
    if (said.some((text) => password.test(text) && !SAYS_OPEN.test(text))) continue;
    const text = `The pages of the ${actor.name} are protected by a password.`;
    next = {
      ...next,
      assumptions: [
        ...next.assumptions.filter((item) => !SAYS_OPEN.test(item.text) || PUBLIC.test(item.text)),
        ...(next.assumptions.some((item) => item.text === text)
          ? []
          : [{ text, why: "Others use the same app, and you did not say to leave it open", if_wrong: "Say that you want no password, and anyone who can reach the app can see and change what is there" }]),
      ],
    };
  }
  return next;
}

/** Whether somebody besides the one who runs the app uses it, so it has to be reachable from their own devices. */
export function usedByOthers(plan: ProductPlan): boolean {
  const using = plan.actors.filter((actor) => plan.permissions.some((item) => item.allowed && same(item.actor, actor.name)) || plan.capabilities.some((item) => inVersionOne(item.priority) && same(item.actor, actor.name)));
  return using.length > 1;
}


const AT_HOME = /\b(?:own (?:computer|machine|laptop|pc)|local_machine|(?:on )?this computer|runs? locally|eigene[nm] (?:computer|rechner|laptop))\b/i;
const ONE_MACHINE = /\b(?:loopback|localhost|127\.0\.0\.1)\b|\bonly\b[^.]{0,30}\b(?:on|from) (?:this|that|the(?: owner's)?) (?:one )?computer\b/i;

/** Whether the app runs on somebody's own computer, as far as the answers say. */
export const runsAtHome = (said: readonly string[]): boolean => said.some((text) => AT_HOME.test(text));

/** A line of the plan that would shut others out of an app they are meant to use. */
export const shutsOthersOut = (text: string): boolean => ONE_MACHINE.test(text);

/** Who can open an app that runs on the owner's computer, in the owner's words. */
export function reachLine(plan: ProductPlan): string {
  const start = "To use it, run \"npm run start\" in the app's folder.";
  return usedByOthers(plan)
    ? `${start} Anyone on the same Wi-Fi as that computer can open it, at the address printed as Network; only the built pages and /api are sent to them. From the internet nobody can: for that it has to be put on a hosting service. EF's Preview shows it on this computer only.`
    : `${start} Only the computer it runs on can open it.`;
}
