// covers: AREA-PLAN — the whole path to a plan with a product plan: what the architect and the feature planner read,
// PRODUCT.md and the preview
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { bakeryPlan, BAKERY_WORDS } from "../../../../packages/planner/tests/product-plan/bakery.js";
import { answerQuestions, planEnd, planNow, projectDir, sendIdea, snapshot } from "./gate-steps.js";
import { bootRun, type ModelRequest } from "./scripted-host.js";

vi.setConfig({ testTimeout: 600_000, hookTimeout: 120_000 });

/** The stand-in writes the bakery's product plan and cites every explicit decision it is given. */
function answer(request: ModelRequest) {
  if (!request.text.includes("You are product-plan@1")) return undefined;
  const data = /<data source="product">\n([\s\S]*?)\n<\/data>/.exec(request.text)?.[1] ?? "{}";
  const input = JSON.parse(data.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&")) as { decisions: { id: string; basis: string }[] };
  const explicit = input.decisions.filter((item) => item.basis === "explicit").map((item) => item.id);
  return { text: JSON.stringify(bakeryPlan(explicit.length > 0 ? explicit : ["proposed"])) };
}

describe("planning with a product plan", () => {
  it("gives the architect the owner's product in plain words and no matrix lines", async () => {
    const run = { ...(await bootRun({ answer })), idea: BAKERY_WORDS };
    try {
      expect((await sendIdea(run)).error).toBeUndefined();
      await answerQuestions(run);
      const planned = await planEnd(run, 240_000);
      expect(planned, planned.error ?? "").toMatchObject({ available: true });

      const architect = run.requests.find((item) => item.role === "architect" && item.text.includes("contract: system-architect@1"))!.text;
      expect(architect).toContain("Customers see breads and cakes with their prices.");
      expect(architect).toContain("Needs no account and is never asked to sign in.");
      expect(architect).toContain("product:\nproblem: ");
      expect(architect).not.toContain("ALL ea|");
      expect(architect).not.toContain("M01");
      expect(architect).not.toMatch(/(?:visitor|customer)[^.\n]{0,80}(?:may not|401|deny)[^.\n]{0,40}order/i);

      const planner = run.requests.find((item) => item.text.includes("executing feature-planner@1"))!.text;
      expect(planner).toContain('"owner_brief"');
      expect(planner).toContain("Customers do not need an account");
      expect(planner).toContain('"failure_cases"');
      expect(planner).toContain('"permissions"');
      expect(planner).not.toContain("ALL ea|");
      // Others use this app, so no task text keeps its start to one computer.
      expect(run.requests.map((item) => item.text).join("\n")).not.toContain("It listens on 127.0.0.1 only");

      const plans = path.join(projectDir(run), ".ef-harness", "plans");
      expect(fs.readFileSync(path.join(plans, "PRODUCT.md"), "utf8")).toContain("Order for pickup");
      for (const file of ["ARCHITECTURE.md", "master-plan.md"]) expect(fs.readFileSync(path.join(plans, file), "utf8")).toContain("(PRODUCT.md)");
      // The shop takes no payment, so no payments document is written, though its texts speak of orders.
      expect(fs.existsSync(path.join(plans, "docs", "payments.md"))).toBe(false);

      // The audit counts the plan's items; no generated matrix record is an active requirement or rule.
      const profile = path.join(path.dirname(run.workspaceDir), "profile");
      const found = fs.readdirSync(profile, { recursive: true, encoding: "utf8" }).filter((name) => path.basename(name) === "state.db");
      let said = "";
      const active = found.flatMap((name) => {
        const db = new DatabaseSync(path.join(profile, name), { readOnly: true });
        said += (db.prepare("SELECT text FROM chat_turns").all() as { text: string }[]).map((turn) => turn.text).join("\n");
        const rows = db.prepare("SELECT id, text FROM nodes WHERE kind IN ('spec_item', 'rule') AND status = 'active'").all() as { id: string; text: string }[];
        db.close();
        return rows;
      });
      for (const part of ["Version 1 does this:", "This comes later:\n- Look up older orders: Today's orders", "I assumed:", "Tell me if one of these is wrong."]) expect(said).toContain(part);
      expect(active.map((row) => row.id)).toContain("CAP-place-order");
      expect(active.filter((row) => /^(?:cell|expanded|spec):|^rule:M\d|^ALL /.test(row.id) || /^ALL /.test(row.text))).toEqual([]);

      const preview = (await snapshot(run)).planPreview;
      expect(preview.product).toMatchObject({ version1: ["See breads and cakes", "Order for pickup", "Mark orders ready"], openPoints: [] });
      // The plan's own assumption, and how long details are kept, which the owner did not say.
      expect(preview.product.assumptions.map((item: { text: string }) => item.text)).toEqual([
        "Any pickup time in opening hours is possible",
        "The pages of the owner are protected by a password.",
        expect.stringContaining("Names and contact details people give are kept"),
      ]);
      expect(preview.product.later).toEqual([{ title: "Look up older orders", reason: expect.stringContaining("Today's orders are enough") }]);
      expect((await planNow(run)).plan.tasks.length).toBeGreaterThan(0);

      // Both walks ran: one over the design, one for each feature, and they found nothing to say.
      const walked = (name: string) => run.requests.filter((item) => item.text.includes(`You are ${name}@1`));
      expect(walked("architecture-walk")).toHaveLength(1);
      expect(walked("architecture-walk")[0]!.text).toContain('"not_in_version_1"');
      const features = new Set((await planNow(run)).plan.tasks.map((task) => task.featureId));
      // A feature is walked once before its task texts are written and at most once after.
      for (const before of [true, false]) {
        const walks = walked("task-walk").filter((item) => /"texts_written":\s*false\}\s*<\/data>/.test(item.text) === before);
        expect(walks.length).toBeLessThanOrEqual(features.size);
      }
      expect(walked("task-walk").length).toBeGreaterThan(0);
      // The walks found nothing. The stand-in writes no task texts, and the plan screen says so.
      expect(preview.reviewNotes).toEqual([expect.stringContaining("only a general description")]);
    } finally {
      await run.close();
    }
  });
});
