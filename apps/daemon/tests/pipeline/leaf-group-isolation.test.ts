// covers: AREA-PLAN — two projects that both mint LEAFGROUP-001 never see each other's requirements
import { describe, expect, it } from "vitest";
import { RequirementGroupRegistry, stampRequirementGroups } from "@ef-harness/planner";
import { toGroupedRequirement } from "../../src/pipeline/planning-leaf-tasks.js";

type Feature = Parameters<typeof toGroupedRequirement>[0];
type Leaf = Parameters<typeof toGroupedRequirement>[4];

// The same feature and group ids on purpose: that is what two projects produce.
const feature = { id: "F-Auth", slug: "auth", title: "Sign in", surface: "ui" } as unknown as Feature;
const leaf = (id: string, ears: string): Leaf => ({ requirements: [{ id, ears, title: id }] }) as unknown as Leaf;

describe("leaf groups belong to one planning run", () => {
  it("each project's plan carries its own members under the same group id", () => {
    const shop = new RequirementGroupRegistry();
    const blog = new RequirementGroupRegistry();

    toGroupedRequirement(feature, "LEAFGROUP-001", 1, 1, leaf("REQ-shop", "The shop signs a buyer in."), shop);
    toGroupedRequirement(feature, "LEAFGROUP-001", 1, 1, leaf("REQ-blog", "The blog signs an author in."), blog);

    const shopPlan = stampRequirementGroups({ featureId: "F-Auth" }, shop.records("F-Auth")) as { requirementGroups?: { members: { id: string }[] }[] };
    const blogPlan = stampRequirementGroups({ featureId: "F-Auth" }, blog.records("F-Auth")) as { requirementGroups?: { members: { id: string }[] }[] };
    expect(shopPlan.requirementGroups?.flatMap((group) => group.members.map((member) => member.id))).toEqual(["REQ-shop"]);
    expect(blogPlan.requirementGroups?.flatMap((group) => group.members.map((member) => member.id))).toEqual(["REQ-blog"]);
  });

  it("a plan stamped with no groups of its own gets none from anywhere else", () => {
    const other = new RequirementGroupRegistry();
    toGroupedRequirement(feature, "LEAFGROUP-001", 1, 1, leaf("REQ-other", "Someone else's requirement."), other);

    expect(stampRequirementGroups({ featureId: "F-Auth" })).toEqual({ featureId: "F-Auth" });
    expect(new RequirementGroupRegistry().records()).toEqual([]);
  });
});
