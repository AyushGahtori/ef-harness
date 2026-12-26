// covers: AREA-PLAN — an app with a sign-in has the address that says whether someone is signed in
import { describe, expect, it } from "vitest";
import { navLines, navPlan, navScreens } from "../../src/system-arch/nav.js";
import { withSessionRead } from "../../src/system-arch/session-read.js";
import type { SystemSkeleton } from "../../src/system-arch/types.js";

const signIn = { id: "contract:staff-sign-in", producer: "F-Access", consumers: ["F-Access"], schema: "x", method: "POST", route: "/api/staff/session", request_type: "{ password: string }", response_type: "{ ok: true }", statuses: [{ code: 200, when: "right" }, { code: 401, when: "wrong" }] };
const screens = [
  { route: "/", purpose: "book", states: [], calls: [], owner: "F-Book" },
  { route: "/staff/sign-in", purpose: "sign in", states: [], calls: ["contract:staff-sign-in"], owner: "F-Access" },
  { route: "/staff/day", purpose: "the day", states: [], calls: [], owner: "F-Book", signed_in: true },
];
const design = (extra: Partial<SystemSkeleton> = {}) => ({ auth: { model: "password" }, contracts: [signIn], screens, routes: [], ...extra }) as unknown as SystemSkeleton;

describe("who is signed in", () => {
  it("gets an address beside the sign-in, which whoever draws the menu is told", () => {
    const made = withSessionRead(design());
    const read = made.contracts.at(-1)!;
    expect([read.method, read.route, read.producer, read.response_type]).toEqual(["GET", "/api/staff/session", "F-Access", "{ signedIn: boolean }"]);
    expect(navLines(navPlan(navScreens(made.screens!), made.contracts), "src/App.tsx").join("\n")).toContain("ask GET /api/staff/session");
    expect(withSessionRead(made)).toBe(made);
  });

  it("is not added where the design has one, or nothing is behind a sign-in", () => {
    const own = design({ contracts: [signIn, { ...signIn, id: "contract:me", method: "GET", route: "/api/me", request_type: "" }] });
    expect(withSessionRead(own)).toBe(own);
    const open = design({ screens: screens.slice(0, 1) });
    expect(withSessionRead(open)).toBe(open);
  });
});
