// covers: AREA-PLAN — a unit check that does not fit its function after the task author is changed by code, never left to fail
import { afterEach, describe, expect, it } from "vitest";
import { bindKnowledgeGraph, closeOpenProjectStateDbs } from "@ef-harness/db";
import { repoProfile } from "@ef-harness/brownfield";
import type { AuthorWorld, FeaturePlanDocument, TaskDetail } from "@ef-harness/planner";
import { fitPlanChecks, fitStoredChecks } from "../../src/pipeline/check-fitting.js";
import { readPlanReview, reviewNotes, saveCheckNotes } from "../../src/pipeline/plan-walk.js";
import { installMigratedStateDbTemplate } from "./state-db-template.js";

const stateDbPool = installMigratedStateDbTemplate("check-fitting");
afterEach(() => closeOpenProjectStateDbs());

const CHECKS = [
  { id: "check-pickup", exportName: "validatePickupAt", input: '["2026-12-26T10:00"]', expected: "true", assertion: "expect(result).toBe(true)" },
  { id: "check-orders", exportName: "listActiveOrders", input: "[]", expected: "[]", assertion: "expect(result).toEqual([])" },
];
const SIGNATURES = [
  { name: "validatePickupAt", kind: "function", signature: "validatePickupAt(text: string): string" },
  { name: "listActiveOrders", kind: "function", signature: "listActiveOrders(db: DatabaseSync): { orders: ActiveOrder[]; truncated: boolean }" },
];

describe("checks fitted to their signatures", () => {
  it("changes the check where the runner reads it and in the plan, and notes what was given up", () => {
    const { stateDb } = stateDbPool.open();
    bindKnowledgeGraph(stateDb).commitChangeSet({
      origin: "planner",
      author: "test",
      summary: "checks",
      nodes: CHECKS.map((check) => ({ op: "create" as const, id: check.id, kind: "check" as const, title: check.id, text: check.assertion, status: "active" as const, fields: { kind: "unit", entry_point: "src/a.ts", export: check.exportName, input: check.input, expected: check.expected, assertion: check.assertion } })),
    });
    const planned = CHECKS.map(({ id, exportName, input, expected, assertion }) => ({ id, kind: "unit", exportName, example: { input, expected, assertion } }));
    const plan = { tasks: [{ id: "t1", checks: planned }], integration: { id: "fi", checks: [] } } as unknown as FeaturePlanDocument;
    const world = { tasks: [{ id: "t1", checks: CHECKS.map((check) => ({ ...check, kind: "unit", entryPoint: "src/a.ts" })) }] } as unknown as AuthorWorld;

    const notes = fitPlanChecks(stateDb, [plan], world, new Map([["t1", { detail: { exports: SIGNATURES } as unknown as TaskDetail }]]));

    const stored = (id: string) => JSON.parse((stateDb.writer.all("SELECT fields FROM nodes WHERE id = ?", [id])[0] as { fields: string }).fields) as Record<string, unknown>;
    expect(stored("check-pickup")).toMatchObject({ assertion: "module_contract", input: "", expected: "true", export: "validatePickupAt" });
    expect(stored("check-orders")).toMatchObject({ assertion: "expect(result.orders).toEqual([])", expected: "[]" });
    expect(planned[0]!.example.assertion).toBe("module_contract");
    // Plain words and a count, no code: a person reads these.
    expect(notes).toEqual(["1 check of this plan only confirms that a part of the app exists, not what it answers, because its planned example did not match that part."]);
    expect((plan.tasks[0] as { reviewNote?: string }).reviewNote).toBe("1 check of this task only confirms that the part exists, not what it answers: its planned example did not match.");
    saveCheckNotes(stateDb, notes);
    expect(reviewNotes(readPlanReview(stateDb))).toEqual(notes);
    // A second pass over the same plan finds nothing to change and keeps the note.
    expect(fitPlanChecks(stateDb, [plan], { tasks: [] } as unknown as AuthorWorld, new Map())).toEqual(notes);
  });

  it("fits the checks of a plan that is already stored, from the signatures in its task briefs", () => {
    const { stateDb } = stateDbPool.open();
    bindKnowledgeGraph(stateDb).commitChangeSet({
      origin: "planner",
      author: "test",
      summary: "an older plan",
      nodes: [
        ...CHECKS.map((check) => ({ op: "create" as const, id: check.id, kind: "check" as const, title: check.id, text: check.assertion, status: "active" as const, fields: { kind: "unit", entry_point: "src/a.ts", export: check.exportName, input: check.input, expected: check.expected, assertion: check.assertion } })),
        { op: "create" as const, id: "t1", kind: "task" as const, title: "t1", text: "t1", status: "active" as const, fields: { feature: "F-1", write_scope: ["src/a.ts"], compiled_brief_text: "### visible-checks\nexpect(result).toEqual([])\nexpect(a).toBe(1)\n## END\n1. check-orders check-orders expect(result).toEqual([])\n", brief_packet: { must: [{ id: "check-orders", text: "expect(result).toEqual([])", v: 1 }, { text: SIGNATURES.map((item) => `- exports function ${item.name}: ${item.signature}`).join("\n") }] } } },
      ],
    });
    // A build writes its check results with its own numbers; a change after it must still get a free one.
    stateDb.writer.run("INSERT INTO change_sets(id, rev, origin, author, created_at) SELECT 'cs-chk', MAX(rev) + 1, 'kernel', 'clean-verifier', 0 FROM change_sets", []);
    expect(fitStoredChecks(stateDb)).toBe(2);
    const stored = (id: string) => JSON.parse((stateDb.writer.all("SELECT fields FROM nodes WHERE id = ?", [id])[0] as { fields: string }).fields) as Record<string, unknown>;
    expect(stored("check-orders")).toMatchObject({ assertion: "expect(result.orders).toEqual([])", entry_point: "src/a.ts" });
    expect(stored("check-pickup")).toMatchObject({ assertion: "module_contract" });
    const task = stored("t1") as { compiled_brief_text: string; brief_packet: { must: { text: string }[] } };
    expect(task.compiled_brief_text).toBe("### visible-checks\nexpect(result.orders).toEqual([])\nexpect(a).toBe(1)\n## END\n1. check-orders check-orders expect(result.orders).toEqual([])\n");
    expect(task.brief_packet.must[0]).toEqual({ id: "check-orders", text: "expect(result.orders).toEqual([])", v: 1 });
    expect(fitStoredChecks(stateDb)).toBe(0);
  });

  it("looks a signature up by name and file, and keeps the check when two differ", () => {
    const { stateDb } = stateDbPool.open();
    const checkNode = (id: string, entry: string) => ({ op: "create" as const, id, kind: "check" as const, title: id, text: id, status: "active" as const, fields: { kind: "unit", entry_point: entry, export: "load", input: "[]", expected: '"a"', assertion: "" } });
    const taskNode = (id: string, file: string, returns: string) => ({ op: "create" as const, id, kind: "task" as const, title: id, text: id, status: "active" as const, fields: { feature: "F-1", write_scope: [file], compiled_brief_text: `- exports function load: load(): ${returns}\n` } });
    bindKnowledgeGraph(stateDb).commitChangeSet({
      origin: "planner",
      author: "test",
      summary: "two files with one name",
      nodes: [taskNode("t-a", "src/a.ts", "string"), taskNode("t-b", "src/b.ts", "number"), checkNode("check-a", "src/a.ts"), checkNode("check-b", "src/b.ts"), checkNode("check-nowhere", "GET /api/x")],
    });
    expect(fitStoredChecks(stateDb)).toBe(1);
    const assertion = (id: string) => (JSON.parse((stateDb.writer.all("SELECT fields FROM nodes WHERE id = ?", [id])[0] as { fields: string }).fields) as { assertion: string }).assertion;
    expect([assertion("check-a"), assertion("check-b"), assertion("check-nowhere")]).toEqual(["", "module_contract", ""]);
  });

  it("leaves the plan of an existing repository alone", () => {
    const { stateDb } = stateDbPool.open();
    repoProfile.writeRepoProfile(stateDb, { schema: repoProfile.REPO_PROFILE_SCHEMA, mode: "brownfield", observedSubsystems: [], observedNames: [] } as unknown as repoProfile.RepoProfile);
    bindKnowledgeGraph(stateDb).commitChangeSet({
      origin: "planner",
      author: "test",
      summary: "a check of the existing app",
      nodes: [
        { op: "create" as const, id: "check-a", kind: "check" as const, title: "a", text: "a", status: "active" as const, fields: { kind: "unit", entry_point: "src/a.ts", export: "load", input: "[]", expected: '"a"', assertion: "" } },
        { op: "create" as const, id: "t-a", kind: "task" as const, title: "a", text: "a", status: "active" as const, fields: { write_scope: ["src/a.ts"], compiled_brief_text: "- exports function load: load(): number\n" } },
      ],
    });
    expect(fitStoredChecks(stateDb)).toBe(0);
  });
});
