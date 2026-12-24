// covers: AREA-PLAN — the product plan step: one repair round, degraded and fallback, reuse, and a change by the owner
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { bindKnowledgeGraph } from "@ef-harness/db";
import { bakeryPlan, BAKERY_WORDS } from "../../../../packages/planner/tests/product-plan/bakery.js";
import { readCanonicalCatalog } from "../../src/execution/build-coordinator-final-audit.js";
import type { ModelGateway } from "../../src/models/model-gateway.js";
import { runStoppable } from "../../src/pipeline/run-stop.js";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { makeProductPlan, readProductPlan, retireMatrixRecords, type ProductPlanInput } from "../../src/pipeline/product-plan-stage.js";

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-product-plan-"));
  const opened = openHarnessDatabases(globalDatabasePath(root), stateDatabasePath(root), "0.1.0-test");
  cleanup.push(() => {
    opened.readers.closeAll();
    opened.broker.close();
    opened.project.close();
    opened.telemetry.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
  });
  const stateDb = opened.project;
  bindKnowledgeGraph(stateDb).commitChangeSet({
    origin: "chat",
    author: "user",
    summary: "answer",
    nodes: [{ op: "create", id: "dec-accounts", kind: "decision", title: "Accounts", text: "Customers do not need an account", fields: { basis: "explicit" } }],
  });
  return stateDb;
}

/** A gateway that gives these answers in order and keeps what it was asked. */
function scripted(...answers: unknown[]) {
  const asked: string[][] = [];
  const gateway = {
    adapterForRole: (role: string) => ({
      completeJson: async (input: { messages: { text: string }[] }) => {
        expect(role).toBe("architect");
        asked.push(input.messages.map((message) => message.text));
        const next = answers.shift();
        if (next instanceof Error) throw next;
        return { parsed: next ?? {} };
      },
    }),
  };
  return { gateway: gateway as never, asked };
}

function input(stateDb: ReturnType<typeof project>, gateway: never, more: Partial<ProductPlanInput> = {}): ProductPlanInput {
  return {
    stateDb,
    modelGateway: gateway,
    expandedSpec: {
      title: "Bakery",
      profile: "web_saas",
      decisions: [{ id: "dec-accounts", criterionId: "auth.accounts", title: "Accounts", value: "Customers do not need an account", basis: "explicit", specNodeId: "s" }],
    } as never,
    ownerWords: BAKERY_WORDS,
    changes: [],
    exclusions: ["no_payments"],
    ...more,
  };
}

const items = (stateDb: ReturnType<typeof project>, status: string): string[] =>
  (stateDb.writer.all("SELECT id FROM nodes WHERE kind = 'spec_item' AND status = ? ORDER BY id", [status]) as { id: string }[]).map((row) => row.id);

describe("the product plan step", () => {
  it("repairs once, keeps the real decision ids, stores the items and does not pay twice", async () => {
    const stateDb = project();
    const broken = bakeryPlan();
    broken.lifecycles[0]!.states.push("lost");
    const model = scripted(broken, bakeryPlan());
    const made = await makeProductPlan(input(stateDb, model.gateway));
    expect(model.asked).toHaveLength(2);
    expect(model.asked[0]![0]).toContain('<data source="product">');
    expect(model.asked[0]![0]).toContain("Customers do not need an account");
    expect(model.asked[1]!.at(-1)).toContain('state "lost" cannot be reached');
    expect(made!.problems).toEqual([]);
    expect(made!.plan.capabilities[0]!.basis).toEqual(["dec-accounts"]);
    expect(items(stateDb, "active")).toContain("CAP-place-order");
    expect(stateDb.writer.all("SELECT dst FROM edges WHERE src = 'CAP-place-order' AND type = 'cites'")).toEqual([{ dst: "dec-accounts" }]);

    // Actors and lifecycles trace back to their answers too.
    for (const id of ["ACTOR-customer", "LIFE-order"]) {
      expect(stateDb.writer.all("SELECT dst FROM edges WHERE src = ? AND type = 'cites'", [id])).toEqual([{ dst: "dec-accounts" }]);
    }

    const again = scripted();
    expect((await makeProductPlan(input(stateDb, again.gateway)))!.plan).toEqual(made!.plan);
    expect(again.asked).toHaveLength(0);
  });

  it("uses the best answer and records what is still wrong", async () => {
    const stateDb = project();
    const broken = bakeryPlan();
    broken.lifecycles[0]!.states.push("lost");
    const notes: string[] = [];
    const made = await makeProductPlan(input(stateDb, scripted(broken, { nonsense: true }).gateway, { onNote: (text) => notes.push(text) }));
    expect(made!.problems).toHaveLength(1);
    expect(readProductPlan(stateDb)!.problems).toEqual(made!.problems);
    expect(notes.join(" ")).toContain("1 open point");
  });

  it("falls back with a note when nothing usable comes, and says nothing when no model is configured", async () => {
    const stateDb = project();
    const notes: string[] = [];
    const bad = Object.assign(new Error("not json"), { code: "invalid_json" });
    expect(await makeProductPlan(input(stateDb, scripted(bad, {}).gateway, { onNote: (text) => notes.push(text) }))).toBeNull();
    expect(notes).toHaveLength(1);
    expect(await makeProductPlan(input(stateDb, undefined as never, { onNote: (text) => notes.push(text) }))).toBeNull();
    const noKey = scripted(Object.assign(new Error("no key"), { code: "no_provider_key" }));
    expect(await makeProductPlan(input(stateDb, noKey.gateway, { onNote: (text) => notes.push(text) }))).toBeNull();
    expect(notes).toHaveLength(1);
    expect(items(stateDb, "active")).toEqual([]);
  });

  it("is made again for a change, with the earlier plan, keeping ids and retiring what is gone", async () => {
    const stateDb = project();
    await makeProductPlan(input(stateDb, scripted(bakeryPlan()).gateway));
    const changed = bakeryPlan(["D1", "D2"]);
    changed.capabilities.splice(2, 1);
    const model = scripted(changed);
    const made = await makeProductPlan(input(stateDb, model.gateway, { changes: [{ id: "dec-accounts-2", text: "No orders page for now" }] }));
    expect(model.asked[0]![0]).toContain("earlier_plan");
    expect(model.asked[0]![0]).toContain("CAP-mark-ready");
    expect(made!.plan.capabilities.map((item) => item.id)).toEqual(["CAP-see-products", "CAP-place-order", "CAP-order-history", "CAP-pay-online"]);
    expect(items(stateDb, "retired")).toEqual(["CAP-mark-ready"]);
    expect(items(stateDb, "active")).toContain("CAP-place-order");
    // It comes back when the owner wants it again.
    await makeProductPlan(input(stateDb, scripted(bakeryPlan()).gateway));
    expect(items(stateDb, "active")).toContain("CAP-mark-ready");
  });

  it("leaves the matrix records out of the audit and keeps them for tracing", async () => {
    const stateDb = project();
    const record = (id: string, kind: string, recordType: string) => ({
      op: "create" as const,
      id,
      kind,
      title: id,
      text: "ALL ea|admin => allow",
      fields: { basis: "derived", record_type: recordType },
    });
    bindKnowledgeGraph(stateDb).commitChangeSet({
      origin: "kernel",
      author: "spec-expansion",
      summary: "matrix records",
      nodes: [
        record("expanded:w:cell-1", "spec_item", "expanded_matrix_cell"),
        record("cell:M01:a:b", "spec_item", "matrix_cell"),
        record("spec:w:product.purpose", "spec_item", "materialized_requirement"),
        record("rule:M01:ea", "rule", "universal_rule"),
      ],
    });
    await makeProductPlan(input(stateDb, scripted(bakeryPlan()).gateway));
    retireMatrixRecords(stateDb);
    retireMatrixRecords(stateDb);
    const catalog = readCanonicalCatalog(undefined as never, stateDb);
    expect([...catalog.requirementIds].sort()).toEqual(items(stateDb, "active"));
    expect(catalog.requirementIds).toContain("CAP-place-order");
    expect(catalog.ruleIds).toEqual([]);
    expect(items(stateDb, "retired")).toEqual(["cell:M01:a:b", "expanded:w:cell-1", "spec:w:product.purpose"]);
  });

  it.each(["stop", "shutdown"] as const)("ends the call at once on %s, and keeps nothing", async (how) => {
    const stateDb = project();
    const hanging = { adapterForRole: () => ({ completeJson: () => new Promise<never>(() => undefined) }) } as unknown as ModelGateway;
    const stop = new AbortController();
    const notes: string[] = [];
    const given = input(stateDb, hanging as never, { onNote: (text) => notes.push(text), ...(how === "shutdown" ? { signal: stop.signal } : {}) });
    const made = how === "stop" ? runStoppable(stop.signal, () => makeProductPlan(given)) : makeProductPlan(given);
    stop.abort(new Error("Planning was stopped."));
    await expect(made).rejects.toThrow("Planning was stopped.");
    expect(readProductPlan(stateDb)).toBeNull();
    expect(notes).toEqual([]);
  });
});
