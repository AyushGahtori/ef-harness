// covers: AREA-PLAN — DECISIONS.md groups decisions by topic, drops id-only rows, and keeps every answer whole
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { renderGoldPlanPack } from "../../src/views-export/gold-plans/index.js";
import type { GoldPlanInput } from "../../src/views-export/gold-plans/types.js";

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

const decision = (id: string, title: string, text: string, basis = "explicit") => ({
  id,
  kind: "decision",
  title,
  text,
  status: "active",
  fields: { basis },
});

const longAnswer = "Keep every answer whole. ".repeat(12).trim();

const input = (): GoldPlanInput => ({
  nodes: [
    decision("D-product-purpose", "product.purpose", "Sell matched products to shoppers."),
    decision("D-product-audience", "Audience", "Shoppers on phones, a | b pipe and a\nsecond line."),
    decision("D-proj-checkout", "Buy Now scope", longAnswer),
    decision("D-corpus-privacy-class", "What privacy, compliance, or personal-data class applies?", "Basic contact data."),
    decision("adr:stripe-checkout", "Use hosted Stripe Checkout", "Signed webhook fulfillment."),
    decision("D-deploy-target", "Deployment target", "local_machine"),
    decision("endpoint.get_deck", "GET /api/deck", "GET /api/deck"),
    decision("entity.order", "Order", "Order"),
    decision("screen.swipe_deck", "Swipe Deck", "Swipe Deck"),
    decision("state.paid", "paid", "paid"),
    decision("integration.stripe_checkout", "Stripe Checkout", "Stripe Checkout"),
    decision("transition.paid_ordered", "transition.paid_ordered", "transition.paid_ordered"),
    decision("endpoint.record_swipe", "POST /api/swipes — Record swipe", "POST /api/swipes: records a swipe and enforces the budget."),
  ],
  draft: null,
  featurePlans: [],
  tasks: [],
});

function render(extra: ReturnType<typeof decision>[] = []): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-decisions-"));
  dirs.push(dir);
  renderGoldPlanPack(dir, { ...input(), nodes: [...input().nodes, ...extra] });
  return fs.readFileSync(path.join(dir, "DECISIONS.md"), "utf8");
}

describe("DECISIONS.md", () => {
  it("groups rows by topic in order, with Other last so nothing disappears", () => {
    const md = render();
    const headings = md.split("\n").filter((line) => line.startsWith("## "));
    expect(headings).toEqual(["## Product", "## This project", "## Platform", "## Architecture", "## Other"]);
    const section = (heading: string): string => md.split(/^## /m).find((part) => part.startsWith(`${heading}\n`)) ?? "";
    expect(section("Product")).toContain("| Product purpose |");
    expect(section("Product")).toContain("| Audience |");
    expect(section("This project")).toContain("| Buy Now scope |");
    expect(section("Platform")).toContain("What privacy, compliance, or personal-data class applies?");
    expect(section("Architecture")).toContain("| Use hosted Stripe Checkout |");
    expect(section("Other")).toContain("| Deployment target |");
  });

  it("puts the owner's answers first, groups EF's choices after them and leaves out what does not apply", () => {
    const md = render([
      decision("D-corpus-data-backup", "Backups", "copy_the_file", "delegated"),
      decision("D-corpus-billing-refunds", "How are refunds applied?", "not_applicable"),
    ]);
    const headings = md.split("\n").filter((line) => line.startsWith("## "));
    expect(headings.at(-1)).toBe("## Chosen by EF, because you did not say");
    expect(md.slice(md.indexOf("## Chosen by EF"))).toContain("| Backups |");
    expect(md).not.toContain("not_applicable");
    expect(md).not.toContain("refunds");
  });

  it("drops rows whose answer only repeats the id or the question", () => {
    const md = render();
    for (const dropped of ["entity.order", "endpoint.get_deck", "screen.swipe_deck", "state.paid", "integration.stripe_checkout", "transition.paid_ordered"]) {
      expect(md).not.toContain(dropped);
    }
    expect(md).not.toContain("| Order | Order |");
    expect(md).not.toContain("| Swipe Deck | Swipe Deck |");
    // A route row whose answer says more than its title is kept.
    expect(md).toContain("POST /api/swipes: records a swipe and enforces the budget.");
  });

  it("keeps every answer whole and escapes table characters", () => {
    const md = render();
    expect(md).toContain(longAnswer);
    expect(md).toContain("a \\| b pipe and a<br>second line.");
    for (const line of md.split("\n").filter((item) => item.startsWith("| "))) {
      expect(line.endsWith(" |")).toBe(true);
    }
  });
});
