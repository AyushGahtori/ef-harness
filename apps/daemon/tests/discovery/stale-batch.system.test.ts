// covers: AREA-DISCOVERY — accepting questions that are no longer on screen accepts nothing
import path from "node:path";
import { describe, expect, it } from "vitest";
import { bootRun } from "../bug-gate/scripted-host.js";

describe("accept recommended for an old set of questions", () => {
  it("delegates nothing and leaves the open card alone", async () => {
    const run = await bootRun();
    try {
      await run.call("project.create", { workspaceDir: path.join(run.workspaceDir, "app"), title: "Stale" });
      await run.call("chat.send", { text: "Build a small web app where my team posts a daily standup note.", clauses: [] }, "stale-1");
      const card = async () =>
        ((await run.call("snapshot.get", {})) as { sections: { discovery: { currentCard: { batchId: string } | null } } }).sections.discovery.currentCard;
      const before = await card();
      expect(before).not.toBeNull();
      const reply = (await run.call("discovery.acceptRecommended", { batchId: "gone", scope: "batch", includeMustAsk: true }, "stale-2")) as {
        delegatedCriterionIds: string[];
      };
      expect(reply.delegatedCriterionIds).toEqual([]);
      expect((await card())?.batchId).toBe(before?.batchId);
    } finally {
      await run.close();
    }
  });
});
