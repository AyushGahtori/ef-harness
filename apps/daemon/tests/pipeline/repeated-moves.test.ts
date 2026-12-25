// covers: AREA-PLAN — the plan's tasks say what the contract says about doing a move twice
import { describe, expect, it } from "vitest";
import { settlePlanMoves } from "../../src/pipeline/plan-moves.js";

const stateDb = {
  writer: { all: () => [{ fields: JSON.stringify({ arch_role: "state_machine", table: "orders", entity: "entity:Order", states: ["new", "ready", "cancelled"] }) }] },
  setMeta: () => undefined,
} as never;
const contract = { id: "contract:mark-order-ready", featureId: "F-Orders", title: "Ready", entryPoint: "", schemaName: "", method: "POST", route: "/api/orders/:id/ready", statuses: [{ code: 200, when: "order is ready" }] };
const task = (id: string, behaviors: string[]) => ({ id, behaviors, contractIds: [contract.id], entityIds: [] });

describe("a move made twice, in the plan", () => {
  it("gives the contract's answer in place of the task's own", () => {
    const plans = [{ featureId: "F-Orders", tasks: [task("api", ["marking a ready order again answers 409 INVALID_TRANSITION"])], integration: task("join", ["the parts work together"]) }] as never;
    const settled = settlePlanMoves(stateDb, plans, [contract]);
    expect((settled.plans[0]!.tasks[0] as { behaviors: string[] }).behaviors).toEqual(["marking a ready order again answers 200", "asking again to make a ready order ready is not a move: it answers 200 and changes nothing"]);
    expect(settled.changed).toEqual(["api"]);
  });
});
