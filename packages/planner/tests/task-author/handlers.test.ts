// covers: AREA-PLAN — one form for route handlers and one signature for each export
import { describe, expect, it } from "vitest";
import { buildingBlocks, handlerMisfits, unnamedHandlers, isRequestHandler, usesStarterRoutes } from "../../src/phase0/handlers.js";
import { linkMisfits } from "../../src/system-arch/nav.js";
import { MAX_TASK_AUTHOR_REPAIRS, authorTasks, settleSignatures, type AuthorWorld, type TaskAuthorNode, type TaskDetail } from "../../src/task-author/index.js";

const OWNER = "requireOwner(db: DatabaseSync, token: string | undefined, nowUtc: string)";

describe("which apps get the form", () => {
  it.each([
    ["web_saas", "Vite React SQLite", true],
    ["web_saas", "Node, SQLite", true],
    ["web_saas", "Next.js 15 React", false],
    ["web_saas", "Express", false],
    ["web_saas", "plain HTML and JavaScript", false],
    ["headless_cli", "Node", false],
    ["brownfield", "Vite React", false],
  ])("%s with %s", (kind, stack, expected) => {
    expect(usesStarterRoutes(kind, stack)).toBe(expected);
  });

  it("says nothing about routes or a database an app does not get", () => {
    expect(buildingBlocks({ database: false, routes: false })).toEqual([]);
    expect(buildingBlocks({ database: true, routes: true }).join("\n")).toContain("GET(request".replace("GET", "METHOD"));
  });
});

describe("what the router can call", () => {
  it.each([
    ["GET(request: Request): Promise<Response>", true],
    ["PATCH(request: Request, context: { params: { orderId: string } }): Promise<Response>", true],
    ["GET(req: { cookie: string | undefined }): { status: 200; body: unknown }", false],
    ["POST(req: { body: string; nowUtc: string }): { status: number }", false],
    ["exported from src/a.ts", true],
  ])("%s", (signature, expected) => {
    expect(isRequestHandler(signature)).toBe(expected);
  });
});

const task = (id: string, dependsOn: readonly string[]) => ({ id, title: id, featureId: "F-App", level: "Mid", type: "leaf", goal: id, writeScope: ["src/a.ts"], files: ["src/a.ts"], dependsOn, checks: [], behaviors: [], contractIds: [], entityIds: [], requirementIds: [], touches: [], exports: [], seedSteps: [], expectedOutputs: [] });
const world = (tasks: ReturnType<typeof task>[], more: Partial<AuthorWorld> = {}): AuthorWorld => ({ tasks, contracts: [], entities: [], rules: [], adrs: [], decisions: [], flows: [], conventions: [], errorEnvelope: "", stack: [], featureRootOf: () => "src", ...more });
const exporting = (name: string, signature: string) => ({ exports: [{ name, kind: "function", signature }] }) as unknown as TaskDetail;

describe("one export, one signature", () => {
  it("gives the tasks that build on a function the signature of its writer", () => {
    const changed = settleSignatures(
      world([task("index", ["guard"]), task("guard", []), task("other", [])]),
      new Map([
        ["index", exporting("requireOwner", `${OWNER}: void`)],
        ["guard", exporting("requireOwner", `${OWNER}: { owner: { email: string } }`)],
        // Nothing to do with the other two: its own function of that name stays.
        ["other", exporting("requireOwner", "requireOwner(): void")],
      ]),
    );
    expect([...changed.keys()]).toEqual(["index"]);
    expect(changed.get("index")!.exports[0]!.signature).toBe(`${OWNER}: { owner: { email: string } }`);
  });

  it("leaves route handlers to their own files", () => {
    const changed = settleSignatures(world([task("a", []), task("b", ["a"])]), new Map([["a", exporting("GET", "GET(request: Request): Response")], ["b", exporting("GET", "GET(): Response")]]));
    expect(changed.size).toBe(0);
  });
});

describe("a handler in another shape", () => {
  const five = [1, 2, 3, 4, 5];
  const answer = {
    schema: "task-detail@1",
    basis: "model",
    scope_steps: five.map((n) => ({ title: `Step ${String(n)}`, file: "src/a.ts", detail: `Write part ${String(n)} of the handler.` })),
    edge_cases: five.map((n) => ({ case: `input ${String(n)} is empty`, handling: "Refuse it with INVALID_INPUT." })),
    invariants: five.slice(0, 3).map((n) => ({ name: `Rule ${String(n)}`, rule: `Part ${String(n)} keeps what it was given.`, source_id: "arch:conventions" })),
    exports: [{ name: "GET", kind: "function", signature: "GET(req: { cookie: string }): { status: number }" }],
    handoff_to: [],
    acceptance: "Running the test of the file shows the answer.",
  };

  it("is named in the repair and, if nothing changes it, corrected by code", async () => {
    const told: string[] = [];
    const node: TaskAuthorNode = {
      fork: () => node,
      prime: () => undefined,
      ask: async () => structuredClone(answer),
      repair: async (violations) => {
        told.push(...violations);
        return { patch: [] };
      },
    };
    const out = await authorTasks({ world: world([task("route", [])], { handlers: true }), port: { open: () => node } });
    expect(told).toHaveLength(MAX_TASK_AUTHOR_REPAIRS);
    expect(told[0]).toContain("a route handler is GET(request: Request");
    expect(out.get("route")!.detail.exports[0]!.signature).toBe("GET(request: Request, context: { params: Record<string, string> }): Promise<Response>");
  });
});

describe("a handler file without a handler", () => {
  const contracts = [{ id: "contract:create-order", producer: "F-Orders", method: "POST", route: "/api/orders" }];
  const own = { featureId: "F-Orders", writeScope: ["src/features/orders/handlers/create-order.ts"], contractIds: ["contract:create-order"] };
  const other = [{ name: "postOrder", signature: "postOrder(db: DatabaseSync, input: OrderInput): HandlerResult" }];

  it("is one message that names the export to make", () => {
    expect(unnamedHandlers(own, contracts, other)).toEqual([expect.stringMatching(/serves POST \/api\/orders.*export POST\(request: Request/)]);
  });
  it("is quiet with a handler, for a store, and for a feature that only calls the address", () => {
    expect(unnamedHandlers(own, contracts, [...other, { name: "POST", signature: "POST(request: Request): Promise<Response>" }])).toEqual([]);
    expect(unnamedHandlers({ ...own, writeScope: ["src/features/orders/order-store.ts"] }, contracts, other)).toEqual([]);
    expect(unnamedHandlers({ ...own, featureId: "F-Menu" }, contracts, other)).toEqual([]);
  });
});

describe("steps that still speak of another shape", () => {
  const route = [{ name: "POST", signature: "POST(request: Request): Promise<Response>" }];
  it.each(["Read req.body and check the name.", "Take the token from req.cookie.", "Use request.params.orderId."])("is said in the repair: %s", (detail) => {
    expect(handlerMisfits(route, [{ detail }])).toEqual([expect.stringContaining("await request.json()")]);
  });
  it("is quiet for the right words, and for a task with no handler", () => {
    expect(handlerMisfits(route, [{ detail: "Read await request.json() and context.params.orderId." }])).toEqual([]);
    expect(handlerMisfits([{ name: "save", signature: "save(req: Draft): void" }], [{ detail: "Read req.body." }])).toEqual([]);
  });
});

describe("a link a page must have", () => {
  const goal = 'Show the shop. It must: The page / has a link "Order for pickup" to /order.';
  it("is asked for in the repair when no step draws it", () => {
    expect(linkMisfits(goal, [{ detail: "List the breads." }])).toEqual([expect.stringContaining('"Order for pickup"')]);
    expect(linkMisfits(goal, [{ detail: 'Add the link "Order for pickup" to /order.' }])).toEqual([]);
    // The wiring task's menu lines are not a page's own must.
    expect(linkMisfits('Draw the menu. The page / has a link "Order for pickup" to /order.', [{ detail: "x" }])).toEqual([]);
  });
});
