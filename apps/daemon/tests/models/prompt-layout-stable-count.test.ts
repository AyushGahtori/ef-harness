// covers: AREA-CONN — stableMessageCount counts the role, the wave pack and the history, never the volatile tail
import { describe, expect, it } from "vitest";
import { layoutToTurn, stableMessageCount, type PromptLayout } from "../../src/models/prompt-layout.js";

const base: PromptLayout = {
  role: "role text",
  stageGuide: "guide",
  history: [
    { role: "user", text: "first" },
    { role: "assistant", text: "reply" },
  ],
  volatile: [{ role: "user", text: "now" }],
};

describe("stableMessageCount", () => {
  it("counts the role and history, and not the volatile message", () => {
    expect(stableMessageCount(base)).toBe(3);
    const turn = layoutToTurn(base, { check: false });
    expect(turn.messages).toHaveLength(4);
    expect(turn.messages.slice(stableMessageCount(base)).map((m) => m.text)).toEqual(["now"]);
  });

  it("counts the wave pack after the role", () => {
    const layout = { ...base, wavePack: "wave brief" };
    expect(stableMessageCount(layout)).toBe(4);
    expect(layoutToTurn(layout, { check: false }).messages[1]!.text).toContain("wave brief");
  });

  it("counts the deltas that sit in the history, and those after it", () => {
    const layout = {
      ...base,
      deltas: [
        { revision: "r2", text: "changed early", atHistoryIndex: 0 },
        { revision: "r3", text: "changed late" },
      ],
    };
    expect(stableMessageCount(layout)).toBe(5);
    const turn = layoutToTurn(layout, { check: false });
    expect(turn.messages[0]!.text).toContain("role text");
    expect(turn.messages.slice(1, 5).map((m) => m.text)).toEqual(["changed early", "first", "reply", "changed late"]);
    expect(turn.messages[5]!.text).toBe("now");
  });

  it("equals every message when the layout has no volatile part", () => {
    const layout = { ...base, volatile: [] };
    expect(stableMessageCount(layout)).toBe(layoutToTurn(layout, { check: false }).messages.length);
  });
});
