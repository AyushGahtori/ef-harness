// covers: AREA-PLAN — where others use the app over the Wi-Fi, the owner reads of the start command, not the development server
import { describe, expect, it } from "vitest";
import { buildDesignDocumentBundle } from "../../src/design-docs/specs.js";
import { assembleGoldPlan } from "../../src/views-export/gold-plans/assemble.js";
import { bakeryPlan } from "../product-plan/bakery.js";
import { swipeFixture } from "../task-author/fixture.js";

describe("how the app is reached, in what the owner reads", () => {
  it("leaves the development server out where others open the app over the Wi-Fi", () => {
    const base = swipeFixture();
    const operations = {
      id: "arch:operations", kind: "arch_node", status: "active", title: "Operations", text: "",
      fields: { arch_role: "operations", environments: ["Development server on 127.0.0.1", "Start command on the owner's computer"], deploy: "One command starts it. The development server listens only on 127.0.0.1.", logging: "x", backup: "y", rollback: "z" },
    };
    const input = { ...base, nodes: [...base.nodes, operations], product: { plan: bakeryPlan(), problems: [], sources: {} } };
    const made = assembleGoldPlan(input);
    expect(made.architect.operations).toMatchObject({ environments: ["Start command on the owner's computer"], deploy: "One command starts it." });
    const facts = JSON.stringify(buildDesignDocumentBundle(input));
    expect(facts).toContain("serves the app on the Wi-Fi");
    expect(facts).not.toContain("development server listens");
    // Without a product plan nothing says who opens it, so the text stays.
    expect(assembleGoldPlan({ ...base, nodes: [...base.nodes, operations] }).architect.operations!.environments).toHaveLength(2);
  });
});
