// covers: AREA-PLAN — the plan files say the shared pieces once, and the final wiring task fills the route table
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { planAuthorWorld, renderGoldPlanPack } from "../../src/views-export/gold-plans/index.js";
import { swipeFixture } from "../task-author/fixture.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function inputWith(router: boolean) {
  const input = swipeFixture();
  const master = input.masterPlan!;
  const phase0 = master.phase0.map((recipe) =>
    recipe.id === "P0.1" && router ? { ...recipe, writeScope: [...recipe.writeScope, "src/server.ts", "src/http/router.ts"], expectedOutputs: [...recipe.expectedOutputs, "src/server.ts"] } : recipe,
  );
  return { ...input, masterPlan: { ...master, projectKind: "web_saas" as const, phase0 } };
}

function render(router: boolean): { architecture: string; wiring: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-blocks-"));
  dirs.push(dir);
  renderGoldPlanPack(dir, inputWith(router));
  const wiring = fs.readdirSync(path.join(dir, "tasks")).find((name) => name.includes("fi-app"))!;
  return { architecture: fs.readFileSync(path.join(dir, "ARCHITECTURE.md"), "utf8"), wiring: fs.readFileSync(path.join(dir, "tasks", wiring), "utf8") };
}

describe("shared building blocks", () => {
  it("stand in ARCHITECTURE.md, reach the task author, and shape the wiring task", () => {
    const { architecture, wiring } = render(true);
    const section = architecture.split("## Shared building blocks")[1]!.split("\n## ")[0]!;
    expect(section).toContain("Router (src/http/router.ts)");
    expect(section).toContain("Error shape (src/http/envelope.ts)");
    expect(wiring).toContain("routes table of src/server.ts");
    const world = planAuthorWorld(inputWith(true));
    expect(world.handlers).toBe(true);
    expect(world.conventions.join("\n")).toContain("context: { params: Record<string, string> }");
  });

  it("say nothing about routes where the first setup writes no router", () => {
    expect(render(false).architecture).not.toContain("Router (src/http/router.ts)");
    expect(planAuthorWorld(inputWith(false)).handlers).toBeUndefined();
  });
});
