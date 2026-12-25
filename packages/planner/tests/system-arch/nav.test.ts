// covers: AREA-PLAN — how a person gets from page to page is planned: menus, start pages, links, and journeys that use them
import { describe, expect, it } from "vitest";
import { linkedJourneys, navLines, navPlan, type NavScreen } from "../../src/system-arch/nav.js";

const screen = (route: string, more: Partial<NavScreen> = {}): NavScreen => ({ route, purpose: route, owner: "F", calls: [], ...more });
const BAKERY = [
  screen("/", { reached_from: [] }),
  screen("/order", { reached_from: [{ from: "/", words: "Order for pickup" }] }),
  screen("/owner/setup"),
  screen("/owner/sign-in"),
  screen("/owner/orders", { signed_in: true }),
  screen("/owner/products", { signed_in: true }),
];
const CONTRACTS = [{ route: "DELETE /api/owner/session" }];

describe("how people get around", () => {
  const nav = navPlan(BAKERY, CONTRACTS);
  const page = (route: string) => nav.pages.find((item) => item.route === route)!;

  it("has a menu for visitors and one for those signed in", () => {
    expect(nav.publicMenu).toEqual([{ route: "/", words: "Home" }, { route: "/order", words: "Order for pickup" }, { route: "/owner/sign-in", words: "Sign in" }]);
    expect(nav.signedMenu).toEqual([{ route: "/owner/orders", words: "Orders" }, { route: "/owner/products", words: "Products" }]);
    expect(nav.signOut).toBe(true);
  });

  it("says where each person starts and how the pages few know are found", () => {
    expect(nav.starts).toEqual(["Visitors start at /.", "Signed-in people start at /owner/sign-in and land on /owner/orders."]);
    expect(page("/owner/setup").from.join(" ")).toContain("sent there by /owner/sign-in");
    expect(page("/owner/orders").from.join(" ")).toContain("after signing in at /owner/sign-in");
    expect(page("/").leads).toContain("/order");
    expect(nav.problems).toEqual([]);
  });

  it("finds a page nobody can reach, a link from no page, and no way in or out", () => {
    const broken = navPlan([screen("/"), screen("/orders/:id"), screen("/about", { reached_from: [{ from: "/nowhere", words: "About" }] }), screen("/owner/orders", { signed_in: true })], []);
    expect(broken.problems.join(" ")).toContain("/orders/:id");
    expect(broken.problems.join(" ")).toContain("/nowhere");
    expect(broken.problems.join(" ")).toContain("no sign-in page");
    expect(broken.problems.join(" ")).toContain("no way to sign out");
  });

  it("writes the exact words for whoever draws the menu", () => {
    const lines = navLines(nav, "src/App.tsx").join("\n");
    expect(lines).toContain('"Order for pickup" to /order');
    expect(lines).toContain('"Sign out"');
    expect(lines).toContain('The page / has a link "Order for pickup" to /order.');
    expect(navLines(navPlan([screen("/")], []), "src/App.tsx")).toEqual([]);
  });

  it("lets one journey use a link instead of typing the address", () => {
    const journeys = [
      [{ do: "goto", path: "/order" }, { do: "expectText", text: "a" }],
      [{ do: "goto", path: "/order" }],
    ] as const;
    const [first, second] = linkedJourneys(journeys, nav);
    expect(first).toEqual([{ do: "goto", path: "/" }, { do: "click", target: "role=link[name=Order for pickup]" }, { do: "expectText", text: "a" }]);
    expect(second).toEqual(journeys[1]);
  });
});
