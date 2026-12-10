import { describe, expect, it } from "vitest";
import { CENTER_TABS, emptyTabScratch } from "../../src/shell/types.js";

describe("shell registration of the swarm surface", () => {
  it("the swarm tab is registered additively, with its owner task", () => {
    expect(CENTER_TABS.map((tab) => tab.id)).toContain("swarm");
    expect(CENTER_TABS.find((tab) => tab.id === "swarm")).toEqual({ id: "swarm", label: "Swarm", ownerTask: "Reef phase 1" });
  });

  it("the swarm tab has its own scratch slot, empty to start", () => {
    expect(emptyTabScratch().swarm).toBe("");
  });
});
