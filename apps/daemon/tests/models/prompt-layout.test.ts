import { describe, expect, it } from "vitest";
import { layoutToTurn, prefixHash, type PromptLayout } from "../../src/models/prompt-layout.js";

const base: PromptLayout = {
  role: "You are the feature planner.",
  stageGuide: "Return one JSON object.",
  snapshot: { revision: "r7", body: { b: 2, a: [1, 2] } },
  history: [
    { role: "user", text: "first question" },
    { role: "assistant", text: "first answer" },
  ],
  volatile: [{ role: "user", text: "plan feature F-Deck" }],
};

describe("prompt layout", () => {
  it("keeps the leading messages byte-identical when only the volatile part differs", () => {
    const a = layoutToTurn(base);
    const b = layoutToTurn({ ...base, volatile: [{ role: "user", text: "plan feature F-Matches" }] });
    expect(a.systemPrompt).toBe(b.systemPrompt);
    expect(a.zone2).toBe(b.zone2);
    expect(a.messages.slice(0, -1)).toEqual(b.messages.slice(0, -1));
    expect(a.messages.at(-1)).not.toEqual(b.messages.at(-1));
    expect(a.messages[0]?.text).toBe('<project_snapshot revision="r7">\n{"a":[1,2],"b":2}\n</project_snapshot>');
    expect(prefixHash(base)).toBe(prefixHash({ ...base, volatile: [] }));
  });

  it("serializes the snapshot identically whatever the key insertion order", () => {
    const flipped: PromptLayout = { ...base, snapshot: { revision: "r7", body: { a: [1, 2], b: 2 } } };
    expect(layoutToTurn(flipped).messages[0]).toEqual(layoutToTurn(base).messages[0]);
    expect(prefixHash(flipped)).toBe(prefixHash(base));
  });

  it("changes the prefix hash when the history, snapshot or role changes", () => {
    const hash = prefixHash(base);
    expect(prefixHash({ ...base, history: [...base.history, { role: "user", text: "more" }] })).not.toBe(hash);
    expect(prefixHash({ ...base, snapshot: { revision: "r8", body: base.snapshot!.body } })).not.toBe(hash);
    expect(prefixHash({ ...base, role: "Another role." })).not.toBe(hash);
  });

  it("throws in test mode when a stable part contains a timestamp", () => {
    expect(() => layoutToTurn({ ...base, role: "Planner. Started 2026-12-06T01:30:00Z" })).toThrow(/Volatile text/);
    expect(() => layoutToTurn({ ...base, stageGuide: "retry 2" })).toThrow(/Volatile text/);
    expect(() =>
      layoutToTurn({ ...base, snapshot: { revision: "r1", body: { at: "2026-12-06T01:30:00Z" } } }),
    ).toThrow(/Volatile text/);
  });

  it("works without a snapshot", () => {
    const turn = layoutToTurn({ ...base, snapshot: undefined });
    expect(turn.messages).toHaveLength(3);
  });
});
