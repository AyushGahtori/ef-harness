// covers: AREA-PLAN — the setup tasks say what the starter holds, and the stack names what EF really uses
import { describe, expect, it } from "vitest";
import { NODE_NEEDED } from "@ef-harness/shared-contracts";
import { phase0Catalog } from "../../src/master-plan/phase0-catalog.js";
import { filesForTask } from "../../src/phase0/index.js";
import { assembleGoldPlan } from "../../src/views-export/gold-plans/assemble.js";

const profile = { projectKind: "web_saas" as const, brownfield: false };
const stack = "TypeScript 5, React 18, Vite 5";

describe("the starter and the stack", () => {
  it("names no second test tool in a setup task and writes no configuration for one", () => {
    const recipes = [...phase0Catalog(profile as never).values()].filter((recipe) => /^P0\.\d$/.test(recipe.id));
    expect(JSON.stringify(recipes)).not.toMatch(/vitest|playwright|style dictionary|shadcn/i);
    const files = recipes.flatMap((recipe) => Object.keys(filesForTask(recipe.id, "web_saas", stack)));
    expect(files).not.toContain("vitest.config.ts");
    expect(files).not.toContain("playwright.config.ts");
  });

  it("lists no setup file that the starter does not write", () => {
    // The lock file comes from the package install.
    const listed = [...phase0Catalog(profile as never).values()]
      .filter((recipe) => /^P0\.\d$|TestRunner/.test(recipe.id))
      .flatMap((recipe) => recipe.expectedOutputs)
      .filter((output) => !output.includes("*") && output !== "pnpm-lock.yaml");
    const written = Array.from({ length: 8 }, (_, index) => Object.keys(filesForTask(`P0.${String(index + 1)}`, "web_saas", stack))).flat();
    expect(listed.filter((output) => !written.includes(output))).toEqual([]);
  });

  it("asks for the Node.js a build demands and names one test runner", () => {
    const plan = assembleGoldPlan({
      nodes: [],
      draft: { stack: [{ name: "Node.js", version: "20", boundary: "server" }, { name: "Vitest", version: "3", boundary: "tests" }, { name: "React", version: "18", boundary: "pages" }] },
      featurePlans: [],
      tasks: [],
    });
    expect(plan.stack.map((row) => [row.name, row.version])).toEqual([["Node.js", `${NODE_NEEDED.join(".")} or newer`], ["React", "18"], ["node:test", "part of Node.js"]]);
  });
});
