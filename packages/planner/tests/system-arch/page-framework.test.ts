// covers: AREA-PLAN — screens without anything to draw them would leave the app without a page
import { describe, expect, it } from "vitest";
import { dropUnplanned, withPageFramework } from "../../src/system-arch/synthesizer.js";

const skeleton = (names: string[], screens: unknown[] = [{ route: "/" }]) => ({ screens, stack: names.map((name) => ({ name, version: "1", boundary: "x" })) }) as never;
const names = (value: { stack: readonly { name: string }[] }) => value.stack.map((item) => item.name);

describe("an app with screens and no page framework", () => {
  it("gets React and Vite, and one that has something already stays as it is", () => {
    expect(names(withPageFramework(skeleton(["TypeScript", "Node.js", "SQLite"])))).toEqual(["TypeScript", "Node.js", "SQLite", "React", "Vite"]);
    for (const own of ["React", "Next.js", "plain HTML", "Express"]) expect(names(withPageFramework(skeleton([own])))).toEqual([own]);
    expect(names(withPageFramework(skeleton(["Node.js"], [])))).toEqual(["Node.js"]);
  });
});

describe("a stack that names only HTML beside an API", () => {
  it("gets the starter's pages, and a plain page without an API stays plain", () => {
    const stack = ["HTML and CSS", "Node.js", "SQLite"];
    const withApi = { ...(skeleton(stack) as object), contracts: [{ route: "/api/orders" }] } as never;
    expect(names(withPageFramework(withApi))).toEqual([...stack, "React", "Vite"]);
    expect(names(withPageFramework(skeleton(["HTML and CSS"])))).toEqual(["HTML and CSS"]);
  });
});

describe("a risk plan beside the product plan", () => {
  const design = {
    risks: [{ id: "risk:stale", mitigation: "The page reloads its list every 30 seconds" }, { id: "risk:twice", mitigation: "A unique key" }],
    quality_targets: [{ name: "Owner list freshness", value: "within 30 seconds" }],
    operations: { backup: "Copy the database file to a backup folder at each start", deploy: "one command" },
  } as never;

  it("loses what happens by itself and the plan never asked for", () => {
    const out = dropUnplanned(design, "The new order appears after the owner reloads the page.") as never as { risks: { id: string }[]; quality_targets: unknown[]; operations: { backup: string } };
    expect(out.risks.map((item) => item.id)).toEqual(["risk:twice"]);
    expect(out.quality_targets).toEqual([]);
    expect(out.operations.backup).toContain("By hand");
  });

  it("keeps it where the plan asks for it", () => {
    expect(dropUnplanned(design, "The list is refreshed automatically.")).toBe(design);
  });
});

it("keeps a goal for how fast the app answers", () => {
  const skeleton = { quality_targets: [{ target: "Every page shows within 2 seconds" }], risks: [{ risk: "Old list", mitigation: "The list reloads every 30 seconds" }] } as unknown as Parameters<typeof dropUnplanned>[0];
  const kept = dropUnplanned(skeleton, "A customer places an order.");
  expect(kept.quality_targets).toHaveLength(1);
  expect(kept.risks).toHaveLength(0);
});
