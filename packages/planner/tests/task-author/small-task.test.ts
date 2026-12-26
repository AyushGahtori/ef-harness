// covers: AREA-PLAN — a small task's honest text is taken, not refused and paid for again
import { describe, expect, it } from "vitest";
import { authorTasks, parseTaskDetail, type AuthorTask, type AuthorWorld, type TaskAuthorPort } from "../../src/task-author/index.js";

const file = "src/sign-out.ts";
const task = (extra: Partial<AuthorTask> = {}): AuthorTask => ({
  id: "sign-out", title: "sign-out", featureId: "F-a", level: "Junior", type: "leaf", goal: "Sign the person out.", writeScope: [file, "tests/a/sign-out.test.ts"], files: [file], dependsOn: [],
  checks: [], behaviors: ["the cookie is cleared"], contractIds: [], entityIds: [], requirementIds: [], touches: [], exports: [], seedSteps: [], expectedOutputs: [], ...extra,
});
const world = (extra: Partial<AuthorTask> = {}): AuthorWorld => ({
  tasks: [task(extra)], contracts: [], entities: [], rules: [], adrs: [], decisions: [], flows: [], conventions: [], errorEnvelope: "", stack: [],
  featureRootOf: () => "src",
});
const numbers = (count: number): number[] => Array.from({ length: count }, (_, index) => index + 1);
const answer = (steps: number) => ({
  scope_steps: numbers(steps).map((n) => ({ title: `Step ${String(n)}`, file, detail: `Do part ${String(n)} of signing out: clear the cookie and answer 200.` })),
  edge_cases: numbers(4).map((n) => ({ case: `case ${String(n)}`, handling: "Answer 200 and clear the cookie." })),
  invariants: numbers(3).map((n) => ({ name: `Rule ${String(n)}`, rule: `The cookie ${String(n)} is cleared.`, source_id: "arch:topology" })),
  exports: [{ kind: "function", name: "signOut", signature: "signOut(): void" }],
  handoff_to: [],
  acceptance: "After signing out the staff page asks for the password again.",
});

async function write(first: Record<string, unknown>, repaired: Record<string, unknown> | null, extra: Partial<AuthorTask> = {}) {
  const told: string[] = [];
  const port: TaskAuthorPort = { open: () => { const node = { fork: () => node, prime: () => undefined, ask: async () => first, repair: async (problems: readonly string[]) => { told.push(...problems); return repaired; } }; return node; } };
  return { written: (await authorTasks({ world: world(extra), port })).get("sign-out")!, told };
}

describe("a task of one file and few behaviors", () => {
  it("is written with three or four steps, at once", async () => {
    for (const steps of [3, 4]) {
      const { written, told } = await write(answer(steps), null);
      expect([written.basis, written.modelCalls, told]).toEqual(["model", 1, []]);
      expect(parseTaskDetail(written.detail).errors).toEqual([]);
    }
  });

  it("needs four at least when it owns two files or does many things", async () => {
    for (const extra of [{ writeScope: [file, "src/other.ts"] }, { behaviors: ["a", "b", "c", "d"] }]) {
      const { written, told } = await write(answer(3), null, extra);
      expect(written.basis).toBe("derived");
      expect(told.join(" ")).toContain("scope_steps has 3 items, need 5 to 9");
      expect((await write(answer(4), null, extra)).told).toEqual([]);
    }
  });

  it("is not paid for twice over one item, and is when it is thin", async () => {
    const { edge_cases, invariants, ...rest } = answer(3);
    const near = { ...rest, edge_cases: edge_cases.slice(1), invariants: invariants.slice(1) };
    expect((await write(near, null)).told).toEqual([]);
    const { told } = await write({ ...rest, edge_cases: edge_cases.slice(2), invariants: invariants.slice(2) }, null);
    expect(told.join(" ")).toContain("edge_cases has 2 items, need 4 to 8");
    expect(told.join(" ")).toContain("invariants has 1 items, need 3 to 6");
  });

  it("takes the whole object sent again in reply to a patch request", async () => {
    const { written } = await write(answer(2), answer(4));
    expect([written.fallbackReason, written.basis, written.modelCalls]).toEqual([undefined, "model", 2]);
    // The fifth is the step for the test file, which code adds.
    expect(written.detail.scope_steps).toHaveLength(5);
  });
});
