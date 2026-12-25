// covers: AREA-PLAN — asking for the state a thing already has gets one answer: the contract's
import { describe, expect, it } from "vitest";
import { authorTasks, type AuthorWorld, type TaskAuthorPort } from "../../src/task-author/index.js";
import { repeatedMoves, saysOtherwise, settleRepeatedMoves } from "../../src/task-author/repeated-moves.js";

const orders = { table: "orders", states: ["new", "ready", "cancelled"] };
const ready = { id: "contract:mark-order-ready", method: "POST", route: "/api/orders/:id/ready", statuses: [{ code: 200, when: "order is ready" }, { code: 404, when: "unknown order" }, { code: 409, errorCode: "INVALID_TRANSITION", when: "order is cancelled and cannot become ready" }] };
const cancel = { id: "contract:cancel-order", method: "POST", route: "/api/orders/:id/cancel", statuses: [{ code: 200, when: "order is cancelled" }, { code: 404, when: "unknown order" }] };
const confirm = { id: "contract:confirm-order", method: "POST", route: "/api/orders/:id/confirm", statuses: [{ code: 200, when: "confirmed" }, { code: 409, errorCode: "ALREADY_CONFIRMED", when: "the order is already confirmed" }] };

describe("doing something twice", () => {
  const moves = repeatedMoves([orders, { table: "orders", states: ["new", "confirmed"] }], [ready, cancel, confirm]);

  it("takes the answer from the contract", () => {
    expect(moves.map((move) => [move.state, move.status])).toEqual([["ready", 200], ["cancelled", 200], ["confirmed", 409]]);
  });

  it("finds task text that answers otherwise", () => {
    const [toReady, , toConfirmed] = moves;
    for (const wrong of ["a second ready mark answers 409 INVALID_TRANSITION", "Marking an already ready order is refused.", "order already marked ready: answer 409", "answer INVALID_TRANSITION when the order is already ready", "a ready order cannot be marked ready again"]) {
      expect(saysOtherwise(wrong, toReady!), wrong).toBe(true);
    }
    for (const right of ["a ready order stays ready and answers 200", "a cancelled order answers 409 INVALID_TRANSITION", "a new order answers 200 with status ready", "a move that the states do not allow is refused", "a ready order can be cancelled"]) {
      expect(saysOtherwise(right, toReady!), right).toBe(false);
    }
    expect(saysOtherwise("an already confirmed order answers 200", toConfirmed!)).toBe(true);
  });

  it("corrects the task and says the one answer to who stores or serves the move", () => {
    const tasks = [
      { id: "store", entityIds: ["entity:Order"], contractIds: ["contract:mark-order-ready", "contract:cancel-order"], behaviors: ["a move that the states do not allow is refused"] },
      { id: "api", entityIds: [], contractIds: ["contract:mark-order-ready"], behaviors: ["an unknown order answers 404", "marking a ready order again answers 409 INVALID_TRANSITION"] },
      { id: "page", entityIds: [], contractIds: ["contract:mark-order-ready"], behaviors: ["a new order shows a Mark ready button"] },
    ];
    const settled = settleRepeatedMoves(tasks, moves, () => "entity:Order");
    expect(settled.tasks[0]!.behaviors).toEqual(["a move that the states do not allow is refused", "asking again to make a ready order ready is not a move: it answers 200 and changes nothing", "asking again to make a cancelled order cancelled is not a move: it answers 200 and changes nothing"]);
    expect(settled.tasks[1]!.behaviors).toEqual(["an unknown order answers 404", "marking a ready order again answers 200", "asking again to make a ready order ready is not a move: it answers 200 and changes nothing"]);
    expect(settled.tasks[2]).toBe(tasks[2]);
    expect(settled.changed).toEqual(["store", "api"]);
    expect(settleRepeatedMoves(settled.tasks, moves, () => "entity:Order").changed).toEqual([]);
  });

  it.each([
    "Changing the time of a cancelled booking is refused with 409.",
    "A cancelled booking cannot be paid: it answers 409 BOOKING_CANCELLED.",
    "A booking that is already cancelled cannot be paid: it answers 409 BOOKING_CANCELLED.",
    "Eine stornierte Buchung kann nicht bezahlt werden: 409.",
    "The list shows the booking.",
  ])("leaves a line about something else as it is: %s", (line) => {
    const bookings = repeatedMoves([{ table: "bookings", states: ["booked", "cancelled"] }], [{ id: "c", method: "POST", route: "/api/bookings/:id/cancel", statuses: [{ code: 200, when: "cancelled" }] }]);
    const out = settleRepeatedMoves([{ id: "t", contractIds: ["c"], behaviors: [line] }], bookings, () => undefined);
    expect(out.tasks[0]!.behaviors![0]).toBe(line);
  });

  it("sends back a written task whose edge case gives the other answer", async () => {
    const world: AuthorWorld = {
      tasks: [{ id: "api", title: "api", featureId: "F-Orders", level: "Junior", type: "leaf", goal: "Mark an order ready.", writeScope: ["src/ready.ts"], files: ["src/ready.ts"], dependsOn: [], checks: [], behaviors: [], contractIds: [ready.id], entityIds: ["entity:Order"], requirementIds: [], touches: [], exports: [], seedSteps: [], expectedOutputs: [] }],
      contracts: [{ ...ready, producer: "F-Orders", consumers: [], schema: "" }],
      entities: [{ id: "entity:Order", table: "orders", owner: "F-Orders", columns: [], stateMachine: { column: "status", states: orders.states, transitions: [] } }],
      rules: [], adrs: [], decisions: [], flows: [], conventions: [], errorEnvelope: "", stack: [], featureRootOf: () => "src",
    };
    const told: string[] = [];
    const edge = (name: string, handling: string) => ({ case: name, handling });
    const answer = { edge_cases: [edge("order already ready", "answer 409 INVALID_TRANSITION"), edge("unknown order", "answer 404"), edge("cancelled order", "answer 409"), edge("save failed", "answer 500")] };
    const node = { fork: () => node, prime: () => undefined, ask: async () => ({ scope_steps: [1, 2, 3, 4, 5].map((n) => ({ title: `Step ${String(n)}`, file: "src/ready.ts", detail: "Write this part of the handler that marks the order ready." })), acceptance: "The order is ready.", ...answer, invariants: [1, 2, 3].map((n) => ({ name: `Rule ${String(n)}`, rule: `The status is stored ${String(n)}.`, source_id: "arch:topology" })), exports: [], handoff_to: [] }), repair: async (problems: readonly string[]) => { told.push(...problems); return null; } };
    await authorTasks({ world, port: { open: () => node } as TaskAuthorPort });
    expect(told.join(" ")).toContain("contradicts the contract: asking again to make a ready order ready is not a move");
  });
});
