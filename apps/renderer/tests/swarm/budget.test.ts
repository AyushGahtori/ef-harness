import { describe, expect, it } from "vitest";
import type { ContextItemSummary, SwarmEvent } from "@ef-harness/shared-contracts";
import { pickMood } from "../../src/swarm/mood/moodEngine.js";
import { KIND_LABEL, budgetWords, kindTotals, sparklinePoints } from "../../src/swarm/panel/context/ContextTab.js";
import { BUDGET_HISTORY_LIMIT, createSwarmModel, type SwarmModel } from "../../src/swarm/store/model.js";
import { budgetPercent, budgetView } from "../../src/swarm/store/selectors.js";
import { closeGaps, reduce } from "../../src/swarm/store/reducer.js";
import { envelope, PROJECT, T0 } from "./fixtures.js";

/** Applies the events in order, the way the live path does, and returns the resulting model. */
function modelOf(events: readonly SwarmEvent[]): SwarmModel {
  let model = createSwarmModel(PROJECT);
  events.forEach((event, index) => {
    model = closeGaps(reduce(model, envelope(index + 1, event)));
  });
  return model;
}

const budget = (usedUsd: number, limitUsd: number, at: number = T0): SwarmEvent => ({
  t: "budget.updated",
  at,
  usedUsd,
  limitUsd,
  tokens: 1_000,
});

/** The budget view after a single budget.updated. */
function viewOf(usedUsd: number, limitUsd: number) {
  return budgetView(modelOf([budget(usedUsd, limitUsd)]));
}

describe("budgetView: the warning levels", () => {
  it("is ok below 80%, amber from 80%, and red from 100%", () => {
    expect(viewOf(7.9, 10).level).toBe("ok");
    expect(viewOf(8, 10).level).toBe("amber");
    expect(viewOf(9.9, 10).level).toBe("amber");
    expect(viewOf(10, 10).level).toBe("red");
    expect(viewOf(12, 10).level).toBe("red");
  });

  it("reports the spend, the limit and the ratio", () => {
    expect(viewOf(8, 10)).toEqual({ level: "amber", usedUsd: 8, limitUsd: 10, ratio: 0.8, tokens: 1_000 });
  });

  it("counts 80% as the warning even when floating point puts the ratio just under it (2.4 of 3)", () => {
    expect(viewOf(2.4, 3).level).toBe("amber");
  });

  it("a budget with no limit is always ok, with no ratio", () => {
    const view = viewOf(500, 0);
    expect(view.level).toBe("ok");
    expect(view.limitUsd).toBeNull();
    expect(view.ratio).toBeNull();
    expect(view.usedUsd).toBe(500);
  });

  it("a run with no budget event yet is ok, with nothing spent", () => {
    expect(budgetView(createSwarmModel(PROJECT))).toEqual({
      level: "ok",
      usedUsd: 0,
      limitUsd: null,
      ratio: null,
      tokens: 0,
    });
  });
});

describe("budget words and percent", () => {
  it("says the state in words, so colour is never the only signal", () => {
    expect(budgetWords(viewOf(7.9, 10))).toBe("Within budget: 79% used");
    expect(budgetWords(viewOf(8, 10))).toBe("Warning: 80% of budget used");
    expect(budgetWords(viewOf(9.9, 10))).toBe("Warning: 99% of budget used");
    expect(budgetWords(viewOf(10, 10))).toBe("Budget reached: 100% or more used");
    expect(budgetWords(viewOf(12, 10))).toBe("Budget reached: 120% or more used");
  });

  it("says there is no limit when the budget has none", () => {
    expect(budgetWords(viewOf(500, 0))).toBe("No limit set");
  });

  it("keeps the whole percent where floating point would drop it (57 of 100, 29 of 100)", () => {
    expect(budgetPercent(0.57)).toBe(57);
    expect(budgetPercent(0.29)).toBe(29);
    expect(budgetWords(viewOf(57, 100))).toBe("Within budget: 57% used");
    expect(budgetWords(viewOf(29, 100))).toBe("Within budget: 29% used");
  });
});

describe("budget history and the tokens sparkline", () => {
  it("keeps the newest samples, up to the history limit", () => {
    const events = Array.from({ length: 300 }, (_, index) => budget(index * 0.1, 50, T0 + index * 1_000));
    const model = modelOf(events);
    expect(model.budgetHistory).toHaveLength(BUDGET_HISTORY_LIMIT);
    expect(BUDGET_HISTORY_LIMIT).toBe(240);
    expect(model.budgetHistory[0]?.seq).toBe(300 - BUDGET_HISTORY_LIMIT + 1);
    expect(model.budgetHistory[model.budgetHistory.length - 1]?.seq).toBe(300);
    expect(model.budgetHistory[model.budgetHistory.length - 1]?.usedUsd).toBeCloseTo(29.9, 6);
  });

  it("the sparkline line runs from the lowest value at the bottom to the highest at the top", () => {
    expect(sparklinePoints([1, 2, 3], 100, 10)).toBe("0.0,10.0 50.0,5.0 100.0,0.0");
  });

  it("a sparkline with no samples or one sample still draws something sensible", () => {
    expect(sparklinePoints([], 100, 10)).toBe("");
    expect(sparklinePoints([4], 100, 10)).toBe("0.0,10.0");
    expect(sparklinePoints([5, 5], 100, 10)).toBe("0.0,10.0 100.0,10.0");
  });
});

describe("kindTotals: the bottle's breakdown", () => {
  const item = (id: string, kind: ContextItemSummary["kind"], tokens: number): ContextItemSummary => ({
    id,
    kind,
    title: id,
    tokens,
    updatedAt: T0,
  });

  it("lists every kind in the spec's order, with its tokens and share", () => {
    const totals = kindTotals([item("a", "spec", 300), item("b", "spec", 100), item("c", "code", 100)]);
    expect(totals.map((total) => total.kind)).toEqual(["discovery", "spec", "architecture", "decision", "code", "file"]);
    const spec = totals.find((total) => total.kind === "spec");
    const code = totals.find((total) => total.kind === "code");
    const files = totals.find((total) => total.kind === "file");
    expect(spec?.tokens).toBe(400);
    expect(spec?.share).toBeCloseTo(0.8, 6);
    expect(spec?.label).toBe(KIND_LABEL.spec);
    expect(code?.share).toBeCloseTo(0.2, 6);
    expect(files).toEqual({ kind: "file", label: KIND_LABEL.file, tokens: 0, share: 0 });
  });

  it("an empty bottle has every kind at zero, with no share", () => {
    const totals = kindTotals([]);
    expect(totals).toHaveLength(6);
    expect(totals.every((total) => total.tokens === 0 && total.share === 0)).toBe(true);
  });
});

describe("the mood follows the budget", () => {
  it("the Head is worried from 80% and angry at 100%", () => {
    expect(pickMood(modelOf([budget(8, 10)]), T0 + 1_000)).toBe("worried");
    expect(pickMood(modelOf([budget(10, 10)]), T0 + 1_000)).toBe("angry");
  });

  it("the Head is not worried just under 80%, nor when the run has no limit", () => {
    expect(pickMood(modelOf([budget(7.9, 10)]), T0 + 1_000)).not.toBe("worried");
    expect(pickMood(modelOf([budget(500, 0)]), T0 + 1_000)).not.toBe("worried");
    expect(pickMood(modelOf([budget(500, 0)]), T0 + 1_000)).not.toBe("angry");
  });

  it("the Head is worried at 80% even when floating point puts the ratio just under it (2.4 of 3)", () => {
    expect(pickMood(modelOf([budget(2.4, 3)]), T0 + 1_000)).toBe("worried");
  });
});
