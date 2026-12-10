// covers: AREA-PLAN — state-machine.mmd is real Mermaid or absent, and a payments topic that only repeats a flow is skipped
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { verifyMermaidSyntax } from "../../src/system-arch/index.js";
import type { NarrativeSectionDoc } from "../../src/system-arch/narrative-writer.js";
import type { AssembledPlan } from "../../src/views-export/gold-plans/assemble.js";
import { renderGoldPlanPack } from "../../src/views-export/gold-plans/index.js";
import { repeatsAFlow } from "../../src/views-export/gold-plans/render-topic-docs.js";
import type { GoldPlanInput } from "../../src/views-export/gold-plans/types.js";

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

const entityNode = (withMachine: boolean): GoldPlanInput["nodes"][number] => ({
  id: "entity:Order",
  kind: "entity",
  title: "Order",
  text: "",
  status: "active",
  fields: {
    arch_role: "entity",
    table: "orders",
    owner: "F-Checkout",
    columns: [
      { name: "id", type: "text", nullable: false },
      { name: "status", type: "text", nullable: false },
    ],
    ...(withMachine
      ? {
          state_machine: {
            column: "status",
            states: ["open", "paid", "paid"],
            transitions: [
              { from: "open", to: "paid", trigger: "payment captured: webhook", guard: "total > 0; signed" },
              { from: "paid", to: "open", trigger: "refund" },
            ],
          },
        }
      : {}),
  },
});

const input = (withMachine: boolean): GoldPlanInput => ({
  nodes: [entityNode(withMachine)],
  draft: null,
  featurePlans: [],
  tasks: [],
});

function render(withMachine: boolean): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-machine-"));
  dirs.push(dir);
  renderGoldPlanPack(dir, input(withMachine));
  return dir;
}

describe("state-machine.mmd", () => {
  it("is one valid stateDiagram-v2 built from the entity's state machine", async () => {
    const dir = render(true);
    const source = fs.readFileSync(path.join(dir, "diagrams", "state-machine.mmd"), "utf8");
    expect(source.startsWith("stateDiagram-v2\n")).toBe(true);
    expect(source).toContain('state "paid" as orders_status_paid');
    expect(source).toContain("orders_status_open --> orders_status_paid: payment captured webhook [total > 0 signed]");
    expect(source).not.toContain("[*] --> idle");
    const verdict = await verifyMermaidSyntax(source);
    expect(verdict.ok, verdict.ok ? "" : verdict.message).toBe(true);
    const data = fs.readFileSync(path.join(dir, "docs", "data-model.md"), "utf8");
    expect(data).toContain("[state-machine](../diagrams/state-machine.mmd)");
  });

  it("is not written, and nothing links to it, when no entity has a state machine", () => {
    const dir = render(false);
    expect(fs.existsSync(path.join(dir, "diagrams", "state-machine.mmd"))).toBe(false);
    expect(fs.readFileSync(path.join(dir, "ARCHITECTURE.md"), "utf8")).not.toContain("state-machine.mmd");
  });
});

describe("payments topic", () => {
  const plan = {
    flows: [
      {
        id: "FLOW-pay",
        title: "Pay",
        steps: [{ actor: "shopper", action: "pays", contract: "contract:checkout", entity: "entity:Order" }],
        failureModes: [],
      },
    ],
  } as unknown as AssembledPlan;
  const payments = (cites: string[]): NarrativeSectionDoc => ({
    slug: "payments",
    title: "Payments",
    kind: "payments",
    order: 1,
    basis: "derived",
    paragraphs: [{ text: "Pay: shopper pays.", cites }],
  });

  it("skips a payments section whose every citation a flow already names", () => {
    expect(repeatsAFlow(payments(["FLOW-pay", "contract:checkout", "entity:Order"]), plan)).toBe(true);
  });

  it("keeps a payments section that cites something no flow names", () => {
    expect(repeatsAFlow(payments(["FLOW-pay", "contract:webhook"]), plan)).toBe(false);
  });

  it("never skips a section that is not payments", () => {
    const flowSection = { ...payments(["FLOW-pay"]), kind: "flow" as const, slug: "flow-pay" };
    expect(repeatsAFlow(flowSection, plan)).toBe(false);
  });
});
