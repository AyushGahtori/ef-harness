// covers: WP11 — a task instruction is not a product brief; only a brief may settle what the product is for
import { describe, expect, it } from "vitest";
import {
  briefCreditGate,
  describePlanningChange,
  isProductBrief,
  isTaskInstruction,
  retireBriefScopedDecisions,
  shouldAskWhichProduct,
  type DecisionFields,
  type DecisionRecord,
  type DiscoveryDbRepo,
} from "../../src/core/index.js";

const SAMPLES: ReadonlyArray<{ text: string; kind: "instruction" | "brief" | "neither" }> = [
  { text: "Read docs/handoff/11-tests-finish-parallel.md and execute it", kind: "instruction" },
  { text: "Please read docs/handoff/11.md and execute it", kind: "instruction" },
  { text: "fix the tests in package.json", kind: "instruction" },
  { text: "Execute the plan in docs/plan.md, then continue with the next phase", kind: "instruction" },
  { text: "Implement the login flow in src/auth.ts", kind: "instruction" },
  { text: "Continue the work described in TODO.txt", kind: "instruction" },
  { text: "Read my notes and build a todo app", kind: "brief" },
  { text: "Build a Swipe Shop app where small makers list products and customers swipe to save them", kind: "brief" },
  { text: "I want a dashboard that tracks my gym sessions", kind: "brief" },
  { text: "I would like to build a booking app for a salon", kind: "brief" },
  { text: "Create a website for my bakery with online orders", kind: "brief" },
  { text: "Write a tool that converts CSV files into JSON", kind: "brief" },
  { text: "Make it a web platform for swapping books between neighbours.", kind: "brief" },
  { text: "Run the test suite and fix the failures", kind: "neither" },
  { text: "Our office manager needs to approve leave requests", kind: "neither" },
  { text: "", kind: "neither" },
];

describe("isTaskInstruction and isProductBrief (WP11 table)", () => {
  it.each(SAMPLES)("classifies $text as $kind", ({ text, kind }) => {
    expect(isTaskInstruction(text)).toBe(kind === "instruction");
    expect(isProductBrief(text)).toBe(kind === "brief");
  });

  it("treats a long text as a brief, not an instruction, once it reaches 400 characters", () => {
    const long = `Read docs/handoff/11.md and execute it. ${"x".repeat(420)} Build a shop app.`;
    expect(isTaskInstruction(long)).toBe(false);
    expect(isProductBrief(long)).toBe(true);
  });
});

describe("briefCreditGate", () => {
  const settledFrom = (turnId: string): Pick<DecisionFields, "status" | "basis" | "evidence"> => ({
    status: "settled",
    basis: "explicit",
    evidence: [{ turnId, start: 0, end: 4, quote: "text" }],
  });

  it("blocks an instruction turn from settling purpose, audience or workflows", () => {
    const instruction = "Read docs/handoff/11-tests-finish-parallel.md and execute it";
    for (const criterionId of ["product.purpose", "product.audience", "workflows.primary"]) {
      expect(briefCreditGate({ criterionId, turnText: instruction, turnId: "turn-0001", current: null })).toBe("block");
    }
  });

  it("lets an instruction turn settle an unrelated criterion", () => {
    const instruction = "Read docs/handoff/11-tests-finish-parallel.md and execute it";
    expect(
      briefCreditGate({ criterionId: "constraints.deadline_budget", turnText: instruction, turnId: "turn-0001", current: null }),
    ).toBe("settle");
  });

  it("replaces a settled purpose when a brief names a new one and the old value came from another turn", () => {
    const brief = "Build a Swipe Shop app where small makers list products";
    expect(
      briefCreditGate({
        criterionId: "product.purpose",
        turnText: brief,
        turnId: "turn-0002",
        current: settledFrom("turn-0001"),
      }),
    ).toBe("replace");
  });

  it("keeps a settled purpose that the same turn wrote, a delegated value, or a non-brief turn", () => {
    const brief = "Build a Swipe Shop app where small makers list products";
    expect(
      briefCreditGate({ criterionId: "product.purpose", turnText: brief, turnId: "turn-0002", current: settledFrom("turn-0002") }),
    ).toBe("keep");
    expect(
      briefCreditGate({
        criterionId: "product.purpose",
        turnText: brief,
        turnId: "turn-0002",
        current: { status: "settled", basis: "delegated", evidence: [{ turnId: "turn-0001", start: 0, end: 1, quote: "x" }] },
      }),
    ).toBe("keep");
    expect(
      briefCreditGate({
        criterionId: "product.purpose",
        turnText: "Use Next.js for the frontend",
        turnId: "turn-0002",
        current: settledFrom("turn-0001"),
      }),
    ).toBe("keep");
  });

  it("settles an open purpose from a brief", () => {
    expect(
      briefCreditGate({
        criterionId: "product.purpose",
        turnText: "Build a Swipe Shop app",
        turnId: "turn-0002",
        current: { status: "open", value: null },
      }),
    ).toBe("settle");
  });
});

describe("shouldAskWhichProduct", () => {
  it("asks once, on an instruction turn with no product described", () => {
    const instruction = "Read docs/handoff/11-tests-finish-parallel.md and execute it";
    expect(shouldAskWhichProduct({ turnText: instruction, purposeSettled: false, askedBefore: false })).toBe(true);
    expect(shouldAskWhichProduct({ turnText: instruction, purposeSettled: false, askedBefore: true })).toBe(false);
    expect(shouldAskWhichProduct({ turnText: instruction, purposeSettled: true, askedBefore: false })).toBe(false);
    expect(shouldAskWhichProduct({ turnText: "Build a shop app", purposeSettled: false, askedBefore: false })).toBe(false);
  });
});

describe("describePlanningChange", () => {
  it("names the new purpose and the replaced one, once", () => {
    expect(
      describePlanningChange(
        "Read docs/handoff/11-tests-finish-parallel.md and execute it",
        "Build a Swipe Shop app for small makers.",
      ),
    ).toBe(
      "Now planning: Build a Swipe Shop app for small makers. (Replaced: Read docs/handoff/11-tests-finish-parallel.md and execute it.)",
    );
  });

  it("returns null when nothing was replaced", () => {
    expect(describePlanningChange(null, "Build a shop app")).toBeNull();
    expect(describePlanningChange("Build a shop app", "Build a shop app")).toBeNull();
    expect(describePlanningChange("Build a shop app", null)).toBeNull();
  });
});

describe("retireBriefScopedDecisions", () => {
  function decision(id: string, fields: Partial<DecisionFields> & { status: DecisionFields["status"] }): DecisionRecord {
    return {
      id,
      version: 1,
      title: id,
      text: "",
      credit: 0,
      fields: { criterion: id.replace(/^D-/, "project."), value: null, ...fields } as DecisionFields,
    };
  }

  it("retires only open D-proj decisions whose source turns are all replaced or instruction turns", () => {
    const stored = new Map<string, DecisionRecord>([
      ["D-proj-test-migration", decision("D-proj-test-migration", { status: "open", source_turns: ["turn-0001"] })],
      ["D-proj-shop-rule", decision("D-proj-shop-rule", { status: "open", source_turns: ["turn-0001", "turn-0002"] })],
      ["D-proj-settled", decision("D-proj-settled", { status: "settled", basis: "explicit", value: "x", source_turns: ["turn-0001"] })],
      ["D-proj-no-source", decision("D-proj-no-source", { status: "open" })],
      ["D-corpus-x", decision("D-corpus-x", { status: "open", source_turns: ["turn-0001"] })],
    ]);
    const updates: Array<{ id: string; status: string; basis: unknown; changeSetId: string; rev: number }> = [];
    const repo = {
      listDecisions: () => [...stored.values()],
      updateDecision: (input: {
        id: string;
        fields: DecisionFields;
        changeSetId: string;
        rev: number;
      }) => {
        updates.push({
          id: input.id,
          status: input.fields.status,
          basis: input.fields.basis,
          changeSetId: input.changeSetId,
          rev: input.rev,
        });
        return stored.get(input.id)!;
      },
    } as unknown as Pick<DiscoveryDbRepo, "listDecisions" | "updateDecision">;

    const retired = retireBriefScopedDecisions(repo, {
      changeSetId: "cs-7",
      rev: 7,
      retiredTurnIds: new Set(["turn-0001"]),
    });

    expect(retired).toEqual(["D-proj-test-migration"]);
    expect(updates).toEqual([
      { id: "D-proj-test-migration", status: "not_applicable", basis: undefined, changeSetId: "cs-7", rev: 7 },
    ]);
  });
});
