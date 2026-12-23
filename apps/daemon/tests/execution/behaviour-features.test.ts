// covers: AREA-EXECUTION — the report of what was tried names the person's features, not EF's own first setup
import { describe, expect, it } from "vitest";
import { readFeatureJourneys } from "../../src/execution/journey-check.js";

describe("the features a finished app is reported on", () => {
  it("leaves EF's first setup out", () => {
    const queries: string[] = [];
    const db = { writer: { prepare: (sql: string) => (queries.push(sql), { all: () => [] }) } };
    readFeatureJourneys(db as never);
    expect(queries.find((sql) => sql.includes("kind = 'feature'"))).toContain("id <> 'phase0-foundation'");
  });
});
