// covers: AREA-PLAN — round-trips every new key through persistence and passes the gate
import { afterEach, describe, expect, it } from "vitest";
import {
  DeterministicArchConsistencyGate,
  FakeModelAdapter,
  SystemArchitectureSynthesizer,
  openArchitectureStore,
  type ArchitectureStore,
  type SystemSkeleton,
} from "../../src/system-arch/index.js";
import { kitchenInput, kitchenSkeleton } from "./kitchen-fixture.js";

/** The kitchen skeleton upgraded with every Q07 key. */
function richSkeleton(mutate?: (skeleton: SystemSkeleton) => SystemSkeleton): SystemSkeleton {
  const base = kitchenSkeleton();
  const rich: SystemSkeleton = {
    ...base,
    entities: base.entities.map((entity) => {
      if (entity.id === "entity:Order") {
        return {
          ...entity,
          fields: [
            { name: "id", type: "text", nullable: false, unique: true },
            { name: "menu_item_id", type: "text", nullable: false, references: { table: "menu_item", column: "id", on_delete: "restrict" } },
            { name: "stripe_customer_id", type: "text", nullable: true },
            { name: "status", type: "text", nullable: false, default: "open", enum: ["open", "locked", "paid"] },
            { name: "total_cents", type: "integer", nullable: false },
          ],
          indexes: [{ columns: ["menu_item_id", "status"] }],
          unique_together: [["menu_item_id", "id"]],
          state_machine: {
            column: "status",
            states: ["open", "locked", "paid"],
            transitions: [
              { from: "open", to: "locked", trigger: "cutoff passes" },
              { from: "locked", to: "paid", trigger: "payment captured", guard: "total_cents > 0" },
            ],
          },
        };
      }
      if (entity.id === "entity:MenuItem") {
        return {
          ...entity,
          fields: [{ name: "id", type: "text", nullable: false, unique: true }, ...entity.fields],
          append_only: true,
        };
      }
      return entity;
    }),
    contracts: base.contracts.map((contract) =>
      contract.id === "contract:order-placed"
        ? {
            ...contract,
            method: "POST" as const,
            route: "/api/orders",
            request_type: "type PlaceOrder = { menuItemId: string }",
            response_type: "type PlacedOrder = { id: string }",
            statuses: [
              { code: 201, when: "order stored" },
              { code: 409, error_code: "ORDER_LOCKED", when: "cutoff already passed" },
            ],
          }
        : contract,
    ),
    risks: [
      {
        id: "risk:cutoff",
        text: "A wrong timezone would lock orders early.",
        impact: "Guests lose orders",
        mitigation: "Compute cutoff in Europe/Berlin only.",
        owner_feature: "F-Orders",
      },
    ],
    flows: [
      {
        id: "flow:place-order",
        title: "Place an order",
        steps: [
          { actor: "Guest", action: "submits cart", contract: "contract:order-placed" },
          { actor: "System", action: "stores the order", entity: "entity:Order" },
        ],
        failure_modes: ["Cutoff passed: 409 ORDER_LOCKED"],
      },
    ],
  };
  return mutate === undefined ? rich : mutate(rich);
}

describe("Q07 richer architect schema", () => {
  let store: ArchitectureStore | undefined;
  afterEach(() => {
    store?.close();
    store = undefined;
  });

  async function synthesize(skeleton: SystemSkeleton) {
    store = openArchitectureStore();
    const raw = JSON.stringify(skeleton);
    const model = new FakeModelAdapter([raw, raw, raw, raw, raw, raw]);
    const result = await new SystemArchitectureSynthesizer({ model, store, now: () => 1_700_000_000_000 }).synthesize(kitchenInput());
    return { store, result };
  }

  it("round-trips every new key through persistence and passes the gate", async () => {
    const { store: s, result } = await synthesize(richSkeleton());
    expect(result.accepted).toBe(true);
    const order = s.getNode("entity:Order");
    expect(order?.fields.state_machine).toMatchObject({ column: "status", states: ["open", "locked", "paid"] });
    expect(order?.fields.indexes).toEqual([{ columns: ["menu_item_id", "status"] }]);
    expect(order?.fields.unique_together).toEqual([["menu_item_id", "id"]]);
    const columns = order?.fields.columns as { name: string; references?: { table: string }; enum?: string[]; default?: string }[];
    expect(columns.find((c) => c.name === "menu_item_id")?.references?.table).toBe("menu_item");
    expect(columns.find((c) => c.name === "status")).toMatchObject({ default: "open", enum: ["open", "locked", "paid"] });
    expect(s.getNode("entity:MenuItem")?.fields.append_only).toBe(true);
    expect(s.getNode("contract:order-placed")?.fields).toMatchObject({ method: "POST", route: "/api/orders" });
    expect(s.getNode("flow:place-order")?.fields.arch_role).toBe("flow");
    expect(s.getNode("arch:risks")?.fields.risks).toEqual([
      expect.objectContaining({ mitigation: "Compute cutoff in Europe/Berlin only.", owner_feature: "F-Orders" }),
    ]);
    const report = await new DeterministicArchConsistencyGate().run(s);
    expect(report.violations).toEqual([]);
  });

  it("still accepts a draft that uses none of the new keys", async () => {
    const { result } = await synthesize(kitchenSkeleton());
    expect(result.accepted).toBe(true);
  });

  async function gateCodes(skeleton: SystemSkeleton): Promise<string[]> {
    const { result } = await synthesize(skeleton);
    expect(result.accepted).toBe(false);
    return result.violations.map((v) => v.code);
  }

  it("flags a column that references an unknown table", async () => {
    const codes = await gateCodes(
      richSkeleton((s) => ({
        ...s,
        entities: s.entities.map((e) =>
          e.id === "entity:Order"
            ? { ...e, fields: e.fields.map((f) => (f.name === "menu_item_id" ? { ...f, references: { table: "ghosts", column: "id" } } : f)) }
            : e,
        ),
      })),
    );
    expect(codes).toContain("column_reference_unknown");
  });

  it("flags an _id column without references once the draft is rich", async () => {
    const codes = await gateCodes(
      richSkeleton((s) => ({
        ...s,
        entities: s.entities.map((e) =>
          e.id === "entity:Order"
            ? { ...e, fields: e.fields.map((f) => (f.name === "menu_item_id" ? { name: f.name, type: f.type, nullable: f.nullable } : f)) }
            : e,
        ),
      })),
    );
    expect(codes).toContain("column_reference_unknown");
  });

  it("flags a status column with neither enum nor state machine", async () => {
    const codes = await gateCodes(
      richSkeleton((s) => ({
        ...s,
        entities: s.entities.map((e) =>
          e.id === "entity:Order"
            ? { ...e, state_machine: undefined, fields: e.fields.map((f) => (f.name === "status" ? { name: "status", type: "text", nullable: false } : f)) }
            : e,
        ),
      })),
    );
    expect(codes).toContain("status_column_unconstrained");
  });

  it("flags two contracts that claim the same route", async () => {
    const codes = await gateCodes(
      richSkeleton((s) => ({
        ...s,
        contracts: s.contracts.map((c) => (c.id === "contract:menu-read" ? { ...c, method: "POST" as const, route: "/api/orders" } : c)),
      })),
    );
    expect(codes).toContain("duplicate_contract_route");
  });

  it("flags a flow step that cites nothing real", async () => {
    const codes = await gateCodes(
      richSkeleton((s) => ({
        ...s,
        flows: [
          {
            id: "flow:bad",
            title: "Bad",
            steps: [
              { actor: "Guest", action: "does a thing" },
              { actor: "System", action: "calls a ghost", contract: "contract:ghost" },
            ],
            failure_modes: [],
          },
        ],
      })),
    );
    expect(codes.filter((c) => c === "flow_step_unresolved").length).toBeGreaterThanOrEqual(2);
  });

  it("rejects a state machine whose transition uses an unlisted state", async () => {
    store = openArchitectureStore();
    const bad = richSkeleton((s) => ({
      ...s,
      entities: s.entities.map((e) =>
        e.id === "entity:Order" && e.state_machine
          ? { ...e, state_machine: { ...e.state_machine, transitions: [{ from: "open", to: "nowhere", trigger: "x" }] } }
          : e,
      ),
    }));
    const raw = JSON.stringify(bad);
    const model = new FakeModelAdapter([raw, raw, raw, raw, raw, raw]);
    const result = await new SystemArchitectureSynthesizer({ model, store, now: () => 1 }).synthesize(kitchenInput());
    expect(result.accepted).toBe(false);
  });
});
