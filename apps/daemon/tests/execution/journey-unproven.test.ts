// covers: AREA-EXECUTION — what was never seen to work is named, and the worker reads the finished app's steps first
import { describe, expect, it } from "vitest";
import { journeyForWorker, readFeatureJourneys, unprovenBehaviours } from "../../src/execution/journey-check.js";

const STEPS = [
  { do: "goto", path: "/" },
  { do: "fill", target: "label=Title", value: "Dune" },
  { do: "click", target: "role=button[name=Add]" },
  { do: "expectText", text: "Dune" },
  { do: "reload" },
  { do: "expectText", text: "Dune" },
];

/** A plan with one feature, its journey and one requirement. */
const db = {
  writer: {
    prepare: (sql: string) => ({
      all: () => {
        if (sql.includes("kind = 'check'")) return [{ fields: JSON.stringify({ gate: "feature_journey", feature: "F-books", journey_steps: STEPS }) }];
        if (sql.includes("kind = 'feature'")) return [{ id: "F-books", title: "Reading list" }];
        if (sql.includes("'spec_item'")) return [{ id: "REQ-1", kind: "spec_item", title: "Books", text: "Users can add and delete books.", fields: JSON.stringify({ feature: "F-books" }) }];
        return [];
      },
    }),
  },
} as never;

describe("what stays unproven", () => {
  const journeys = readFeatureJourneys(db);
  const result = (status: "passed" | "not_tested") => [{ featureId: "F-books", title: "Reading list", status, detail: "" }];

  it("names a promised behaviour no passed journey showed", () => {
    expect(unprovenBehaviours(db, journeys, result("passed"))).toEqual(['that deleting works in "Reading list"']);
  });

  it("names an example the planner wrote as prose, which nothing ran", () => {
    const prose = { feature: "F-books", entry_point: "src/books.mjs", export: "addBook", kind: "unit", input: 'addBook("x") then list()', expected: "[{...}]" };
    const prepare = (db as { writer: { prepare: (sql: string) => { all: () => unknown[] } } }).writer.prepare;
    const withProse = {
      writer: { prepare: (sql: string) => ({ all: () => [...prepare(sql).all(), ...(sql.includes("kind = 'check'") ? [{ id: "c-prose", fields: JSON.stringify(prose) }] : [])] }) },
    } as never;
    expect(unprovenBehaviours(withProse, journeys, result("passed"))).toContain('that addBook behaves as planned in "Reading list"');
  });

  it("leaves a feature nobody tried to the list of untried ones", () => {
    expect(unprovenBehaviours(db, journeys, result("not_tested"))).toEqual([]);
  });

  it("gives a worker the steps before it writes code", () => {
    const brief = journeyForWorker(db, "F-books");
    expect(brief).toContain("How the finished app will be checked");
    expect(brief).toContain('3. click role=button[name=Add]');
    expect(journeyForWorker(db, "F-other")).toBe("");
  });
});

describe("a saved journey with a fixed date", () => {
  const planned = new Date(2026, 11, 24, 12).getTime();
  const saved = [
    { do: "goto", path: "/" },
    { do: "fill", target: "label=Pickup date", value: "2026-12-26" },
    { do: "expectValue", target: "label=Pickup date", value: "2026-12-26" },
  ];
  const old = {
    writer: {
      prepare: (sql: string) => ({
        all: () => {
          if (sql.includes("kind = 'check'")) return [{ created_at: planned, fields: JSON.stringify({ gate: "feature_journey", feature: "F-order", journey_steps: saved }) }];
          return sql.includes("kind = 'feature'") ? [{ id: "F-order", title: "Order" }] : [];
        },
      }),
    },
  } as never;

  it("is read as days from the day it was planned", () => {
    expect(readFeatureJourneys(old)[0]!.steps[1]).toEqual({ do: "fill", target: "label=Pickup date", value: "{{today+2}}" });
  });

  it("reaches a worker as a date of today, with a word not to write it into the code", () => {
    const brief = journeyForWorker(old, "F-order", new Date(2027, 0, 10, 12).getTime());
    // The 26th was a Saturday: the date counted from the day of the check is a Saturday too.
    expect(brief).toContain('type "2027-01-16" into label=Pickup date');
    expect(brief).toContain("never write one into the code");
  });
});
