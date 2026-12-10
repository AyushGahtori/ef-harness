// covers: AREA-CONN — a volatile stable prompt part is logged and the turn still goes out, in every environment
import { afterEach, describe, expect, it } from "vitest";
import {
  layoutToTurn,
  setVolatileTextSink,
  type PromptLayout,
  type VolatileTextEvent,
} from "../../src/models/prompt-layout.js";
import { findVolatileText } from "../../src/models/prompt-serialize.js";

const base: PromptLayout = {
  role: "You are the feature planner.",
  stageGuide: "Return one JSON object.",
  snapshot: { revision: "r7", body: { b: 2, a: [1, 2] } },
  history: [{ role: "user", text: "first question" }],
  volatile: [{ role: "user", text: "plan feature F-Deck" }],
};

const originalEnv = process.env.NODE_ENV;
let events: VolatileTextEvent[] = [];

afterEach(() => {
  setVolatileTextSink(undefined);
  events = [];
  process.env.NODE_ENV = originalEnv;
});

function capture(): void {
  setVolatileTextSink((event) => events.push(event));
}

describe("a volatile stable part is logged, not fatal", () => {
  it("logs prompt.volatile_text with the part and a short excerpt, and still builds the turn", () => {
    capture();
    const turn = layoutToTurn({ ...base, role: "Planner. Started 2026-12-06T01:30:00Z" });
    expect(events).toEqual([
      { event: "prompt.volatile_text", part: "role", name: "ISO timestamp", excerpt: "2026-12-06T01:30:00Z" },
    ]);
    // The part is still sent: the cache misses for this prefix, and the call goes out.
    expect(turn.messages[0]?.text).toContain("Planner. Started 2026-12-06T01:30:00Z");
  });

  it("warns the same way in production as in development", () => {
    capture();
    process.env.NODE_ENV = "production";
    expect(() => layoutToTurn({ ...base, stageGuide: "retry 2" })).not.toThrow();
    expect(events.map((event) => [event.part, event.name])).toEqual([["stageGuide", "retry counter"]]);
  });

  it("names the snapshot part for a 13-digit epoch in a snapshot and never logs more than one event per part", () => {
    capture();
    layoutToTurn({ ...base, snapshot: { revision: "r9", body: { createdAt: 1796854030918, id: "arch-1796856068034-x" } } });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ part: "snapshot", name: "13-digit epoch number" });
    expect(events[0]!.excerpt.length).toBeLessThanOrEqual(40);
  });

  it("does not log anything for stable text", () => {
    capture();
    layoutToTurn(base);
    expect(events).toEqual([]);
  });

  it("reports the first match and a 40-character excerpt from it", () => {
    const text = `lead text ${"x".repeat(60)} 1796854030918 tail`;
    const hit = findVolatileText(text);
    expect(hit?.name).toBe("13-digit epoch number");
    expect(hit?.excerpt).toBe("1796854030918 tail");
    expect(findVolatileText("version 12345678901234 is a 14 digit id")).toBeNull();
  });
});
