/**
 * How a person gets from page to page. The architect names the pages and the links inside them; code adds the menus, the
 * ways in and out, and says what nobody could reach. Pure, so the plan files, the writers and the journeys agree.
 */
import type { JourneyStep } from "../feature-plan/journey-steps.js";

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
  /** Links inside a page, as the architect named them. */
  readonly links: readonly (PageLink & { readonly to: string })[];
  readonly problems: readonly string[];
}

const SIGN_IN = /(?:sign|log)-?in\b/i;
const SETUP = /(?:set-?up|first-run|sign-?up|register)\b/i;
const PRIVATE = /^\/(?:owner|admin|staff|manage|dashboard|account|settings)\b/i;
const LEAVES = /(?:sign|log)-?out|DELETE\s+\S*session/i;
const fixed = (route: string): boolean => !/[:[{*]/.test(route);

function nameOf(route: string): string {
  const last = route.split("/").filter((part) => part !== "" && fixed(part)).at(-1);
  if (last === undefined) return "Home";
  const words = last.replace(/[-_]+/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function navPlan(screens: readonly NavScreen[], contracts: readonly { readonly route?: string | undefined; readonly method?: string | undefined }[]): NavPlan {
  const routes = new Set(screens.map((item) => item.route));
  const signIn = screens.find((item) => SIGN_IN.test(item.route))?.route;
  const setup = screens.find((item) => SETUP.test(item.route))?.route;
  const entry = (route: string): boolean => route === signIn || route === setup;
  const signedIn = (item: NavScreen): boolean => !entry(item.route) && (item.signed_in ?? PRIVATE.test(item.route));
  const links = screens.flatMap((item) => (item.reached_from ?? []).filter((link) => routes.has(link.from) && link.words.trim() !== "").map((link) => ({ ...link, to: item.route })));
  const signed = screens.filter(signedIn).map((item) => item.route);
  const open = screens.filter((item) => !signedIn(item)).map((item) => item.route);
  const words = (route: string): string => links.find((link) => link.to === route)?.words ?? nameOf(route);
  const home = signed.find(fixed);
  // A menu of one entry is no menu.
  const publicPages = open.filter((route) => fixed(route) && !entry(route)).map((route) => ({ route, words: words(route) }));
  const publicMenu = [...publicPages, ...(signed.length > 0 && signIn !== undefined ? [{ route: signIn, words: "Sign in" }] : [])];
  const signedMenu = signed.filter(fixed).map((route) => ({ route, words: words(route) }));
  const signOut = signed.length > 0 && contracts.some((item) => LEAVES.test(`${item.method ?? ""} ${item.route ?? ""}`));

  const ways = (route: string): { from: string | null; text: string }[] => [
    ...links.filter((link) => link.to === route).map((link) => ({ from: link.from, text: `"${link.words}" on ${link.from}` })),
    ...(publicMenu.length > 1 && publicMenu.some((item) => item.route === route) ? [{ from: null, text: "the menu" }] : []),
    ...(signedMenu.length > 1 && signedMenu.some((item) => item.route === route) ? [{ from: home ?? null, text: "the menu when signed in" }] : []),
    ...(route === home && signIn !== undefined ? [{ from: signIn, text: `after signing in at ${signIn}` }] : []),
    ...(route === setup && signIn !== undefined ? [{ from: signIn, text: `sent there by ${signIn} while no account exists` }] : []),
  ];
  const start = routes.has("/") ? "/" : open[0];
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
      if (!reached.has(route)) problems.push(`screens: nobody can reach ${route}. Say in its reached_from which page links to it and with which words.`);
    }
  }
  if (signed.length > 0 && signIn === undefined) problems.push("screens: pages need sign-in and there is no sign-in page. Add it.");
  if (signed.length > 0 && !signOut) problems.push("contracts: there is no way to sign out. Add the sign-out contract.");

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
  return { starts, pages, publicMenu, signedMenu, signOut, links, problems };
}

/** What whoever draws the menu and the pages is told: the exact links with their words. */
export function navLines(nav: NavPlan, frame: string): string[] {
  if (nav.pages.length < 2) return [];
  const list = (menu: NavPlan["publicMenu"]): string => menu.map((item) => `"${item.words}" to ${item.route}`).join(", ");
  const signed = nav.pages.some((page) => page.signedIn);
  return [
    `Menu (${frame}, on every page): ${signed ? "signed out: " : ""}${list(nav.publicMenu)}.${signed ? ` Signed in: ${list(nav.signedMenu)}${nav.signOut ? ', and "Sign out", which goes to /' : ""}.` : ""} ${nav.starts.join(" ")}`,
    ...nav.links.map((link) => `The page ${link.from} has a link "${link.words}" to ${link.to}.`),
  ];
}

/** Where a page is reached by a link, the first journey that types its address clicks the link instead: that proves it. */
export function linkedJourneys<T extends readonly JourneyStep[] | undefined>(journeys: readonly T[], nav: NavPlan): T[] {
  const signed = new Set(nav.pages.filter((page) => page.signedIn).map((page) => page.route));
  const menu = nav.publicMenu.length > 1 ? nav.publicMenu.filter((item) => item.route !== "/").map((item) => ({ from: "/", words: item.words, to: item.route })) : [];
  // Only between pages anyone may open: a journey cannot be sure it is signed in at this point.
  const left = [...nav.links, ...menu].filter((link) => !signed.has(link.from) && !signed.has(link.to) && fixed(link.from) && fixed(link.to));
  const used = new Set<string>();
  return journeys.map((journey) =>
    journey?.flatMap((step): JourneyStep[] => {
      const link = step.do === "goto" ? left.find((item) => item.to === step.path && !used.has(item.to)) : undefined;
      if (link === undefined) return [step];
      used.add(link.to);
      return [{ do: "goto", path: link.from }, { do: "click", target: `role=link[name=${link.words}]` }];
    }) as unknown as T,
  );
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
