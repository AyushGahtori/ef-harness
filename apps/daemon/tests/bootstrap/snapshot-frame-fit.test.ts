// covers: AREA-DAEMON — a snapshot reply is trimmed (newest entries kept, the largest list first) until it fits the frame budget, and never mutates the values it was given
import { describe, expect, it } from "vitest";
import { fitSectionsToBudget, jsonBytes } from "../../src/bootstrap/snapshot-frame-fit.js";

const items = (count: number, size: number, tag = "x") =>
  Array.from({ length: count }, (_, index) => ({ index, text: `${tag}${index}`.padEnd(size, "."), }));

describe("fitSectionsToBudget", () => {
  it("leaves a snapshot that already fits untouched", () => {
    const sections: Record<string, unknown> = { board: { cards: items(3, 10) }, chat: { messages: items(2, 10) } };
    const before = JSON.stringify(sections);
    const result = fitSectionsToBudget(sections, 1_000_000);
    expect(result.fits).toBe(true);
    expect(result.trims).toEqual([]);
    expect(JSON.stringify(sections)).toBe(before);
  });

  it("trims the largest list inside a section and keeps the newest entries", () => {
    const cards = items(400, 2_000, "card");
    const sections: Record<string, unknown> = { board: { cards, title: "b" }, chat: { messages: items(2, 10) } };
    const budget = 200_000;
    const result = fitSectionsToBudget(sections, budget);
    expect(result.fits).toBe(true);
    expect(jsonBytes(sections)).toBeLessThanOrEqual(budget);
    expect(result.trims.length).toBeGreaterThan(0);
    expect(result.trims[0]).toMatchObject({ section: "board", field: "cards", before: 400 });
    const kept = (sections.board as { cards: Array<{ index: number }> }).cards;
    expect(kept[kept.length - 1].index).toBe(399);
    expect(kept.length).toBeLessThan(400);
    expect(kept[0].index).toBeGreaterThan(0);
  });

  it("trims a top-level array section", () => {
    const sections: Record<string, unknown> = { events: items(300, 1_000, "e") };
    const result = fitSectionsToBudget(sections, 50_000);
    expect(result.fits).toBe(true);
    expect(result.trims[0]).toMatchObject({ section: "events", field: null });
    const kept = sections.events as Array<{ index: number }>;
    expect(kept[kept.length - 1].index).toBe(299);
  });

  it("does not mutate the arrays or the section objects it was given (values are replaced)", () => {
    const original = items(200, 1_000, "o");
    const board = { cards: original, title: "t" };
    const sections: Record<string, unknown> = { board };
    const snapshotOfOriginal = JSON.stringify(original);
    fitSectionsToBudget(sections, 20_000);
    expect(JSON.stringify(original)).toBe(snapshotOfOriginal);
    expect(board.cards).toBe(original);
    expect(sections.board).not.toBe(board);
  });

  it("stops with fits=false when the overflow is not in any list (no endless loop)", () => {
    const sections: Record<string, unknown> = { board: { title: "x".repeat(100_000) } };
    const result = fitSectionsToBudget(sections, 1_000);
    expect(result.fits).toBe(false);
    expect(result.trims).toEqual([]);
  });

  it("reports each trim with the size it was at, so the log shows what grew", () => {
    const sections: Record<string, unknown> = { discovery: { decisions: items(120, 500, "d") } };
    const result = fitSectionsToBudget(sections, 30_000);
    expect(result.trims.length).toBeGreaterThan(1);
    for (let i = 1; i < result.trims.length; i += 1) {
      expect(result.trims[i].bytesBefore).toBeLessThan(result.trims[i - 1].bytesBefore);
    }
    expect(result.fits).toBe(true);
  });
});
