// covers: AREA-CONN — prompt layout orders the stable parts first
import { describe, expect, it } from "vitest";
import {
  EF_GLOBAL_PREAMBLE,
  layerHashes,
  layoutFromLegacy,
  layoutToTurn,
  prefixHash,
  type PromptLayout,
} from "../../src/models/prompt-layout.js";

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

describe("prompt layout tiers", () => {
  it("puts the EF preamble first, the snapshot second, then the role message, history and the volatile part", () => {
    const turn = layoutToTurn(base);
    expect(turn.systemPrompt).toBe(EF_GLOBAL_PREAMBLE);
    expect(turn.zone2).toBe('<project_snapshot revision="r7">\n{"a":[1,2],"b":2}\n</project_snapshot>');
    expect(turn.messages.map((m) => m.text)).toEqual([
      "<role_and_stage_instructions>\nYou are the feature planner.\n\nReturn one JSON object.\n</role_and_stage_instructions>",
      "first question",
      "first answer",
      "plan feature F-Deck",
    ]);
  });

  it("keeps everything before the volatile part byte-identical when only the volatile part differs", () => {
    const a = layoutToTurn(base);
    const b = layoutToTurn({ ...base, volatile: [{ role: "user", text: "plan feature F-Matches" }] });
    expect(a.systemPrompt).toBe(b.systemPrompt);
    expect(a.zone2).toBe(b.zone2);
    expect(a.messages.slice(0, -1)).toEqual(b.messages.slice(0, -1));
    expect(a.messages.at(-1)).not.toEqual(b.messages.at(-1));
    expect(prefixHash(base)).toBe(prefixHash({ ...base, volatile: [] }));
  });

  it("shares the global and project tiers between two roles of one project", () => {
    const planner = layoutToTurn(base);
    const critic = layoutToTurn({ ...base, role: "You are the critic.", stageGuide: "Return a verdict.", history: [] });
    // Same system blocks, so a provider cache matches them for both roles; only the role message differs.
    expect(critic.systemPrompt).toBe(planner.systemPrompt);
    expect(critic.zone2).toBe(planner.zone2);
    expect(critic.messages[0]).not.toEqual(planner.messages[0]);
    const a = layerHashes(base);
    const b = layerHashes({ ...base, role: "You are the critic.", history: [] });
    expect(b.t0Hash).toBe(a.t0Hash);
    expect(b.t1Hash).toBe(a.t1Hash);
    expect(b.t2Hash).not.toBe(a.t2Hash);
  });

  it("shares the global tier between two projects", () => {
    const other = layerHashes({ ...base, snapshot: { revision: "p2", body: { other: true } } });
    const mine = layerHashes(base);
    expect(other.t0Hash).toBe(mine.t0Hash);
    expect(other.t1Hash).not.toBe(mine.t1Hash);
  });

  it("serializes the snapshot identically whatever the key insertion order", () => {
    const flipped: PromptLayout = { ...base, snapshot: { revision: "r7", body: { a: [1, 2], b: 2 } } };
    expect(layoutToTurn(flipped).zone2).toEqual(layoutToTurn(base).zone2);
    expect(prefixHash(flipped)).toBe(prefixHash(base));
  });

  it("changes the prefix hash when the history, snapshot or role changes", () => {
    const hash = prefixHash(base);
    expect(prefixHash({ ...base, history: [...base.history, { role: "user", text: "more" }] })).not.toBe(hash);
    expect(prefixHash({ ...base, snapshot: { revision: "r8", body: base.snapshot!.body } })).not.toBe(hash);
    expect(prefixHash({ ...base, role: "Another role." })).not.toBe(hash);
  });

  it("places each snapshot delta before the history message it preceded and the rest after the history", () => {
    const turn = layoutToTurn({
      ...base,
      deltas: [
        { revision: "r8", text: "<snapshot_delta r8>", atHistoryIndex: 1 },
        { revision: "r9", text: "<snapshot_delta r9>" },
      ],
    });
    expect(turn.messages.slice(1).map((m) => m.text)).toEqual([
      "first question",
      "<snapshot_delta r8>",
      "first answer",
      "<snapshot_delta r9>",
      "plan feature F-Deck",
    ]);
    // A delta appended later leaves every byte before it unchanged.
    const earlier = layoutToTurn({ ...base, deltas: [{ revision: "r8", text: "<snapshot_delta r8>", atHistoryIndex: 1 }] });
    const later = layoutToTurn({
      ...base,
      deltas: [
        { revision: "r8", text: "<snapshot_delta r8>", atHistoryIndex: 1 },
        { revision: "r9", text: "<snapshot_delta r9>" },
      ],
    });
    expect(later.messages.slice(0, 4)).toEqual(earlier.messages.slice(0, 4));
  });

  it("throws only in strict mode when a stable part contains a timestamp, and never when the check is off", () => {
    expect(() => layoutToTurn({ ...base, role: "Planner. Started 2026-12-06T01:30:00Z" }, { strict: true })).toThrow(/Volatile text/);
    expect(() => layoutToTurn({ ...base, stageGuide: "retry 2" }, { strict: true })).toThrow(/Volatile text/);
    expect(() =>
      layoutToTurn({ ...base, snapshot: { revision: "r1", body: { at: "2026-12-06T01:30:00Z" } } }, { strict: true }),
    ).toThrow(/Volatile text/);
    expect(() => layoutToTurn({ ...base, role: "Started 2026-12-06T01:30:00Z" }, { check: false })).not.toThrow();
  });

  it("works without a snapshot", () => {
    const turn = layoutToTurn({ ...base, snapshot: undefined });
    expect(turn.zone2).toBe("");
    expect(turn.messages).toHaveLength(4);
  });

  it("rebuilds a layout from loose parts: the last message is the volatile one", () => {
    const layout = layoutFromLegacy({
      role: "R",
      stageGuide: "G",
      messages: [
        { role: "user", text: "u1" },
        { role: "assistant", text: "a1" },
        { role: "user", text: "u2" },
      ],
    });
    expect(layout.history.map((m) => m.text)).toEqual(["u1", "a1"]);
    expect(layout.volatile.map((m) => m.text)).toEqual(["u2"]);
    expect(layoutFromLegacy({ role: "R", stageGuide: "G", messages: [] })).toMatchObject({ history: [], volatile: [] });
  });
});
