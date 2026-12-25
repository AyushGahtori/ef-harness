// covers: AREA-PLAN — a task text that names another field or answer than the contract it builds is found
import { describe, expect, it } from "vitest";
import { authorTasks, type AuthorWorld, type TaskAuthorPort } from "../../src/task-author/index.js";
import { contractWords } from "../../src/task-author/contract-words.js";

const status = { id: "contract:change-order-status", method: "PUT", route: "/api/owner/orders/{id}/status", requestType: "{ to: 'ready' | 'cancelled' }", statuses: [{ code: 200, when: "changed" }, { code: 409, errorCode: "INVALID_STATE_MOVE", when: "not allowed" }] };
const list = { id: "contract:list-orders", method: "GET", route: "/api/owner/orders", requestType: "void" };
const found = (text: string) => contractWords([text], [list, status], [list, status]).map((misfit) => misfit.truth);

describe("task text beside the contract", () => {
  it("names a body field the contract does not take", () => {
    const truth = ["PUT /api/owner/orders/{id}/status takes { to }"];
    expect(found("handleStatus(db: DatabaseSync, id: string, request: {signedIn: boolean; body: {status: string}; nowIso: string}): {status: number; body: object}")).toEqual(truth);
    expect(found('Mark ready sends PUT /api/owner/orders/{id}/status with {status: "ready"}.')).toEqual(truth);
    expect(found('Mark ready sends PUT /api/owner/orders/{id}/status with {to: "ready"}.')).toEqual([]);
    expect(found("handleStatus(request: {body: {to: string}}): {status: number; body: object}")).toEqual([]);
  });

  it("does not read the body of an answer as the body that is sent", () => {
    for (const text of [
      "ownerSignOut(db: DatabaseSync): {status: 200; body: {signedIn: false}; clearCookie: true}",
      "listOrders(db: DatabaseSync): {status: 200; body: {orders: Order[]}} | {status: 503; body: {error: {code: string}}}",
      "read(): Promise<{body: {orders: Order[]}}>",
      "On success answer {status: 200; body: {orders: OwnerOrder[]}}.",
      "The response body: {orders} is sorted.",
      "PUT /api/owner/orders/{id}/status answers 200 with {changed: true}.",
    ]) expect(found(text), text).toEqual([]);
    expect(found("The request body: {state: 'ready'} is sent.")).toEqual(["PUT /api/owner/orders/{id}/status takes { to }"]);
  });

  it("quotes the text at fault and says why", () => {
    const [misfit] = contractWords(['Send PUT /api/owner/orders/{id}/status with {status: "ready"}.'], [status], [status]);
    expect(misfit?.said).toContain('with {status: "ready"}');
    expect(misfit?.why).toBe("it sends status, which the contract does not take");
  });

  it("pairs an error code with another number", () => {
    expect(found("A second move answers 400 INVALID_STATE_MOVE.")).toEqual(["INVALID_STATE_MOVE answers 409"]);
    expect(found("A second move answers 409 INVALID_STATE_MOVE, a bad body 400 INVALID_INPUT.")).toEqual([]);
  });

  it("reads an answer's field under another name", () => {
    const tasks = { id: "contract:list-tasks", method: "GET", route: "/api/tasks", responseType: "{ tasks: { id: string; dueOn: string | null; isLate: boolean }[] }" };
    const said = (text: string) => contractWords([text], [tasks], [tasks]).map((misfit) => misfit.truth);
    const truth = ["GET /api/tasks answers { tasks: { id, dueOn, isLate } }"];
    expect(said("Show the word Late when task.late is true.")).toEqual(truth);
    expect(said("For each row from listTasks, set late: isLate(row.due_on, row.status, today).")).toEqual(truth);
    expect(said("Show the word Late when task.isLate is true; keep tasks.length and task.title.")).toEqual([]);
  });

  it("sends the task back, and says the contract in the task when it is not mended", async () => {
    const sentBack: string[] = [];
    const detail = {
      scope_steps: Array.from({ length: 5 }, (_, i) => ({ title: `Step ${String(i)}`, file: "src/a.ts", detail: i === 0 ? 'Send PUT /api/owner/orders/{id}/status with {status: "ready"}.' : "Keep it small." })),
      edge_cases: Array.from({ length: 4 }, (_, i) => ({ case: `case ${String(i)}`, handling: "shown to the person" })),
      invariants: Array.from({ length: 3 }, (_, i) => ({ name: `n${String(i)}`, rule: "kept", source_id: status.id })),
      exports: [],
      handoff_to: [],
      acceptance: "It works.",
    };
    const port: TaskAuthorPort = {
      open: () => {
        const node = {
          fork: () => node,
          prime: () => undefined,
          ask: async () => detail as Record<string, unknown>,
          repair: async (violations: readonly string[]) => {
            sentBack.push(...violations);
            return { patch: [] };
          },
        };
        return node;
      },
    };
    const world: AuthorWorld = {
      tasks: [{ id: "page", title: "page", featureId: "F", level: "Junior", type: "leaf", goal: "Show the orders.", writeScope: ["src/a.ts"], files: ["src/a.ts"], dependsOn: [], checks: [], behaviors: [], contractIds: [status.id], entityIds: [], requirementIds: [], touches: [], exports: [], seedSteps: [], expectedOutputs: [] }],
      contracts: [{ ...status, producer: "F", consumers: [], schema: "" }],
      entities: [], rules: [], adrs: [], decisions: [], flows: [], conventions: [], errorEnvelope: "", stack: [], featureRootOf: () => "src",
    };
    const [authored] = [...(await authorTasks({ world, port })).values()];
    expect(sentBack[0]).toContain("takes { to }");
    expect(authored?.basis).toBe("model");
    expect(authored?.detail.invariants.at(-1)?.rule).toContain("takes { to }");
  });
});
