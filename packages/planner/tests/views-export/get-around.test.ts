// covers: AREA-PLAN — ARCHITECTURE.md says how people get around, and the wiring task gets the exact links
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { renderGoldPlanPack } from "../../src/views-export/gold-plans/index.js";
import { swipeFixture } from "../task-author/fixture.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function render(stack: string) {
  const input = swipeFixture();
  const screen = (route: string, more: Record<string, unknown> = {}) => ({ id: `screen:${route}`, kind: "arch_node", title: route, text: route, status: "active", fields: { arch_role: "screen", route, purpose: route, calls: [], screen_owner: "F-Deck", ...more } });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-around-"));
  dirs.push(dir);
  renderGoldPlanPack(dir, {
    ...input,
    nodes: [...input.nodes, screen("/"), screen("/order", { reached_from: [{ from: "/", words: "Order for pickup" }] })],
    draft: { ...(input.draft as object), stack: stack.split(",").map((name) => ({ name, version: "1", boundary: "all" })) },
    masterPlan: { ...input.masterPlan!, projectKind: "web_saas" },
  });
  const wiring = fs.readdirSync(path.join(dir, "tasks")).find((name) => name.includes("fi-app"))!;
  return { architecture: fs.readFileSync(path.join(dir, "ARCHITECTURE.md"), "utf8"), wiring: fs.readFileSync(path.join(dir, "tasks", wiring), "utf8") };
}

describe("how people get around", () => {
  it("is a table, a picture and the exact words for the menu", () => {
    const { architecture, wiring } = render("Vite,React");
    const section = architecture.split("## How people get around")[1]!.split("\n## ")[0]!;
    expect(section).toContain("Visitors start at /.");
    expect(section).toContain('| `/order` | anyone | "Order for pickup" on /; the menu |');
    expect(section).toContain("flowchart LR");
    expect(wiring).toContain('"Order for pickup" to /order');
    expect(section).not.toContain("\u2014");
  });

  it("is left out where EF does not plan menus", () => {
    expect(render("TypeScript").architecture).not.toContain("## How people get around");
  });
});
