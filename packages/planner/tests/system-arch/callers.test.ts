// covers: AREA-PLAN — a page open to anyone is no caller of what only signed-in people may do
import { describe, expect, it } from "vitest";
import { withCallersThatCan } from "../../src/system-arch/protected-reads.js";
import type { SystemSkeleton } from "../../src/system-arch/types.js";

const contract = (id: string, method: string, route: string, codes: number[]) => ({ id, producer: "F-Services", consumers: [], schema: "x", method, route, statuses: codes.map((code) => ({ code, when: "x" })) });
const add = contract("contract:add-service", "POST", "/api/services", [201, 401]);
const list = contract("contract:catalog", "GET", "/api/catalog", [200]);
const page = (route: string, calls: string[], signed_in?: boolean) => ({ route, purpose: "x", states: [], calls, owner: route === "/" ? "F-Book" : "F-Services", ...(signed_in === undefined ? {} : { signed_in }) });
const design = (...screens: ReturnType<typeof page>[]) => ({ auth: { model: "password" }, contracts: [add, list], screens }) as unknown as SystemSkeleton;
const calls = (made: SystemSkeleton) => made.screens!.map((screen) => screen.calls);

describe("the callers of an address that needs a sign-in", () => {
  it("do not include a page open to anyone", () => {
    const made = withCallersThatCan(design(page("/", [add.id, list.id]), page("/staff/services", [add.id], true)));
    expect(calls(made)).toEqual([[list.id], [add.id]]);
  });

  it("move to the feature's signed-in page where none called it", () => {
    const made = withCallersThatCan(design(page("/", [add.id]), page("/staff/services", [list.id], true)));
    expect(calls(made)).toEqual([[], [list.id, add.id]]);
  });

  it("stay where there is no signed-in page to tell from", () => {
    const only = design(page("/", [add.id]));
    expect(withCallersThatCan(only)).toBe(only);
  });
});
