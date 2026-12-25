// covers: AREA-PLAN — screens without anything to draw them would leave the app without a page
import { describe, expect, it } from "vitest";
import { unaskedByItself, withPageFramework } from "../../src/system-arch/synthesizer.js";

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

describe("a screen toolkit that is not a web one", () => {
  it.each(["Flutter", "Swift", "SwiftUI", "Streamlit", "Tkinter", "Tauri"])("stays as it is: %s", (name) => {
    expect(names(withPageFramework(skeleton(["Python", name])))).toEqual(["Python", name]);
  });
});

describe("what a design promises to do by itself", () => {
  const design = {
    risks: [{ risk: "A nightly copy can fail unnoticed" }, { id: "risk:twice", mitigation: "A unique key" }],
    quality_targets: [{ target: "Every page shows within 2 seconds" }],
    operations: { backup: "A nightly copy of the database file, the last 14 kept.", deploy: "one command" },
  } as never;

  it.each(["The app keeps a copy of the data every night.", "Back up the bookings each day.", "Die App sichert die Daten jede Nacht automatisch.", "A customer places an order."])("is never taken out: %s", (planned) => {
    const before = JSON.stringify(design);
    unaskedByItself(design, planned);
    expect(JSON.stringify(design)).toBe(before);
  });

  it("is asked about where no planned line says it, and not where one does", () => {
    expect(unaskedByItself(design, "A customer places an order.")).toHaveLength(2);
    expect(unaskedByItself(design, "The list is refreshed automatically.")).toEqual([]);
  });
});

describe("a word that only also names something that draws pages", () => {
  const skeleton = (name: string) => ({ stack: [{ name: "TypeScript" }, { name }], screens: [{ route: "/" }], contracts: [{ route: "/api/x" }] }) as never;
  const added = (name: string) => withPageFramework(skeleton(name)).stack.length > 2;
  it("does not count in another sense", () => {
    for (const name of ["Docker Compose", "SOLID layering", "Swing trade rules", "Qt-free core"]) expect(added(name), name).toBe(true);
  });
  it("counts as the product's whole name", () => {
    for (const name of ["Jetpack Compose", "Compose Multiplatform", "SolidJS", "Solid", "Java Swing", "Qt 6", "PyQt"]) expect(added(name), name).toBe(false);
  });
});
