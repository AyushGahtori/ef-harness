// covers: AREA-PLAN — no sign-in opens every page, a status is corrected only when exact, only marked rules are EF's
import { describe, expect, it } from "vitest";
import { lostLifecycles, markCodeRules, protectManagers, withoutCodeWritten, type ProductPlan } from "../../src/product-plan/index.js";
import { settleRepeatedMoves, type RepeatedMove } from "../../src/task-author/repeated-moves.js";
import { navPlan, navScreens } from "../../src/system-arch/nav.js";
import { openScreens, withoutSignIn } from "../../src/system-arch/not-needed.js";
import { openReads } from "../../src/system-arch/protected-reads.js";
import type { SystemSkeleton } from "../../src/system-arch/types.js";

const skeleton = (model: string) =>
  ({
    auth: { model, tenant: "none", session: "", contract_id: "contract:auth-session" },
    seams: [], routes: [],
    contracts: [{ id: "c-set", method: "GET", route: "/api/settings", statuses: [{ code: 200 }] }],
    screens: [{ route: "/", purpose: "entries", calls: [] }, { route: "/settings", purpose: "reminder time", calls: ["c-set"], signed_in: true }],
  }) as unknown as SystemSkeleton;

describe("an app without a sign-in", () => {
  it.each([["taken out by EF", withoutSignIn(skeleton("password"))], ["said by the architect", openScreens(skeleton("none"))]])("has only public pages (%s)", (_how, made) => {
    const nav = navPlan(navScreens(made.screens!), made.contracts);
    expect(nav.pages.some((page) => page.signedIn)).toBe(false);
    expect(nav.publicMenu.map((item) => item.route)).toContain("/settings");
    expect(openReads(made)).toEqual([]);
  });

  it("asks no read for a 401 even before the screens are opened", () => {
    expect(openReads(skeleton("none"))).toEqual([]);
    expect(openReads(skeleton("password"))).toHaveLength(1);
  });
});

describe("a status that cannot be corrected exactly is left", () => {
  const move: RepeatedMove = { contractId: "C1", table: "bookings", noun: "booking", state: "cancelled", verb: "cancel", status: 200 };
  it.each([
    "Another member's booking answers 404, cancelling an already cancelled booking answers 409.",
    "Cancelling an already cancelled booking without a sign-in answers 401.",
    "Cancelling an already cancelled booking of another member answers 403.",
  ])("%s", (line) => {
    const out = settleRepeatedMoves([{ id: "T", contractIds: ["C1"], behaviors: [line] }], [move], () => undefined);
    expect(out.tasks[0]!.behaviors![0]).toBe(line);
    expect(out.left.map((item) => [item.task, item.line])).toEqual([["T", line]]);
  });

  it("is still corrected where the sentence holds one status", () => {
    const out = settleRepeatedMoves([{ id: "T", contractIds: ["C1"], behaviors: ["Cancelling an already cancelled booking answers 409."] }], [move], () => undefined);
    expect(out.tasks[0]!.behaviors![0]).toContain("answers 200");
    expect(out.left).toEqual([]);
  });
});

const plan = (more: Partial<ProductPlan> = {}): ProductPlan =>
  ({
    problem: "", success: "", nothing_left_out: "",
    actors: [{ name: "member", wants: "", signs_in: true }, { name: "board", wants: "", signs_in: false }],
    capabilities: [], lifecycles: [], rules: [], assumptions: [], settled_conflicts: [], managed_by: ["board"],
    permissions: [
      { actor: "member", action: "see", object: "events", reaches: "shared_view", capability: [], allowed: true },
      { actor: "board", action: "change", object: "events", reaches: "shared_change", capability: [], allowed: true },
    ],
    ...more,
  }) as ProductPlan;

describe("only a marked rule is EF's", () => {
  const owners = [
    { id: "RULE-reset-password", text: "A member who forgot the password gets a new one by e-mail.", basis: ["proposed"] },
    { id: "RULE-wifi-password", text: "The club Wi-Fi password is shown to members only.", basis: ["proposed"] },
  ];
  it("keeps the owner's rules whose ids end like EF's", () => {
    const ids = protectManagers(plan({ rules: owners }), [""]).rules.map((rule) => rule.id);
    expect(ids).toEqual(expect.arrayContaining(["RULE-reset-password", "RULE-wifi-password", "RULE-board-password"]));
  });

  it.each([
    ["password", "The pages of the board ask for a password first: without it nothing on them is shown or changed. The board chooses it when the app is first set up."],
    ["setup-code", "The first password of the board is accepted only together with the setup code the server prints in its log when it first starts; the setup page asks for it and says where to find it."],
    ["setup-code", "The first password of the board is accepted only together with the setup code the server prints in its log, checked with isSetupCode (src/http/router.ts); the setup page asks for it and says to look in the server's log."],
    ["first-password", "The first password of the board is accepted from the computer the app runs on and from nowhere else (checked with fromThisComputer); the page says so and tells them to open it there."],
  ])("marks a stored %s rule by EF's own wording", (kind, text) => {
    const stored = plan({ rules: [...owners, { id: `RULE-board-${kind}`, text, basis: ["proposed"] }] });
    expect(withoutCodeWritten(markCodeRules(stored)).rules.map((rule) => rule.id)).toEqual(["RULE-reset-password", "RULE-wifi-password"]);
  });

  it("keeps an owner's rule that has EF's id, and writes its own beside it", () => {
    const mine = { id: "RULE-board-password", text: "Board members pick a password of twelve letters.", basis: ["proposed"] };
    const made = protectManagers(plan({ rules: [mine] }), [""]);
    expect(made.rules.map((rule) => rule.text)).toContain(mine.text);
    expect(made.rules.some((rule) => rule.by_code === true && rule.text.startsWith("The pages of the board ask"))).toBe(true);
    expect(protectManagers(made, [""]).rules).toEqual(made.rules);
  });
});

describe("removed covers what it names", () => {
  const old = { thing: "order", states: ["new", "paid", "shipped"], moves: [{ from: "new", to: "paid", actor: "a" }, { from: "paid", to: "shipped", actor: "a" }], basis: ["D1"] };
  const lost = (now: unknown[], ids: string[]) =>
    lostLifecycles([old], { lifecycles: now } as unknown as ProductPlan, { decisions: [{ id: "D1" }, { id: "D2" }], changed: new Set(["D2"]), removed: ids.map((id) => ({ id, by: "D2" })), exclusions: [] } as never);
  const now = { ...old, states: ["new"], moves: [] };

  it("still reports every lost state when only the thing is named", () => {
    expect(lost([now], ["order"])[0]!.states).toEqual(["paid", "shipped"]);
  });
  it("lets go of the state named, with its moves, and of the move named", () => {
    expect(lost([now], ["order: paid"])[0]!.states).toEqual(["shipped"]);
    const moved = lost([{ ...old, moves: [] }], ["order: new -> paid"]);
    expect(moved[0]!.moves).toEqual([old.moves[1]]);
  });
  it("lets the whole thing go when it is named and gone, not when only a state is named", () => {
    expect(lost([], ["order"])).toEqual([]);
    expect(lost([], ["order: paid"])).toHaveLength(1);
  });
});
