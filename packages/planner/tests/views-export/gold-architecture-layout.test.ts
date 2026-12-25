// covers: AREA-PLAN — ARCHITECTURE.md reads in the agreed order, with no ids in the body and no dangling links
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { assembleGoldPlan } from "../../src/views-export/gold-plans/assemble.js";
import { proseText, renderArchitectureMd } from "../../src/views-export/gold-plans/render-architecture-md.js";
import { renderGoldPlanPack } from "../../src/views-export/gold-plans/index.js";
import type { GoldPlanInput } from "../../src/views-export/gold-plans/types.js";

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

const node = (id: string, kind: string, title: string, text: string, fields: Record<string, unknown>) => ({
  id,
  kind,
  title,
  text,
  status: "active",
  fields,
});

const input = (): GoldPlanInput => ({
  nodes: [
    node("F-Auth", "feature", "Auth", "", {}),
    node("D-product-purpose", "decision", "product.purpose", "Sell matched products to shoppers.", { basis: "explicit" }),
    node("D-product-audience", "decision", "Audience", "Shoppers on phones.", { basis: "explicit" }),
    node("D-corpus-privacy-class", "decision", "What privacy, compliance, or personal-data class applies?", "Basic contact data.", { basis: "explicit" }),
    node("entity:Order", "entity", "Order", "", {
      arch_role: "entity",
      table: "orders",
      owner: "F-Auth",
      columns: [
        { name: "id", type: "text", nullable: false },
        { name: "status", type: "text", nullable: false },
      ],
      state_machine: {
        column: "status",
        states: ["open", "paid"],
        transitions: [{ from: "open", to: "paid", trigger: "payment captured" }],
      },
    }),
    node("FLOW-signup", "arch_node", "Sign up", "", {
      arch_role: "flow",
      steps: [{ actor: "visitor", action: "submits the form", contract: "contract:deck-list", entity: "entity:Order" }],
      failure_modes: ["email taken"],
    }),
  ],
  draft: null,
  featurePlans: [],
  tasks: [],
});

describe("prose in ARCHITECTURE.md", () => {
  it("drops the id phrases from stored sentences and keeps the sentence's own punctuation", () => {
    expect(proseText("1. shopper Exhaust all swipes through contract:deck-list on entity:Swipe.")).toBe("1. shopper Exhaust all swipes.");
    expect(proseText("Pay now (contract:checkout-create) and log it in entity:AuditLog.")).toBe("Pay now and log it in AuditLog.");
    expect(proseText("Plain text with no ids stays as it is.")).toBe("Plain text with no ids stays as it is.");
  });
});

const headingsOf = (md: string): string[] => md.split("\n").filter((line) => line.startsWith("## "));
const bodyOf = (md: string): string => md.slice(0, md.indexOf("\n## Sources"));

describe("ARCHITECTURE.md layout", () => {
  it("prints the sections in the agreed order; a WP14 section without data says Not decided yet", () => {
    const md = renderArchitectureMd(assembleGoldPlan(input()));
    expect(headingsOf(md)).toEqual([
      "## Overview",
      "## Not in scope",
      "## Quality targets",
      "## Journeys",
      "## System picture",
      "## Screens",
      "## Data",
      "## Operations",
      "## Risks",
      "## Open questions",
      "## Stack and conventions",
      "## Sources",
    ]);
    expect(md).toContain("## Quality targets\n\nNot decided yet — see open questions.");
  });

  it("shows each decision with what else was possible and what it costs; an old one shows its choice", () => {
    const record = { arch_role: "adr", other_options: [{ option: "A database server", why_not: "Somebody would have to run it" }], worse: "One computer holds everything", rethink_when: "A second shop opens" };
    const plan = input();
    const md = renderArchitectureMd(assembleGoldPlan({ ...plan, nodes: [...plan.nodes, node("adr:file", "decision", "One data file", "All data is in one file.", record), node("adr:old", "decision", "No payments", "Nothing is paid online.", { arch_role: "adr" })] }));
    expect(md).toContain("All data is in one file.\n\n- Also possible: A database server. Not taken: Somebody would have to run it.\n- What gets worse: One computer holds everything.\n- Think again when: A second shop opens.\n");
    expect(md).toContain("#### No payments\n\nNothing is paid online.\n");
  });

  it("numbers the journey steps without contract or entity suffixes", () => {
    const md = renderArchitectureMd(assembleGoldPlan(input()));
    expect(md).toContain("1. visitor: submits the form\n");
    expect(md).not.toMatch(/\(contract|\(entity/);
  });

  it("keeps ids out of the body; they are listed once under Sources", () => {
    const md = renderArchitectureMd(assembleGoldPlan(input()));
    const body = bodyOf(md);
    expect(body).not.toMatch(/contract:|entity:|D-|LEAFGROUP|_\[cites:/);
    expect(md.match(/^## Sources$/gm)).toHaveLength(1);
    expect(md.slice(md.indexOf("## Sources"))).toContain("`D-product-purpose`");
  });

  it("prints each optional section only when its data is supplied", () => {
    const plan = assembleGoldPlan(input());
    expect(renderArchitectureMd(plan)).toContain("## Not in scope\n\nNot in scope: not decided yet — see open questions.");
    const filled = renderArchitectureMd(plan, {
      problem: "Shoppers cannot find a product they can afford.",
      nonGoals: ["Refunds"],
      qualityTargets: [{ name: "Deck load time", value: "300 ms at p95", provedBy: "load test in CI" }],
      screens: [{ route: "/swipe", purpose: "Swipe products", states: ["loading", "ready"], calls: ["GET /api/deck"], owner: "F-Auth" }],
      operations: { deploy: "single container", backup: "nightly" },
      openQuestions: [{ question: "Who pays sales tax?", default: "the shop" }],
    });
    expect(headingsOf(filled)).toEqual(
      expect.arrayContaining(["## Not in scope", "## Quality targets", "## Screens", "## Operations", "## Open questions"]),
    );
    expect(filled).toContain("Problem: Shoppers cannot find a product they can afford.");
  });

  it("writes no link to a file that is not written", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-arch-links-"));
    dirs.push(dir);
    renderGoldPlanPack(dir, input());
    const md = fs.readFileSync(path.join(dir, "ARCHITECTURE.md"), "utf8");
    const links = [...md.matchAll(/\]\(([^)\s]+\.(?:md|mmd|sql))\)/g)].map((match) => match[1] as string);
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) expect(fs.existsSync(path.join(dir, link)), link).toBe(true);
  });
});
