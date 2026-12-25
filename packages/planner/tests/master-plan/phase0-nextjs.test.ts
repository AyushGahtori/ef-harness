// covers: AREA-PLAN — WP15: the Next.js stack scaffolds the App Router; other stacks keep today's Phase 0 catalog
import { describe, expect, it } from "vitest";
import { Phase0RecipeGenerator } from "../../src/master-plan/phase0-recipe-generator.js";
import { isNextStack, normalizeStackName } from "../../src/stack-names.js";

const generator = new Phase0RecipeGenerator();

function scaffold(stack?: readonly string[]) {
  const plan = generator.generate({ projectKind: "web_saas", ...(stack === undefined ? {} : { stack }) });
  const p01 = plan.recipes.find((recipe) => recipe.id === "P0.1");
  if (!p01) throw new Error("P0.1 missing");
  return { plan, p01 };
}

describe("Phase 0 for the Next.js stack", () => {
  it("P0.1 owns the Next.js scaffold files and the navigation component that links the main screens", () => {
    const { plan, p01 } = scaffold(["Next.js", "TypeScript"]);

    expect(p01.writeScope).toEqual(
      expect.arrayContaining([
        "package.json",
        "next.config.mjs",
        "src/app/layout.tsx",
        "src/app/globals.css",
        "src/components/navigation/AppNavigation.tsx",
      ]),
    );
    expect(p01.expectedOutputs).toContain("src/components/navigation/AppNavigation.tsx");
    expect(p01.writeScope).not.toContain("src/server.ts");
    expect(p01.steps.join("\n")).toContain("AppNavigation");
    expect(plan.recipes.map((recipe) => recipe.id)).not.toContain("P0.9");
  });

  it("no other recipe writes the Next.js root layout, so the scaffold stays disjoint", () => {
    const { plan } = scaffold(["Next.js"]);
    for (const recipe of plan.recipes) {
      if (recipe.id === "P0.1") continue;
      expect(recipe.writeScope).not.toContain("src/app/layout.tsx");
      expect(recipe.writeScope).not.toContain("src/components/navigation/AppNavigation.tsx");
    }
  });

  it("without a stack, Phase 0 is exactly the existing catalog", () => {
    const withoutStack = generator.generate({ projectKind: "web_saas" });
    const otherStack = generator.generate({ projectKind: "web_saas", stack: ["Node.js", "SQLite"] });
    expect(otherStack).toEqual(withoutStack);

    const { p01 } = scaffold();
    expect(p01.writeScope).toContain("src/server.ts");
    expect(p01.writeScope).not.toContain("next.config.mjs");
    expect(p01.writeScope).not.toContain("src/components/navigation/AppNavigation.tsx");
  });

  it("a brownfield project ignores the Next.js stack and keeps the brownfield recipes", () => {
    const plain = generator.generate({ projectKind: "web_saas", brownfield: true });
    const next = generator.generate({ projectKind: "web_saas", brownfield: true, stack: ["Next.js"] });
    expect(next).toEqual(plain);
  });

  it("normalises stack names, so Next.js, nextjs and NEXT JS are the same stack", () => {
    expect(normalizeStackName("Next.js")).toBe("nextjs");
    expect(isNextStack(["NEXT JS"])).toBe(true);
    expect(isNextStack(["nextjs"])).toBe(true);
    expect(isNextStack(["Node.js"])).toBe(false);
    expect(isNextStack(undefined)).toBe(false);
  });
});

describe("the router's texts", () => {
  const plan = (stack: string[]) => new Phase0RecipeGenerator().generate({ projectKind: "web_saas", stack } as never).recipes;
  const text = (stack: string[]) => JSON.stringify(plan(stack));

  it("stand only where the starter's router is written", () => {
    expect(text(["TypeScript", "Vite", "React"])).toContain("src/http/router.ts");
    expect(text(["TypeScript", "Express"])).not.toContain("src/http/router.ts");
    expect(text(["TypeScript", "Express"])).toContain("Add one shared error and response envelope");
    expect(text(["HTML", "vanilla JavaScript"])).not.toContain("src/http/router.ts");
  });
});
