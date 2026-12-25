// covers: AREA-PLAN — screens without anything to draw them would leave the app without a page
import { describe, expect, it } from "vitest";
import { withPageFramework } from "../../src/system-arch/synthesizer.js";

const skeleton = (names: string[], screens: unknown[] = [{ route: "/" }]) => ({ screens, stack: names.map((name) => ({ name, version: "1", boundary: "x" })) }) as never;
const names = (value: { stack: readonly { name: string }[] }) => value.stack.map((item) => item.name);

describe("an app with screens and no page framework", () => {
  it("gets React and Vite, and one that has something already stays as it is", () => {
    expect(names(withPageFramework(skeleton(["TypeScript", "Node.js", "SQLite"])))).toEqual(["TypeScript", "Node.js", "SQLite", "React", "Vite"]);
    for (const own of ["React", "Next.js", "plain HTML", "Express"]) expect(names(withPageFramework(skeleton([own])))).toEqual([own]);
    expect(names(withPageFramework(skeleton(["Node.js"], [])))).toEqual(["Node.js"]);
  });
});
