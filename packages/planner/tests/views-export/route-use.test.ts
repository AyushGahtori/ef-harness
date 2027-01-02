// covers: AREA-PLAN — the address table says the real sign-in rule and the pages that really call each address
import { describe, expect, it } from "vitest";
import { assembleGoldPlan } from "../../src/views-export/gold-plans/assemble.js";
import { renderArchitectureMd } from "../../src/views-export/gold-plans/render-architecture-md.js";
import { renderApiReference } from "../../src/views-export/gold-plans/render-reference-docs.js";
import { makesContract, signInRule } from "../../src/views-export/gold-plans/route-use.js";
import type { GoldContract, GoldPlanInput, GoldTask } from "../../src/views-export/gold-plans/types.js";

const node = (id: string, kind: string, fields: Record<string, unknown>) => ({ id, kind, title: id, text: "", status: "active", fields });
const contract = (id: string, method: string, route: string, statuses: unknown[]) =>
  node(id, "contract", { owner: "F-Orders", consumers: ["F-Owner"], method, route, statuses });

const input: GoldPlanInput = {
  nodes: [
    node("F-Orders", "feature", {}),
    node("F-Owner", "feature", {}),
    contract("contract:list-orders", "GET", "/api/orders", [{ code: 401, error_code: "UNAUTHENTICATED", when: "no owner session" }]),
    contract("contract:sign-in", "POST", "/api/sign-in", [{ code: 401, error_code: "BAD_PASSWORD", when: "wrong password" }]),
    contract("contract:menu", "GET", "/api/menu", [{ code: 200, when: "listed" }]),
    node("screen:orders", "arch_node", { arch_role: "screen", route: "/owner/orders", purpose: "See orders", states: ["ready"], calls: ["contract:list-orders"], screen_owner: "F-Orders" }),
    node("screen:sign-in", "arch_node", { arch_role: "screen", route: "/owner/sign-in", purpose: "Sign in", states: ["ready"], calls: ["contract:sign-in"], screen_owner: "F-Owner" }),
  ],
  draft: null,
  featurePlans: [],
  tasks: [],
};

describe("who calls an address and who may", () => {
  const plan = assembleGoldPlan(input);

  it("names the pages and the sign-in rule in the table and in docs/api.md", () => {
    const md = renderArchitectureMd(plan);
    expect(md).toContain("| GET | /api/orders | /owner/orders | signed in |");
    expect(md).toContain("| POST | /api/sign-in | /owner/sign-in | anyone, it checks the password |");
    expect(md).toContain("| GET | /api/menu | no page of this plan | anyone |");
    expect(md).not.toContain("not recorded");
    const api = renderApiReference(plan).map((file) => file.body).join("\n");
    expect(api).toContain("Called by: /owner/orders");
    expect(api).toContain("Sign-in: signed in");
  });

  it("gives the diagrams the features whose pages call, not the ones the design listed", () => {
    expect(plan.contracts.map((item) => [item.id, item.consumers])).toEqual(
      expect.arrayContaining([["contract:list-orders", ["F-Orders"]], ["contract:menu", []]]),
    );
  });

  it("says when an address is refused for another reason", () => {
    expect(signInRule({ statuses: [{ code: 403, errorCode: "FORBIDDEN", when: "not from this computer." }] })).toBe("anyone; refused when not from this computer");
  });
});

describe("who builds an address", () => {
  const orders = { id: "contract:list-orders", producer: "F-Orders", route: "/api/orders" } as GoldContract;
  const task = (id: string, featureId: string, files: string[]) => ({ id, featureId, writeScope: [...files, `tests/${id}.test.ts`], contractIds: [orders.id] }) as unknown as GoldTask;
  const api = task("orders-api", "F-Orders", ["src/orders/api.ts"]);
  const page = task("orders-page", "F-Orders", ["src/orders/ui/page.tsx"]);

  it("is the task that answers it, not the page of the same feature that calls it", () => {
    expect(makesContract(api, orders, [api, page])).toBe(true);
    expect(makesContract(page, orders, [api, page])).toBe(false);
    expect(makesContract(task("owner-api", "F-Owner", ["src/owner/api.ts"]), orders, [api])).toBe(false);
  });

  it("is the page's task when that one does both", () => {
    expect(makesContract(page, orders, [page])).toBe(true);
  });
});
