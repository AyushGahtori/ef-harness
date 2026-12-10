// covers: scorecard check 9 journey runner (D8) — a journey is real only when it fails for a connection, assertion or Playwright reason
import { describe, expect, it } from "vitest";
import { journeysFrom, runJourneys, unreachableBaseUrl } from "../../../../scripts/plan-journeys.mjs";

function task(checks: { id: string; entryPoint: string; expected?: string; exportName?: string }[]) {
  return { featureId: "F-Core", checks: checks.map((check) => ({ kind: "api", input: "", assertion: "", expected: "ok", ...check })) };
}

describe("journey scripts with no app running (D8)", () => {
  it("builds one journey per check that has an entry point", () => {
    const journeys = journeysFrom([task([{ id: "c1", entryPoint: "GET /health" }, { id: "c2", entryPoint: "" }])]);
    expect(journeys.map((journey) => journey.check.id)).toEqual(["c1"]);
  });

  it("counts an API journey as real when it cannot connect to a free port", async () => {
    const baseUrl = await unreachableBaseUrl();
    expect(baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const [verdict] = runJourneys(journeysFrom([task([{ id: "api", entryPoint: "GET /health" }])]), baseUrl);
    expect(verdict?.status).toBe("real");
  });

  it("does not count an unsupported entry point as real", async () => {
    const [verdict] = runJourneys(journeysFrom([task([{ id: "odd", entryPoint: "open the settings screen" }])]), await unreachableBaseUrl());
    expect(verdict?.status).toBe("not_real");
    expect(verdict?.reason).toContain("not supported");
  });

  it("shows a module journey as cannot run here, not as real or not real", async () => {
    const [verdict] = runJourneys(
      journeysFrom([task([{ id: "mod", entryPoint: "src/missing/file.ts", exportName: "run", expected: "ok" }])]),
      await unreachableBaseUrl(),
    );
    expect(verdict?.status).toBe("cannot_run");
  });
});
