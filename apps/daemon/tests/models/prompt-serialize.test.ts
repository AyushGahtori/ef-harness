// covers: AREA-CONN — prompt serialization is deterministic
import { describe, expect, it } from "vitest";
import { assertNoVolatileText, serializeForPrompt, serializeSharedFirst, sortById } from "../../src/models/prompt-serialize.js";

describe("prompt-serialize", () => {
  it("serializes the same object to identical bytes regardless of key order", () => {
    const a = { b: 1, a: { y: [1, 2], x: "é" }, c: null };
    const b = { c: null, a: { x: "é", y: [1, 2] }, b: 1 };
    expect(serializeForPrompt(a)).toBe(serializeForPrompt(b));
    expect(serializeForPrompt(a)).toBe('{"a":{"x":"é","y":[1,2]},"b":1,"c":null}');
  });

  it("sorts by id with a stable order for equal ids and does not mutate the input", () => {
    const input = [
      { id: "b", n: 1 },
      { id: "a", n: 2 },
      { id: "b", n: 3 },
      { id: "a", n: 4 },
    ];
    const sorted = sortById(input);
    expect(sorted.map((x) => x.n)).toEqual([2, 4, 1, 3]);
    expect(input.map((x) => x.n)).toEqual([1, 2, 3, 4]);
  });

  it("puts what calls share in front, and stays the same JSON", () => {
    const value = { b: 1, shared: { z: 1, a: 2 }, a: undefined, c: 3 };
    expect(serializeSharedFirst(value, ["shared", "missing", "c"])).toBe('{"shared":{"a":2,"z":1},"c":3,"b":1}');
  });

  it.each([
    ["an ISO timestamp", "built at 2026-12-06T01:30:00Z"],
    ["a 13-digit epoch", "ts 1796520600000"],
    ["attempt N", "this is attempt 2"],
    ["retry N", "retry 3 of 3"],
    ["reminder N", "reminder 4"],
    ["running for N minutes", "Planning has been running for 9 minutes"],
  ])("throws on %s", (_name, text) => {
    expect(() => assertNoVolatileText(text, "unit")).toThrow(/Volatile text/);
  });

  it("passes ordinary prompt text", () => {
    expect(() => assertNoVolatileText("You are the architect. Return one JSON object.", "unit")).not.toThrow();
    expect(() => assertNoVolatileText("version 12345678901234 is a 14 digit id", "unit")).not.toThrow();
  });
});
