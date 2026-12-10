import { afterEach, describe, expect, it } from "vitest";
import { bindKnowledgeGraph } from "@ef-harness/db";
import type { SynthesisInput } from "@ef-harness/planner";
import { ArchitectureStage } from "../../src/pipeline/architecture-stage.js";
import { architectInputChars, fitArchitectInput } from "../../src/pipeline/architecture-input-budget.js";
import { installMigratedStateDbTemplate } from "./state-db-template.js";

const stateDbPool = installMigratedStateDbTemplate("arch-input-budget");
const SETTLED = 90;
const long = (label: string, n: number): string => `${label} ${"detail ".repeat(n)}`.trim();

function bigInput(): SynthesisInput {
  return {
    mode: "greenfield",
    decisions: Array.from({ length: SETTLED }, (_, i) => ({
      id: `D-criterion-${String(i)}`,
      title: `criterion.${String(i)}`,
      text: long(`CHOSEN-VALUE-${String(i)}`, 400),
      basis: "explicit" as const,
    })),
    requirements: Array.from({ length: 800 }, (_, i) => ({
      id: `SI-${String(i)}`,
      kind: "spec_item" as const,
      title: `Requirement ${String(i)}`,
      text: long(`requirement text ${String(i)}`, 300),
      basis: "explicit" as const,
    })),
    researchFacts: Array.from({ length: 60 }, (_, i) => ({
      id: `RF-${String(i)}`,
      title: `Fact ${String(i)}`,
      text: long(`fact ${String(i)}`, 300),
    })),
    crossCuttingRules: [],
  };
}

describe("architect input budget", () => {
  it("leaves an input that already fits exactly as it is", () => {
    const input = bigInput();
    const fitted = fitArchitectInput(input, architectInputChars(input) + 1);
    expect(fitted.input).toBe(input);
    expect(fitted.report.tier).toBe(0);
    expect(fitted.report.fits).toBe(true);
  });

  it("keeps all N settled criteria, with their id, title and chosen value, under a small budget", () => {
    const input = bigInput();
    const budget = 150_000;
    expect(architectInputChars(input)).toBeGreaterThan(budget * 4);
    const fitted = fitArchitectInput(input, budget);

    expect(fitted.report.fits).toBe(true);
    expect(fitted.report.tier).toBeGreaterThan(0);
    expect(fitted.report.afterChars).toBeLessThanOrEqual(budget);
    expect(fitted.input.decisions).toHaveLength(SETTLED);
    expect(fitted.input.requirements).toHaveLength(800);
    expect(fitted.input.researchFacts).toHaveLength(60);
    for (let i = 0; i < SETTLED; i += 1) {
      const kept = fitted.input.decisions.find((d) => d.id === `D-criterion-${String(i)}`);
      expect(kept?.title).toBe(`criterion.${String(i)}`);
      expect(kept?.text.startsWith(`CHOSEN-VALUE-${String(i)}`)).toBe(true);
    }
  });

  it("still sends every decision when nothing can make the input fit", () => {
    const fitted = fitArchitectInput(bigInput(), 1_000);
    expect(fitted.report.fits).toBe(false);
    expect(fitted.report.tier).toBe(5);
    expect(fitted.input.decisions).toHaveLength(SETTLED);
  });
});

describe("ArchitectureStage sends every settled criterion to the architect under a small context budget", () => {
  it("puts all N decision ids and values in the model request", async () => {
    const { stateDb } = stateDbPool.open();
    const graph = bindKnowledgeGraph(stateDb);
    graph.commitChangeSet({
      origin: "chat",
      author: "harness",
      summary: "settled decisions",
      nodes: Array.from({ length: SETTLED }, (_, i) => ({
        op: "create" as const,
        id: `D-criterion-${String(i)}`,
        kind: "decision" as const,
        title: `criterion.${String(i)}`,
        text: long(`CHOSEN-VALUE-${String(i)}`, 400),
        status: "active" as const,
        fields: { basis: "explicit", criterion: `criterion.${String(i)}`, status: "settled" },
      })),
    });
    graph.commitChangeSet({
      origin: "chat",
      author: "harness",
      summary: "requirements",
      nodes: Array.from({ length: 400 }, (_, i) => ({
        op: "create" as const,
        id: `SI-${String(i)}`,
        kind: "spec_item" as const,
        title: `Requirement ${String(i)}`,
        text: long(`requirement text ${String(i)}`, 300),
        status: "active" as const,
        fields: { basis: "explicit" },
      })),
    });

    const requests: string[] = [];
    const stage = new ArchitectureStage({
      stateDb,
      canvasSession: undefined as never,
      model: {
        complete: async (request: unknown) => {
          requests.push(JSON.stringify(request));
          return "";
        },
      } as never,
      now: () => 1_700_000_000_000,
      inputBudgetChars: 150_000,
    });
    await stage.run({});

    expect(requests.length).toBeGreaterThan(0);
    const sent = requests[0] ?? "";
    for (let i = 0; i < SETTLED; i += 1) {
      expect(sent).toContain(`D-criterion-${String(i)}`);
      expect(sent).toContain(`CHOSEN-VALUE-${String(i)}`);
    }
    // The input was well over the budget before it was fitted.
    expect(sent.length).toBeLessThan(400_000);
  });
});

afterEach(() => undefined);
