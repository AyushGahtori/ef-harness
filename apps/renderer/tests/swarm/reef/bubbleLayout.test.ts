import { describe, expect, it } from "vitest";
import type { ActionVerb } from "@ef-harness/shared-contracts";
import { STAGE_HEIGHT, STAGE_WIDTH } from "../../../src/swarm/reef/layout/scale.js";
import {
  BUBBLE_EXPANDED_LIMIT,
  BUBBLE_TEXT_MAX,
  PRIORITY,
  STAGE_MARGIN,
  actionBubbleText,
  bubbleHeight,
  bubbleWidth,
  clampText,
  iconForVerb,
  resolveBubbleLayout,
  wrapLines,
  type BubbleInput,
} from "../../../src/swarm/reef/fx/bubbleLayout.js";

describe("bubble text, wrapping, and verb icons", () => {
  it("clamps text to 28 chars with ellipsis and formats actionBubbleText", () => {
    expect(clampText("  Read   state.sql  ")).toBe("Read state.sql");
    expect(clampText("a".repeat(28))).toHaveLength(BUBBLE_TEXT_MAX);

    const clamped = clampText("Write src/very/long/module/path/gateway.ts");
    expect(clamped.length).toBeLessThanOrEqual(BUBBLE_TEXT_MAX);
    expect(clamped.endsWith("...")).toBe(true);

    const action = actionBubbleText("Write", "src/very/long/module/path/gateway.ts");
    expect(action.startsWith("Write ")).toBe(true);
    expect(action.length).toBeLessThanOrEqual(BUBBLE_TEXT_MAX);
  });

  it("wraps lines cleanly and breaks oversized words", () => {
    expect(wrapLines("one two three four", 7, 3)).toEqual(["one two", "three", "four"]);
    const broken = wrapLines("supercalifragilistic", 8, 2);
    expect(broken).toHaveLength(2);
    expect(broken[1]?.endsWith("...")).toBe(true);
    expect(broken[1]?.length).toBeLessThanOrEqual(8);
  });

  it("maps every ActionVerb to its pixel icon", () => {
    const verbs: readonly ActionVerb[] = ["Read", "Write", "Edit", "Run", "Test", "Search", "Think", "Ask", "Plan"];
    expect(verbs.map(iconForVerb)).toEqual([
      "book",
      "keyboard",
      "pencil",
      "flask",
      "flask",
      "magnifier",
      "gear",
      "question",
      "gear",
    ]);
  });
});

describe("resolveBubbleLayout", () => {
  function makeBubble(id: string, anchorX: number, anchorY: number, priority: number): BubbleInput {
    const text = "Read state.sql";
    return {
      id,
      anchorX,
      anchorY,
      width: bubbleWidth(text, true),
      height: bubbleHeight(1),
      priority,
    };
  }

  it("separates 6 overlapping bubbles with zero overlaps inside stage bounds", () => {
    const inputs = Array.from({ length: BUBBLE_EXPANDED_LIMIT }, (_, i) =>
      makeBubble(`w-${String(i)}`, 240, 200, PRIORITY.working),
    );
    const layout = resolveBubbleLayout(inputs);
    expect(layout.unresolved).toBe(0);
    expect(layout.rects).toHaveLength(6);

    for (const rect of layout.rects) {
      expect(rect.collapsed).toBe(false);
      expect(rect.x).toBeGreaterThanOrEqual(STAGE_MARGIN);
      expect(rect.x + rect.w).toBeLessThanOrEqual(STAGE_WIDTH - STAGE_MARGIN);
      expect(rect.y).toBeGreaterThanOrEqual(STAGE_MARGIN);
      expect(rect.y + rect.h).toBeLessThanOrEqual(STAGE_HEIGHT - STAGE_MARGIN);
    }

    for (let i = 0; i < layout.rects.length; i += 1) {
      for (let j = i + 1; j < layout.rects.length; j += 1) {
        const a = layout.rects[i]!;
        const b = layout.rects[j]!;
        const ox = a.x < b.x + b.w && b.x < a.x + a.w;
        const oy = a.y < b.y + b.h && b.y < a.y + a.h;
        expect(ox && oy).toBe(false);
      }
    }
  });

  it("collapses lowest-priority bubbles past 6 into dots and keeps high-priority bubbles expanded", () => {
    const inputs: BubbleInput[] = [
      makeBubble("idle-1", 60, 120, PRIORITY.idle),
      makeBubble("idle-2", 120, 120, PRIORITY.idle),
      makeBubble("idle-3", 180, 120, PRIORITY.idle),
      makeBubble("work-1", 240, 120, PRIORITY.working),
      makeBubble("work-2", 300, 120, PRIORITY.working),
      makeBubble("work-3", 360, 120, PRIORITY.working),
      makeBubble("alert-1", 400, 120, PRIORITY.alert),
      makeBubble("selected-1", 430, 120, PRIORITY.selected),
      makeBubble("wait-1", 90, 210, PRIORITY.waiting),
    ];
    const layout = resolveBubbleLayout(inputs);
    const byId = new Map(layout.rects.map((rect) => [rect.id, rect]));

    expect(layout.unresolved).toBe(0);
    expect(layout.rects.filter((r) => !r.collapsed)).toHaveLength(6);
    expect(layout.rects.filter((r) => r.collapsed)).toHaveLength(3);
    expect(byId.get("selected-1")?.collapsed).toBe(false);
    expect(byId.get("alert-1")?.collapsed).toBe(false);
    expect(byId.get("wait-1")?.collapsed).toBe(false);
    expect(byId.get("idle-1")?.collapsed).toBe(true);
    expect(byId.get("idle-2")?.collapsed).toBe(true);
    expect(byId.get("idle-3")?.collapsed).toBe(true);
  });

  it("keeps the tail x inside a bubble narrower than 12 px", () => {
    const layout = resolveBubbleLayout([
      { id: "narrow", anchorX: 400, anchorY: 150, width: 8, height: 9, priority: PRIORITY.working },
    ]);
    const rect = layout.rects[0]!;
    expect(rect.tailX).toBeGreaterThanOrEqual(rect.x);
    expect(rect.tailX).toBeLessThanOrEqual(rect.x + rect.w);
  });

  it("moves an overlapping lower bubble down when the upper bubble is already at the top margin", () => {
    const layout = resolveBubbleLayout([
      { id: "top", anchorX: 240, anchorY: 14, width: 70, height: 9, priority: PRIORITY.selected },
      { id: "below", anchorX: 240, anchorY: 30, width: 70, height: 9, priority: PRIORITY.working },
    ]);
    expect(layout.unresolved).toBe(0);
    const top = layout.rects.find((r) => r.id === "top")!;
    const below = layout.rects.find((r) => r.id === "below")!;
    expect(top.y).toBeGreaterThanOrEqual(STAGE_MARGIN);
    expect(below.y).toBeGreaterThanOrEqual(top.y + top.h);
  });

  it("bubbleHeight grows by one line height per extra line", () => {
    expect(bubbleHeight(2) - bubbleHeight(1)).toBe(7);
    expect(bubbleHeight(0)).toBe(bubbleHeight(1));
  });
});
