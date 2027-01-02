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
    const broken = navPlan([screen("/"), screen("/orders/:id"), screen("/about", { reached_from: [{ from: "/nowhere", words: "About" }] }), screen("/owner/orders", { signed_in: true })], [{ route: "POST /api/session", method: "POST", request_type: "{ password: string }", statuses: [{ code: 200 }, { code: 401 }] }]);
    expect(broken.problems.join(" ")).toContain("/orders/:id");
    expect(broken.problems.join(" ")).toContain("/nowhere");
    expect(broken.problems.join(" ")).toContain("Add the sign-in page");
    const open_ = navPlan([screen("/"), screen("/login"), screen("/owner", { signed_in: true })], []);
    expect(open_.problems.join(" ")).toContain("no way to sign out");
  });

  it("lands on what the app is for after signing in, not on the password page", () => {
    const club = (home: string) => navPlan([screen("/change-password", { signed_in: true }), screen(home, { signed_in: true }), screen("/sign-in")], [{ route: "DELETE /api/session" }]).starts.join(" ");
    expect(club("/")).toContain("land on /.");
    expect(club("/trainings")).toContain("land on /trainings.");
  });

  it("starts at the sign-in page when there is no page at /, and lands on the page that does the most", () => {
    const sessions = [{ id: "in", route: "/api/session", method: "POST", request_type: "{ password: string }", statuses: [{ code: 200 }, { code: 401 }] }, { route: "/api/session", method: "DELETE" }];
    // In the order of their names, as they come out of the store.
    const clinic = [screen("/bills", { signed_in: true, calls: ["a"] }), screen("/calendar", { signed_in: true, calls: ["a", "b", "c"] }), screen("/reset-password"), screen("/settings", { signed_in: true, calls: ["a", "b", "c", "d"] }), screen("/setup"), screen("/sign-in", { calls: ["in"] })];
    expect(navPlan(clinic, sessions).starts).toEqual(["Visitors start at /sign-in.", "Signed-in people start at /sign-in and land on /calendar."]);
    expect(navPlan([...clinic, screen("/prices")], sessions).starts[0]).toBe("Visitors start at /prices.");
  });

  it("writes the exact words for whoever draws the menu", () => {
    const lines = navLines(nav, "src/App.tsx").join("\n");
    expect(lines).toContain('"Order for pickup" to /order');
    expect(lines).toContain('"Sign out"');
    expect(lines).toContain('The page / has a link "Order for pickup" to /order.');
    expect(navLines(navPlan([screen("/")], []), "src/App.tsx")).toEqual([]);
  });

  it("does not ask a page for a link the menu already shows there", () => {
    const open = navPlan([screen("/", { title: "Tasks" }), screen("/done", { reached_from: [{ from: "/", words: "Done list" }] })], []);
    expect(navLines(open, "src/App.tsx").join("\n")).toContain('"Done list" to /done');
    expect(navLines(open, "src/App.tsx").join("\n")).not.toContain('has a link "Done list"');
    // Other words are another link than the one in the menu.
    const other = navPlan([screen("/", { title: "Tasks" }), screen("/done", { reached_from: [{ from: "/", words: "Done list" }, { from: "/", words: "See what is done" }] })], []);
    expect(navLines(other, "src/App.tsx")).toContain('The page / has a link "See what is done" to /done.');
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

describe("a journey that is signed in", () => {
  const nav = navPlan([screen("/"), screen("/order"), screen("/login"), screen("/owner", { signed_in: true })], [{ route: "/api/logout", method: "POST" }]);
  const signIn = [{ do: "goto", path: "/login" }, { do: "fill", target: "label=Password", value: "secret12" }, { do: "click", target: "role=button[name=Sign in]" }] as const;

  it("keeps typed addresses until it signs out", () => {
    const journey = [...signIn, { do: "goto", path: "/order" }] as const;
    // Signed out, the link to the sign-in page is clicked; signed in, the public menu is not there.
    expect(linkedJourneys([journey], nav)[0]!.at(-1)).toEqual({ do: "goto", path: "/order" });
    const after = [...signIn, { do: "click", target: "role=button[name=Sign out]" }, { do: "goto", path: "/order" }] as const;
    expect(linkedJourneys([after], nav)[0]!.at(-1)).toEqual({ do: "click", target: "role=link[name=Order]" });
  });
});

describe("pages known by what they do", () => {
  const contracts = [
    { id: "c-in", method: "POST", route: "/api/sitzung", request_type: "{ email: string; password: string }", statuses: [{ code: 200 }, { code: 401 }] },
    { id: "c-out", method: "DELETE", route: "/api/sitzung" },
    { id: "c-new", method: "POST", route: "/api/konto", request_type: "{ email: string; password: string }", statuses: [{ code: 201 }, { code: 409, error_code: "EMAIL_TAKEN" }] },
    { id: "c-first", method: "POST", route: "/api/einrichten", request_type: "{ password: string }", statuses: [{ code: 201 }, { code: 409, error_code: "OWNER_EXISTS" }] },
  ];
  const german = [screen("/"), screen("/bestellen", { title: "Bestellen" }), screen("/anmelden", { calls: ["c-in"] }), screen("/konto-anlegen", { calls: ["c-new"] }), screen("/start", { calls: ["c-first"] }), screen("/verwaltung", { signed_in: true })];

  it("finds sign-in, sign-up, first-run setup and sign-out without English addresses", () => {
    const nav = navPlan(german, contracts);
    const page = (route: string) => nav.pages.find((item) => item.route === route)!;
    expect(nav.publicMenu).toEqual([{ route: "/", words: "Home" }, { route: "/bestellen", words: "Bestellen" }, { route: "/anmelden", words: "Anmelden" }]);
    expect(nav.signOut).toBe(true);
    expect(page("/konto-anlegen").from.join()).toContain('"Konto anlegen" on /anmelden');
    expect(page("/start").from.join()).toContain("while no account exists");
    expect(nav.problems).toEqual([]);
    expect(navLines(nav, "src/App.tsx")[0]).not.toContain('"Sign out"');
  });

  it("links sign-up from sign-in", () => {
    const nav = navPlan([screen("/"), screen("/login"), screen("/register"), screen("/account", { signed_in: true })], [{ route: "/api/logout", method: "POST" }]);
    expect(navLines(nav, "src/App.tsx")).toContain('The page /login has a link "Register" to /register.');
    expect(nav.pages.find((item) => item.route === "/register")!.from.join()).not.toContain("no account exists");
  });

  it("says nothing about a sign-in it cannot recognise", () => {
    const nav = navPlan([screen("/"), screen("/anmelden"), screen("/verwaltung", { signed_in: true })], []);
    expect(nav.problems).toEqual([]);
  });
});

describe("a note in the words of a link", () => {
  const nav = navPlan([screen("/", {}), screen("/owner/setup", { reached_from: [{ from: "/", words: "Set the owner password (shown only before a password exists)" }] }), screen("/prices", { reached_from: [{ from: "/", words: "Prices (EUR)" }] })], []);

  it("is not part of them, and a short bracket is", () => {
    expect(nav.links.map((link) => link.words)).toEqual(["Set the owner password", "Prices (EUR)"]);
  });

  it("is taken out of a journey that carries it", () => {
    const [journey] = linkedJourneys([[{ do: "click", target: "role=link[name=Set the owner password (shown only before a password exists)]" }]], nav);
    expect(journey).toEqual([{ do: "click", target: "role=link[name=Set the owner password]" }]);
  });
});
