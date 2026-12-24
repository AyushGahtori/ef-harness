// covers: AREA-AUDIT — outcome steps parse, old plans still parse, unproven behaviour is listed and cheap proofs are added
import { describe, expect, it } from "vitest";
import { impossibleSteps, journeyGaps, requiredBehaviours, strengthenJourney } from "../../src/feature-plan/journey-coverage.js";
import { parseJourneySteps, type JourneyStep } from "../../src/feature-plan/journey-steps.js";

const requirement = (text: string) => [{ id: "REQ-1", text }];
const behaviours = (text: string): string[] => requiredBehaviours(requirement(text)).map((item) => item.subject ?? item.behaviour).sort();
const add: JourneyStep[] = [
  { do: "goto", path: "/" },
  { do: "fill", target: "label=Title", value: "Dune" },
  { do: "click", target: "role=button[name=Add]" },
  { do: "expectText", text: "Dune" },
];

describe("journey steps", () => {
  it("keeps an old plan as it was", () => {
    const old = [...add, { do: "reload" }, { do: "request", method: "GET", path: "/api/books" }, { do: "expectStatus", status: 200 }];
    expect(parseJourneySteps(old)).toEqual(old);
  });

  it("reads each outcome step", () => {
    const steps = [
      { do: "expectNoText", text: "Dune" },
      { do: "expectGone", target: "testid=draft" },
      { do: "expectChecked", target: "role=checkbox", checked: false },
      { do: "expectValue", target: "label=Title", value: "" },
      { do: "expectCount", target: "li", count: 0 },
      { do: "expectOrder", texts: ["a", "b"] },
      { do: "request", method: "GET", path: "/api/me", cookie: "before" },
      { do: "expectNoBody", contains: "Dune" },
      { do: "run", args: ["--file", "a.csv"], files: { "a.csv": "x\n" } },
      { do: "expectExit", code: 0 },
    ];
    expect(parseJourneySteps(steps)).toEqual(steps);
  });

  it("drops a journey whose step cannot be run safely", () => {
    for (const step of [
      { do: "expectChecked", target: "role=checkbox" },
      { do: "expectCount", target: "li", count: -1 },
      { do: "expectOrder", texts: ["only one"] },
      { do: "run", args: [], files: { "../outside.txt": "x" } },
      { do: "run", args: [], files: { "..": "x" } },
      { do: "run", args: [1] },
      { do: "run", args: ["--out", "../outside.txt"] },
      { do: "run", args: ["--out=C:/outside.txt"] },
      { do: "expectExit" },
    ]) {
      expect(parseJourneySteps([{ do: "expectText", text: "a" }, step])).toEqual([]);
    }
  });
});

describe("what a journey has to prove", () => {
  it("reads the behaviours and options out of the requirements", () => {
    expect(behaviours("Users can add, edit and delete books, and tick a book off.")).toEqual(["change", "create", "delete", "tick"]);
    expect(behaviours("Search, filter and sort the list newest first.")).toEqual(["filter", "search", "sort"]);
    expect(behaviours("Users sign in and log out.")).toEqual(["signIn", "signOut"]);
    expect(behaviours("Support --help, --tax and GET /api/books?author=.")).toEqual(["--tax", "?author="]);
    expect(behaviours("A book cannot be deleted while it is lent.")).toEqual([]);
    expect(behaviours("Users can add, update and remove items.")).toEqual(["change", "create", "delete"]);
  });

  it("asks only an app with a way in to prove signing in", () => {
    for (const text of ["Users register and sign in with a password.", "Only signed-in users see bookmarks.", "The login form rejects a wrong password."]) {
      expect(behaviours(text), text).toContain("signIn");
    }
    for (const text of ["Task titles are never logged in plain text.", "Errors are logged in the console.", "No login is needed.", "The app works without users signing in."]) {
      expect(behaviours(text), text).not.toContain("signIn");
    }
  });

  it("names nothing the app never offered", () => {
    for (const text of ["The count updates as the list changes.", "Changes are saved.", "Surrounding spaces are removed.", "The theme can be toggled.", "No editing is needed."]) {
      expect(behaviours(text), text).toEqual([]);
    }
  });

  it("lists what is not proven, in plain words", () => {
    const gaps = journeyGaps(requirement("Users can add and delete books. Books are saved."), add);
    expect(gaps.map((gap) => gap.phrase)).toEqual(["that what is added is saved", "that deleting works"]);
  });

  it("is satisfied by a second look after a reload, and by the others staying after a delete", () => {
    const steps: JourneyStep[] = [
      ...add,
      { do: "reload" },
      { do: "expectText", text: "Dune" },
      { do: "click", target: "role=button[name=Delete Emma]" },
      { do: "expectNoText", text: "Emma" },
      { do: "expectText", text: "Dune" },
      { do: "reload" },
      { do: "expectNoText", text: "Emma" },
    ];
    expect(journeyGaps(requirement("Users can add and delete books. Books are saved."), steps)).toEqual([]);
  });

  it("names a button that is pressed and never looked at", () => {
    const gaps = journeyGaps(requirement("Show the books."), [...add, { do: "click", target: "role=button[name=Export]" }]);
    expect(gaps.map((gap) => gap.phrase)).toEqual(['what "Export" does']);
  });

  it("adds a second look only where the requirements say the data is kept", () => {
    expect(strengthenJourney(requirement("Add a book. It is saved."), add).slice(add.length)).toEqual([{ do: "reload" }, { do: "expectText", text: "Dune" }]);
    expect(strengthenJourney(requirement("Add two numbers."), add)).toEqual(add);
  });

  it("tries the cookie from before after a sign-out by request", () => {
    const steps: JourneyStep[] = [
      { do: "request", method: "GET", path: "/api/me" },
      { do: "expectBody", contains: "ann@x.test" },
      { do: "request", method: "POST", path: "/api/logout" },
      { do: "expectStatus", status: 200 },
    ];
    const stronger = strengthenJourney(requirement("Sign out."), steps);
    expect(stronger.slice(steps.length)).toEqual([
      { do: "request", method: "GET", path: "/api/me", cookie: "before" },
      { do: "expectNoBody", contains: "ann@x.test" },
    ]);
    expect(journeyGaps(requirement("Sign out."), stronger)).toEqual([]);
  });
});

describe("journey sessions", () => {
  const say = (path: string, body = '{"title":"Yoga"}') =>
    impossibleSteps(parseJourneySteps([{ do: "request", method: "POST", path, body }, { do: "expectStatus", status: 201 }]), [], ["/register"]).filter((line) => line.includes("signs in"));

  it("are a sign-in only under an auth path or with a password", () => {
    expect(say("/api/sessions")).toEqual([]);
    expect(say("/api/classes/sessions")).toEqual([]);
    expect(say("/api/auth/session")).toHaveLength(1);
    expect(say("/api/sessions", '{"email":"a@b.c","password":"x"}')).toHaveLength(1);
    expect(say("/api/login")).toHaveLength(1);
  });
});
