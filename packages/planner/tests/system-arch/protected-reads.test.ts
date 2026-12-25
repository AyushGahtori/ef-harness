// covers: AREA-PLAN — a read that only signed-in pages call says it refuses a stranger, so the built app is asked
import { describe, expect, it } from "vitest";
import { openReads, withRefusedReads } from "../../src/system-arch/protected-reads.js";

const contract = (id: string, method: string, route: string, codes: number[] = [200]) => ({ id, method, route, statuses: codes.map((code) => ({ code, when: "x" })) });
const screen = (route: string, calls: string[], signed_in?: boolean) => ({ route, purpose: "p", owner: "f", states: [], calls, ...(signed_in === undefined ? {} : { signed_in }) });
const skeleton = {
  screens: [screen("/", ["menu"], false), screen("/orders", ["orders", "GET /api/customers", "menu", "add"], true)],
  contracts: [contract("menu", "GET", "/api/menu"), contract("orders", "GET", "/api/orders"), contract("customers", "GET", "/api/customers", [200, 401]), contract("add", "POST", "/api/orders", [201])],
} as never;

describe("a read only signed-in pages call", () => {
  it("is named when its contract lists no 401, and code adds it", () => {
    expect(openReads(skeleton).map((item) => item.id)).toEqual(["orders"]);
    const fixed = withRefusedReads(skeleton);
    expect(openReads(fixed)).toEqual([]);
    expect(fixed.contracts.find((item) => item.id === "orders")!.statuses!.map((item) => item.code)).toEqual([200, 401]);
    expect(fixed.contracts.find((item) => item.id === "menu")!.statuses).toHaveLength(1);
  });
});
