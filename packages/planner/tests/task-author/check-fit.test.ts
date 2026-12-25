// covers: AREA-PLAN — a unit check is compared with the signature of the function it calls, as the runner calls it
import { describe, expect, it } from "vitest";
import { fitCheck, misfits, parseSignature, signatureFor, type FitCheck } from "../../src/task-author/check-fit.js";
import { MAX_TASK_AUTHOR_REPAIRS, authorTasks, buildTaskContextPacket, type AuthorCheck, type AuthorWorld, type TaskAuthorNode, type TaskAuthorPort } from "../../src/task-author/index.js";

/** One leaf task with one check. */
function worldWith(one: AuthorCheck): AuthorWorld {
  const task = { id: "t-1", title: "One", featureId: "F-App", level: "Mid", type: "leaf", goal: "One function", writeScope: ["src/a.ts"], files: ["src/a.ts"], dependsOn: [], checks: [one], behaviors: [], contractIds: [], entityIds: [], requirementIds: [], touches: [], exports: [one.exportName!], seedSteps: [], expectedOutputs: [] };
  return { tasks: [task], contracts: [], entities: [], rules: [], adrs: [], decisions: [], flows: [], conventions: [], errorEnvelope: "", stack: [], featureRootOf: () => "src" };
}

/** A model that answers once and repairs with the same patch each time; what it was told is kept. */
function fakePort(answer: unknown, patch: readonly unknown[], told: string[][]): TaskAuthorPort {
  const node: TaskAuthorNode = {
    fork: () => node,
    prime: () => undefined,
    ask: async () => structuredClone(answer) as Record<string, unknown>,
    repair: async (violations) => {
      told.push([...violations]);
      return { patch };
    },
  };
  return { open: () => node };
}

const check = (exportName: string, input: string, expected: string, assertion = ""): FitCheck => ({ id: `check-${exportName}`, kind: "unit", exportName, input, expected, assertion });

/** The eight checks of the bakery plan, each with the signature its task author wrote. */
const BAKERY: readonly (readonly [FitCheck, string, string | null])[] = [
  [check("findProductById", '["missing-product-id"]', "null", "expect(result).toBeNull()"), "findProductById(db: DatabaseSync, id: string): Product | null", null],
  [check("requireOwner", '[""]', "throws AUTH_REQUIRED"), "requireOwner(db: DatabaseSync, token: string | undefined, nowUtc: string): { owner: { email: string } }", null],
  [check("listActiveOrders", "[]", "[]", "expect(result).toEqual([])"), "listActiveOrders(db: DatabaseSync): { orders: ActiveOrder[]; truncated: boolean }", "returns"],
  [check("checkStatusMove", '["placed","collected"]', "throws INVALID_TRANSITION"), "checkStatusMove(from: OrderStatus, to: OrderStatus): void", null],
  [check("validatePickupAt", '["2026-12-26T10:00"]', "true", "expect(result).toBe(true)"), "validatePickupAt(text: string): string", "returns string"],
  [check("findOrderByIdempotencyKey", '["missing-idempotency-key"]', "null"), "findOrderByIdempotencyKey(db: DatabaseSync, key: string): PlacedOrder | null", null],
  [check("placeOrder", "[]", "throws INVALID_INPUT"), "placeOrder(db: DatabaseSync, input: unknown, idempotencyKey: string, nowUtc: string): { order: PlacedOrder; created: boolean }", null],
  [check("signIn", '["owner@example.com","wrong-password-0"]', "throws AUTH_REQUIRED"), "signIn(db: DatabaseSync, email: string, password: string, nowUtc: string): { token: string; expiresAt: string }", null],
];

describe("the bakery's checks against their signatures", () => {
  it.each(BAKERY)("$0.exportName", (item, signature, wrong) => {
    const why = misfits(item, parseSignature(signature)!);
    if (wrong === null) expect(why).toEqual([]);
    else expect(why.join(" ")).toContain(wrong);
  });
});

describe("what a check is compared with", () => {
  const of = (signature: string, input: string, expected: string) => misfits(check("f", input, expected), parseSignature(signature)!);

  it.each([
    ["f(a: string): void", '["x","y"]', "throws BAD", "passes 2 values but it takes 1"],
    ["f(a: string, b: number): void", '["x"]', "throws BAD", "no value for b"],
    ["f(a: number): number", '["5"]', "5", 'passes "5" for a'],
    ["f(a: string[]): boolean", "[[1]]", "true", "for a, which is string[]"],
    ["f(a: { id: string }): boolean", '["x"]', "true", "for a"],
    ["f(): string", "[]", "null", "returns string"],
    ["f(): never", "[]", "1", "never returns"],
    ["async function f(a: string): Promise<boolean>", '["x"]', '"yes"', "returns Promise<boolean>"],
  ])("finds: %s with %s", (signature, input, expected, why) => {
    expect(of(signature, input, expected).join(" ")).toContain(why);
  });

  it.each([
    ["f(a: string, b?: number): void", '["x"]', "throws BAD"],
    ["f(a: string, nowIso: string): string", '["x"]', '"y"'],
    ["f(database: Db, ...rest: string[]): number", '["x","y"]', "2"],
    ["f(a: Draft): Result", "[5]", "true"],
    ["f(a: string | number): Promise<{ ok: boolean } | null>", "[5]", "null"],
    ["f(a: (x: string) => void, b = 2): 'on' | 'off'", '["x"]', '"on"'],
    ["exported from src/f.ts", '["x"]', "true"],
    ["f(a: string): string", "call f with a long name", "true and more"],
    ["f(a: string): boolean", '[5]', "throws INVALID_INPUT"],
  ])("finds nothing: %s with %s", (signature, input, expected) => {
    const parsed = parseSignature(signature);
    expect(parsed === null ? [] : misfits(check("f", input, expected), parsed)).toEqual([]);
  });

  it("leaves an assertion that looks at one part to the runner", () => {
    expect(misfits(check("f", "[]", "[]", "expect(result.orders).toEqual([])"), parseSignature("f(): { orders: string[] }")!)).toEqual([]);
  });
});

describe("only a check that can never pass is weakened", () => {
  const fitted = (input: string, expected: string, signature: string) => fitCheck(check("f", input, expected), parseSignature(signature)!);

  it.each([
    ["no cookie", "", "401", "GET(request: Request, context: { params: Record<string, string> }): Promise<Response>"],
    ["a cookie", '[{"cookie":"session=1"}]', "200", "GET(request: Request, context: { params: Record<string, string> }): Promise<Response>"],
    ["a body", '[{"body":{"title":""}}]', "400", "POST(request: Request): Promise<Response>"],
    ["a Next.js handler", '[{"cookie":"s=1"}]', "200", "GET(request: NextRequest): Promise<NextResponse>"],
  ])("leaves a route handler check alone: %s", (_what, input, expected, signature) => {
    expect(misfits(check("f", input, expected), parseSignature(signature)!)).toEqual([]);
    expect(fitted(input, expected, signature)).toBeNull();
  });

  it.each([
    ["an argument of another type", "[5]", '"A"', "f(text: string): string"],
    ["a value that is missing", "[]", "3", "f(left: number): number"],
    ["a string for an object", '["x"]', "false", "f(draft: { id: string }): boolean"],
    ["a status in an object answer", "[]", "401", "f(): { status: number; body: unknown }"],
    ["a shape of type names", "[]", '{"$type":"string"}', "f(): string"],
  ])("keeps the check on %s", (_what, input, expected, signature) => {
    expect(fitted(input, expected, signature)).toBeNull();
  });

  it.each(['[{}, "Dune"]', '["db", "Dune"]', '[null, "Dune"]'])("reads the database stand-in of %s as the runner does", (input) => {
    expect(misfits(check("f", input, '"Dune"'), parseSignature("f(db: DatabaseSync, title: string): string")!)).toEqual([]);
    expect(fitted(input, '"Dune"', "f(db: DatabaseSync, title: string): string")).toBeNull();
    // A function that opens the database itself: the stand-in goes, never the real value.
    expect(fitted(input, '"Dune"', "f(title: string): string")).toMatchObject({ input: '["Dune"]' });
  });

  it("takes no signature from two exports of one name that differ", () => {
    const exports = [{ name: "f", signature: "f(a: string): string" }, { name: "f", signature: "f(a: string): number" }];
    expect(signatureFor(check("f", "[]", "1"), exports)).toBeNull();
  });
});

describe("the repair without a model call", () => {
  const fitted = (item: FitCheck, signature: string) => fitCheck(item, parseSignature(signature)!);

  it("looks at the one list of an answer that was expected to be empty", () => {
    expect(fitted(BAKERY[2]![0], BAKERY[2]![1])).toEqual({ input: "[]", expected: "[]", assertion: "expect(result.orders).toEqual([])" });
  });

  it("drops values the function does not take", () => {
    expect(fitted(check("f", '["a","b"]', '"a"'), "f(x: string): string")).toEqual({ input: '["a"]', expected: '"a"', assertion: "" });
  });

  it("otherwise keeps only the module check, and says so", () => {
    const given = fitted(BAKERY[4]![0], BAKERY[4]![1])!;
    expect(given).toMatchObject({ input: "", expected: "true", assertion: "module_contract" });
    expect(given.note).toContain('validatePickupAt("2026-12-26T10:00") returns true');
    expect(given.note).toContain("only the export is checked");
  });

  it("leaves a check that fits alone", () => {
    expect(fitted(BAKERY[0]![0], BAKERY[0]![1])).toBeNull();
  });
});

describe.each([
  ["bakery", "validatePickupAt", '["2026-12-26T10:00"]', "true", "validatePickupAt(text: string): string", "validatePickupAt(text: string): boolean"],
  ["to-do", "addTask", '["Milk"]', '"Milk"', "addTask(db: DatabaseSync, title: string): { id: string; title: string }", "addTask(db: DatabaseSync, title: string): string"],
])("the task author and a check that does not fit: %s", (_shape, name, input, expected, wrong, right) => {
  const world = worldWith({ id: "check-one", kind: "unit", entryPoint: "src/a.ts", exportName: name, input, expected, assertion: "" });
  const task = world.tasks[0]!.id;
  const five = [1, 2, 3, 4, 5];
  const answer = (signature: string) => ({
    schema: "task-detail@1",
    basis: "model",
    scope_steps: five.map((n) => ({ title: `Step ${String(n)}`, file: "src/a.ts", detail: `Write part ${String(n)} of ${name} for one value.` })),
    edge_cases: five.map((n) => ({ case: `input ${String(n)} is empty`, handling: "Refuse it with INVALID_INPUT and store nothing." })),
    invariants: five.slice(0, 3).map((n) => ({ name: `Rule ${String(n)}`, rule: `Part ${String(n)} keeps what it was given.`, source_id: "arch:conventions" })),
    exports: [{ name, kind: "function", signature }],
    handoff_to: [],
    acceptance: "Running the test of the file shows the value is returned.",
  });

  it("is shown the call it has to fit", () => {
    expect(buildTaskContextPacket(world, task).task.task.checks[0]!.call).toContain(`${name}(`);
  });

  it("is told in the repair what the check calls and what the signature says", async () => {
    const told: string[][] = [];
    const out = await authorTasks({ world, port: fakePort(answer(wrong), [{ op: "replace", path: "/exports/0/signature", value: right }], told) });
    expect(told[0]!.join(" ")).toContain(`it calls ${name}(`);
    expect(told[0]!.join(" ")).toContain(wrong);
    expect(out.get(task)!.basis).toBe("model");
    expect(out.get(task)!.detail.exports[0]!.signature).toBe(right);
  });

  it("keeps the model's detail when no repair makes it fit: code changes the check then", async () => {
    const told: string[][] = [];
    const out = await authorTasks({ world, port: fakePort(answer(wrong), [], told) });
    expect(told).toHaveLength(MAX_TASK_AUTHOR_REPAIRS);
    expect(out.get(task)!.basis).toBe("model");
    expect(out.get(task)!.detail.exports[0]!.signature).toBe(wrong);
  });
});
