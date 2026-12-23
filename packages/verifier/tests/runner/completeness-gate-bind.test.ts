// covers: AREA-VERIFIER — verifierLeafAudit infers exported functions as produces so silent stub bodies are caught
import { describe, expect, it } from "vitest";
import { createCompletenessGateRunner } from "@ef-harness/completeness-gate";
import { verifierLeafAudit } from "../../src/runner/completeness-gate-bind.js";

describe("verifierLeafAudit inferred produces for stub detection", () => {
  it("catches silent empty and constant-return exported stub functions when produces is omitted", () => {
    const runner = createCompletenessGateRunner();
    const report = runner.runLeafStaticAudit(
      verifierLeafAudit({
        taskId: "T-stub",
        files: [
          {
            path: "src/notes.ts",
            status: "added",
            beforeText: "",
            afterText: [
              "export function saveNotes(_items: unknown[]) {}",
              "export function App() { return null; }",
              "export const loadNotes = () => [];",
            ].join("\n"),
          },
        ],
        writeScope: ["src/notes.ts"],
      }),
    );

    expect(report.passed).toBe(false);
    const stubRules = report.findings.filter((f) => f.ruleId === "ast.stub");
    expect(stubRules.length).toBe(3);
  });

  it("does not flag real non-trivial exported functions", () => {
    const runner = createCompletenessGateRunner();
    const report = runner.runLeafStaticAudit(
      verifierLeafAudit({
        taskId: "T-real",
        files: [
          {
            path: "src/math.ts",
            status: "added",
            beforeText: "",
            afterText: [
              "export function add(a: number, b: number): number { return a + b; }",
              "export const isPositive = (n: number): boolean => n > 0;",
            ].join("\n"),
          },
        ],
        writeScope: ["src/math.ts"],
      }),
    );

    expect(report.findings.filter((f) => f.ruleId === "ast.stub")).toEqual([]);
  });
});
