/**
 * How a person gets from page to page. The architect names the pages and the links inside them; code adds the menus, the
 * ways in and out, and says what nobody could reach. Pure, so the plan files, the writers and the journeys agree.
 */
import type { JourneyStep } from "../feature-plan/journey-steps.js";
import { RECOVERS_PASSWORD } from "./password-recovery.js";

export interface PageLink {
  readonly from: string;
  /** The words of the link or button. */
  readonly words: string;
}

export interface NavScreen {
  readonly route: string;
  readonly purpose: string;
  readonly owner: string;
  readonly calls: readonly string[];
  readonly signed_in?: boolean;
  readonly reached_from?: readonly PageLink[];
  /** The page's own short title, in the plan's language. */
  readonly title?: string;
}

/** What is read of a contract, in the draft's spelling or the planner's. */
export interface NavContract {
  readonly id?: string | undefined;
  readonly method?: string | undefined;
  readonly route?: string | undefined;
  readonly request_type?: string | undefined;
  readonly requestType?: string | undefined;
  readonly response_type?: string | undefined;
  readonly responseType?: string | undefined;
  readonly statuses?: readonly { readonly code: number; readonly errorCode?: string | undefined; readonly error_code?: string | undefined }[] | undefined;
}

export interface NavPage {
  readonly route: string;
  readonly signedIn: boolean;
  /** Plain words: each way a person gets here. */
  readonly from: readonly string[];
  readonly leads: readonly string[];
}

export interface NavPlan {
  readonly starts: readonly string[];
  readonly pages: readonly NavPage[];
  readonly publicMenu: readonly { readonly route: string; readonly words: string }[];
  readonly signedMenu: readonly { readonly route: string; readonly words: string }[];
  readonly signOut: boolean;
  /** The pages where a password is typed to get in: sign-in, sign-up, first-run setup. */
  readonly entrances: readonly string[];
  /** Links inside a page, as the architect named them. */
  readonly links: readonly (PageLink & { readonly to: string })[];
  readonly problems: readonly string[];
  /** The address that says whether someone is signed in, where pages ask for a sign-in. */
  readonly session?: string;
}

const SESSION_ROUTE = /\/(?:[\w-]*session[\w-]*|me|whoami|signed-?in|auth)\/?$/i;
const SIGNED_ANSWER = /signed_?in|logged_?in|authenticated/i;

export const sessionRead = <T extends NavContract>(contracts: readonly T[]): T | undefined =>
  contracts.find((item) => item.method === "GET" && (SESSION_ROUTE.test(item.route ?? "") || SIGNED_ANSWER.test(item.response_type ?? item.responseType ?? "")));

/** The route a password goes to, to get in. */
export const signInContract = <T extends NavContract>(contracts: readonly T[]): T | undefined => contracts.find(signsIn);

// Addresses are the second witness: what a page and its routes do counts first.
const SIGN_IN = /(?:sign|log)-?in\b/i;
const SIGN_UP = /(?:sign-?up|register)\b/i;
const SETUP = /(?:set-?up|first-run)\b/i;
const PRIVATE = /^\/(?:owner|admin|staff|manage|dashboard|account|settings)\b/i;
const LEAVES = /(?:sign|log)-?out|DELETE\s+\S*(?:session|auth)/i;
const PASSWORD = /\bpass(?:word|wort|phrase)\w*\s*\??\s*:/i;
/** An error that says there can be only this one account. */
const ONLY_ONE = /(?:OWNER|ADMIN|SETUP)_?(?:EXISTS|SET|DONE)|ALREADY_(?:SET|CONFIGURED|INITIALI)/i;
const takesPassword = (contract: NavContract): boolean => PASSWORD.test(contract.request_type ?? contract.requestType ?? "");
const creates = (contract: NavContract): boolean => takesPassword(contract) && (contract.statuses ?? []).some((status) => status.code === 201 || status.code === 409);
const onlyOne = (contract: NavContract): boolean => creates(contract) && (contract.statuses ?? []).some((status) => ONLY_ONE.test(status.errorCode ?? status.error_code ?? ""));
// The way back after a forgotten password takes one too, and is no way in.
const signsIn = (contract: NavContract): boolean => takesPassword(contract) && !creates(contract) && !RECOVERS_PASSWORD.test(contract.route ?? "");

/** Which page is the sign-in, the sign-up and the first-run setup; undefined where it cannot be told. */
function entrancesOf(screens: readonly NavScreen[], contracts: readonly NavContract[]): { signIn?: string; signUp?: string; setup?: string } {
  const seen = screens
    .filter((item) => item.signed_in !== true)
    .map((item) => {
      const called = contracts.filter((contract) => item.calls.some((call) => call === contract.id || call === `${contract.method ?? ""} ${contract.route ?? ""}`));
      const password = called.filter(takesPassword);
      const inward = password.some(signsIn);
      const role = password.some(onlyOne) && !inward ? "setup" : password.some(creates) && !inward ? "signUp" : inward ? "signIn" : SETUP.test(item.route) ? "setup" : SIGN_UP.test(item.route) ? "signUp" : SIGN_IN.test(item.route) ? "signIn" : null;
      return { route: item.route, role };
    });
  const out: { signIn?: string; signUp?: string; setup?: string } = {};
  for (const { route, role } of seen) if (role !== null) out[role as "signIn"] ??= route;
  return out;
}

const ASIDE = /password|passwort|setting|einstellung|account|konto|profile?\b|^\/me\b/i;
const fixed = (route: string): boolean => !/[:[{*]/.test(route);

function nameOf(route: string): string {
  const last = route.split("/").filter((part) => part !== "" && fixed(part)).at(-1);
  if (last === undefined) return "Home";
  const words = last.replace(/[-_]+/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * "Set the password (only before one exists)": the bracket is the architect's note, not what the link says, and no
 * click finds it. A note is three words or more; "Prices (EUR)" stays.
 */
const linkWords = (words: string): string => words.replace(/\s*[([](?:[^()[\]\s]+\s+){2,}[^()[\]]*[)\]]\s*$/, "").trim();

export function navPlan(screens: readonly NavScreen[], contracts: readonly NavContract[]): NavPlan {
  const routes = new Set(screens.map((item) => item.route));
  const { signIn, signUp, setup } = entrancesOf(screens, contracts);
  const entry = (route: string): boolean => route === signIn || route === setup || route === signUp;
  const signedIn = (item: NavScreen): boolean => !entry(item.route) && (item.signed_in ?? PRIVATE.test(item.route));
  const titles = new Map(screens.map((item) => [item.route, item.title ?? nameOf(item.route)] as const));
  const named = screens.flatMap((item) => (item.reached_from ?? []).filter((link) => routes.has(link.from) && link.words.trim() !== "").map((link) => ({ ...link, words: linkWords(link.words), to: item.route })));
  // A new account is made from the sign-in page.
  const links = signIn !== undefined && signUp !== undefined && !named.some((link) => link.to === signUp) ? [...named, { from: signIn, words: titles.get(signUp)!, to: signUp }] : named;
  const signed = screens.filter(signedIn).map((item) => item.route);
  const open = screens.filter((item) => !signedIn(item)).map((item) => item.route);
  const words = (route: string): string => links.find((link) => link.to === route)?.words ?? titles.get(route)!;
  // After signing in people want what the app is for, not their password or settings.
  // The pages come in the order of their names, so the one that does the most is taken, not the first.
  const does = new Map(screens.map((item) => [item.route, item.calls.length] as const));
  const busiest = (routes: readonly string[]): string | undefined => routes.reduce<string | undefined>((best, route) => (best === undefined || does.get(route)! > does.get(best)! ? route : best), undefined);
  const home = signed.includes("/") ? "/" : (busiest(signed.filter((route) => fixed(route) && !ASIDE.test(route))) ?? signed.find(fixed));
  // A menu of one entry is no menu. Without a sign-in page, a sign-up page is like any other.
  const publicPages = open.filter((route) => fixed(route) && !(entry(route) && (route !== signUp || signIn !== undefined))).map((route) => ({ route, words: words(route) }));
  const publicMenu = [...publicPages, ...(signed.length > 0 && signIn !== undefined ? [{ route: signIn, words: words(signIn) }] : [])];
  const signedMenu = signed.filter(fixed).map((route) => ({ route, words: words(route) }));
  const inward = new Set(contracts.filter(signsIn).map((item) => item.route));
  const signOut = signed.length > 0 && contracts.some((item) => LEAVES.test(`${item.method ?? ""} ${item.route ?? ""}`) || (item.method === "DELETE" && inward.has(item.route)));

  const ways = (route: string): { from: string | null; text: string }[] => [
    ...links.filter((link) => link.to === route).map((link) => ({ from: link.from, text: `"${link.words}" on ${link.from}` })),
    ...(publicMenu.length > 1 && publicMenu.some((item) => item.route === route) ? [{ from: null, text: "the menu" }] : []),
    ...(signedMenu.length > 1 && signedMenu.some((item) => item.route === route) ? [{ from: home ?? null, text: "the menu when signed in" }] : []),
    ...(route === home && signIn !== undefined ? [{ from: signIn, text: `after signing in at ${signIn}` }] : []),
    ...(route === setup && signIn !== undefined ? [{ from: signIn, text: `sent there by ${signIn} while no account exists` }] : []),
  ];
  // Without a page at "/": what the app shows everybody, else the sign-in. Never the page for a forgotten password.
  const start = routes.has("/") ? "/" : (open.find((route) => fixed(route) && !entry(route) && !ASIDE.test(route)) ?? signIn ?? open[0]);
  const reached = new Set<string>([...(start === undefined ? [] : [start])]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const route of routes) {
      if (!reached.has(route) && ways(route).some((way) => way.from === null || reached.has(way.from))) {
        reached.add(route);
        grew = true;
      }
    }
  }

  const problems: string[] = [];
  for (const item of screens) {
    for (const link of item.reached_from ?? []) {
      if (!routes.has(link.from)) problems.push(`screens: ${item.route} is reached from ${link.from}, which is no page in screens. Name a page that is.`);
    }
  }
  if (screens.length > 1) {
    for (const route of routes) {
      // Behind a sign-in that was not recognised, nothing can be said.
      if (!reached.has(route) && !(signIn === undefined && signed.includes(route))) problems.push(`screens: nobody can reach ${route}. Say in its reached_from which page links to it and with which words.`);
    }
  }
  // Said only when it is certain: a page that cannot be recognised may well be the one.
  if (signed.length > 0 && signIn === undefined && contracts.some(signsIn)) problems.push("screens: pages need sign-in and no page calls the sign-in route. Add the sign-in page, with that route in its calls.");
  if (signed.length > 0 && signIn !== undefined && !signOut && !contracts.some((item) => item.method === "DELETE")) problems.push("contracts: there is no way to sign out. Add the sign-out contract.");

  const pages = screens.map((item) => ({
    route: item.route,
    signedIn: signedIn(item),
    from: [...(item.route === start ? ["people start here"] : []), ...ways(item.route).map((way) => way.text)],
    leads: [...routes].filter((other) => other !== item.route && ways(other).some((way) => way.from === item.route)),
  }));
  const starts = [
    ...(start === undefined ? [] : [`Visitors start at ${start}.`]),
    ...(signed.length > 0 && signIn !== undefined ? [`Signed-in people start at ${signIn}${home === undefined ? "" : ` and land on ${home}`}.`] : []),
  ];
  const session = signed.length > 0 ? sessionRead(contracts)?.route : undefined;
  return { starts, pages, publicMenu, signedMenu, signOut, entrances: [signIn, signUp, setup].filter((route) => route !== undefined), links, problems, ...(session === undefined ? {} : { session }) };
}

/** Whether whoever stands on the link's page surely sees the same link in the menu. */
function inMenu(nav: NavPlan, link: NavPlan["links"][number]): boolean {
  const signed = nav.pages.some((page) => page.signedIn);
  const fromSigned = nav.pages.find((page) => page.route === link.from)?.signedIn === true;
  // A page open to all, in an app with a sign-in, shows either menu: neither is sure.
  if (signed && !fromSigned) return false;
  const menu = fromSigned ? nav.signedMenu : nav.publicMenu;
  return menu.length > 1 && menu.some((item) => item.route === link.to && item.words === link.words);
}

/** What whoever draws the menu and the pages is told: the exact links with their words. */
export function navLines(nav: NavPlan, frame: string): string[] {
  if (nav.pages.length < 2) return [];
  const list = (menu: NavPlan["publicMenu"]): string => menu.map((item) => `"${item.words}" to ${item.route}`).join(", ");
  const signed = nav.pages.some((page) => page.signedIn);
  // In another language the button is worded by whoever draws it.
  const english = nav.publicMenu.every((item) => !nav.entrances.includes(item.route) || /sign|log/i.test(item.words));
  const leave = english ? '"Sign out", which goes to /' : "a button to sign out, in the app's language, which goes to /";
  return [
    `Menu (${frame}, on every page): ${signed ? "signed out: " : ""}${list(nav.publicMenu)}.${signed ? ` Signed in: ${list(nav.signedMenu)}${nav.signOut ? `, and ${leave}` : ""}.` : ""} ${nav.starts.join(" ")}`,
    ...(nav.session === undefined ? [] : [`Signed in or not: the menu and the pages ask GET ${nav.session} and go by its answer; they keep no flag of their own in the browser.`]),
    // A page does not draw a second time what the menu above it already shows.
    ...nav.links.filter((link) => !inMenu(nav, link)).map((link) => `The page ${link.from} has a link "${link.words}" to ${link.to}.`),
  ];
}

const PASSWORD_FIELD = /pass|kennwort|pin\b/i;
const SIGN_OUT = /sign ?out|log ?out|abmelden/i;

/** Whether the person may be signed in after this step. Once a password went in, only a clear sign-out ends it. */
function signedAfter(signed: boolean, step: JourneyStep, at: string, entrances: readonly string[]): boolean {
  if (step.do === "fill") return signed || PASSWORD_FIELD.test(step.target) || entrances.includes(at);
  if (step.do === "click") return signed && !SIGN_OUT.test(step.target);
  if (step.do !== "request") return signed;
  if (step.method === "DELETE" && /session|auth|log-?out|sign-?out/i.test(step.path)) return false;
  return signed || PASSWORD_FIELD.test(step.body ?? "");
}

/**
 * Where a page is reached by a link, the first journey that types its address clicks the link instead: that proves it.
 * Only while nobody is signed in, when the link is surely on its page; when in doubt the typed address stays.
 */
export function linkedJourneys<T extends readonly JourneyStep[] | undefined>(journeys: readonly T[], nav: NavPlan): T[] {
  const signed = new Set(nav.pages.filter((page) => page.signedIn).map((page) => page.route));
  const menu = nav.publicMenu.length > 1 ? nav.publicMenu.filter((item) => item.route !== "/").map((item) => ({ from: "/", words: item.words, to: item.route })) : [];
  const left = [...nav.links, ...menu].filter((link) => !signed.has(link.from) && !signed.has(link.to) && fixed(link.from) && fixed(link.to));
  const used = new Set<string>();
  return journeys.map((journey) => {
    let inside = false;
    let at = "";
    return journey?.flatMap((written): JourneyStep[] => {
      const step = written.do === "click" ? { ...written, target: written.target.replace(/^(role=link\[name=)(.*)\]$/, (_all, start: string, name: string) => `${start}${linkWords(name)}]`) } : written;
      const link = step.do === "goto" && !inside ? left.find((item) => item.to === step.path && !used.has(item.to)) : undefined;
      if (step.do === "goto") at = step.path;
      inside = signedAfter(inside, step, at, nav.entrances);
      if (link === undefined) return [step];
      used.add(link.to);
      return [{ do: "goto", path: link.from }, { do: "click", target: `role=link[name=${link.words}]` }];
    }) as unknown as T;
  });
}

/** The screens of a draft or of the stored screen nodes, whatever else they hold. */
export function navScreens(raw: readonly unknown[]): NavScreen[] {
  return raw.flatMap((item) => {
    const value = (item ?? {}) as Record<string, unknown>;
    if (typeof value.route !== "string" || !value.route.startsWith("/")) return [];
    const reached = (Array.isArray(value.reached_from) ? value.reached_from : []).flatMap((link: unknown) => {
      const one = (link ?? {}) as Record<string, unknown>;
      return typeof one.from === "string" && typeof one.words === "string" ? [{ from: one.from, words: one.words.trim() }] : [];
    });
    return [
      {
        route: value.route,
        purpose: String(value.purpose ?? ""),
        owner: String(value.screen_owner ?? value.owner ?? ""),
        calls: Array.isArray(value.calls) ? value.calls.map(String) : [],
        ...(typeof value.signed_in === "boolean" ? { signed_in: value.signed_in } : {}),
        ...(reached.length > 0 ? { reached_from: reached } : {}),
        ...(typeof (value.page_title ?? value.title) === "string" && String(value.page_title ?? value.title).trim() !== "" ? { title: String(value.page_title ?? value.title).trim() } : {}),
      },
    ];
  });
}

/** The file that draws the menu, by stack rule. */
export const menuFile = (rule: "vite" | "next"): string => (rule === "vite" ? "src/App.tsx" : "src/components/navigation/AppNavigation.tsx");

/** A sentence for each link a page task must draw (its goal says "It must:") that no step of its answer names. */
export function linkMisfits(goal: string, steps: readonly { readonly detail: string }[]): string[] {
  const must = goal.split(" It must: ")[1] ?? "";
  return [...must.matchAll(/has a link "([^"]+)" to (\/\S*?)\.(?=\s|$)/g)]
    .filter(([, words]) => !steps.some((step) => step.detail.includes(words!)))
    .map(([, words, to]) => `This page must have a link "${words!}" to ${to!}, with exactly these words: add it to a step.`);
}
