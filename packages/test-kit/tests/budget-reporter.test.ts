// covers: AREA-TOOLING — budget rules: slow fast files fail, system files use their listed budget, last-run keeps other files
import { describe, expect, it } from "vitest";
import { mergeLastRun, mergeTimings, summarizeBudget, tierOfFile, tierWallViolation, type FileTiming } from "../src/index.js";

const timing = (file: string, ms: number, state: FileTiming["state"] = "passed"): FileTiming => ({
  file,
  tier: tierOfFile(file),
  ms,
  state,
});

describe("budget reporter rules", () => {
  it.each([
    ["packages/a/src/x.test.ts", "fast"],
    ["packages/a/src/x.test.tsx", "fast"],
    ["packages/a/src/x.system.test.ts", "system"],
    ["tests/e2e/x.release.test.mjs", "release"],
  ])("tier of %s is %s", (file, tier) => {
    expect(tierOfFile(file)).toBe(tier);
  });

  it("warns above 1 s and fails above 2 s for fast files", () => {
    const summary = summarizeBudget([timing("a.test.ts", 900), timing("b.test.ts", 1_500), timing("c.test.ts", 2_500)]);
    expect(summary.violations.map((v) => [v.severity, v.message.includes("c.test.ts")])).toEqual([
      ["warn", false],
      ["fail", true],
    ]);
  });

  it("uses the budget.json limit for a listed system file and the default for the rest", () => {
    const budget = { systemFileDefaultSeconds: 15, files: { "x.system.test.ts": 40 } };
    const summary = summarizeBudget(
      [timing("x.system.test.ts", 30_000), timing("y.system.test.ts", 20_000)],
      budget,
    );
    expect(summary.violations.map((v) => v.message)).toEqual([
      expect.stringContaining("y.system.test.ts took 20.00s"),
    ]);
  });

  it("lists the 10 slowest files first", () => {
    const files = Array.from({ length: 12 }, (_, index) => timing(`f${index}.test.ts`, index * 10));
    const { slowest } = summarizeBudget(files);
    expect(slowest).toHaveLength(10);
    expect(slowest[0]?.file).toBe("f11.test.ts");
  });

  it("checks the tier wall clock against its budget", () => {
    expect(tierWallViolation("fast", 59_000)).toBeNull();
    expect(tierWallViolation("fast", 61_000)?.severity).toBe("fail");
    expect(tierWallViolation("system", 121_000, undefined, { systemTierSeconds: 200 })).toBeNull();
  });

  it("keeps the previous timings of files a partial run did not touch", () => {
    const merged = mergeTimings(
      { updatedAt: "old", files: { "a.test.ts": { tier: "fast", ms: 100 }, "b.test.ts": { tier: "fast", ms: 200 } } },
      [timing("a.test.ts", 150)],
      "new",
    );
    expect(merged.files).toEqual({ "a.test.ts": { tier: "fast", ms: 150 }, "b.test.ts": { tier: "fast", ms: 200 } });
  });

  it("keeps earlier failures for files that did not run, and drops files that now pass", () => {
    const last = mergeLastRun(
      { updatedAt: "old", failedFiles: ["a.test.ts", "b.test.ts"], passedFiles: [] },
      [timing("a.test.ts", 10, "passed"), timing("c.test.ts", 10, "failed")],
      "new",
    );
    expect(last.failedFiles).toEqual(["b.test.ts", "c.test.ts"]);
    expect(last.passedFiles).toEqual(["a.test.ts"]);
  });
});
