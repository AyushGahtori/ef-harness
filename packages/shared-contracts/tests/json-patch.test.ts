// covers: AREA-CONTRACTS — applyjsonpatch
import { describe, expect, it } from "vitest";
import { JsonPatchError, applyJsonPatch, parsePatchResponse } from "../src/json-patch/index.js";

describe("applyJsonPatch", () => {
  it("add: object member, array index, '-' append, and root", () => {
    expect(applyJsonPatch({ a: 1 }, [{ op: "add", path: "/b", value: 2 }])).toEqual({ a: 1, b: 2 });
    expect(applyJsonPatch({ l: [1, 3] }, [{ op: "add", path: "/l/1", value: 2 }])).toEqual({ l: [1, 2, 3] });
    expect(applyJsonPatch({ l: [1] }, [{ op: "add", path: "/l/-", value: 2 }])).toEqual({ l: [1, 2] });
    expect(applyJsonPatch({ a: 1 }, [{ op: "add", path: "", value: [9] }])).toEqual([9]);
  });

  it("remove and replace", () => {
    expect(applyJsonPatch({ a: 1, b: 2 }, [{ op: "remove", path: "/a" }])).toEqual({ b: 2 });
    expect(applyJsonPatch({ l: [1, 2, 3] }, [{ op: "remove", path: "/l/1" }])).toEqual({ l: [1, 3] });
    expect(applyJsonPatch({ a: { b: 1 } }, [{ op: "replace", path: "/a/b", value: 5 }])).toEqual({ a: { b: 5 } });
    expect(() => applyJsonPatch({ a: 1 }, [{ op: "replace", path: "/missing", value: 1 }])).toThrow(JsonPatchError);
  });

  it("move and copy", () => {
    expect(applyJsonPatch({ a: { x: 1 }, b: {} }, [{ op: "move", from: "/a/x", path: "/b/y" }])).toEqual({
      a: {},
      b: { y: 1 },
    });
    expect(applyJsonPatch({ a: [1, 2] }, [{ op: "copy", from: "/a/0", path: "/a/-" }])).toEqual({ a: [1, 2, 1] });
    expect(() => applyJsonPatch({ a: {} }, [{ op: "move", from: "/a", path: "/a/b" }])).toThrow(JsonPatchError);
  });

  it("test passes on deep equality and fails with the op index and path", () => {
    expect(applyJsonPatch({ a: { b: [1, { c: 2 }] } }, [{ op: "test", path: "/a", value: { b: [1, { c: 2 }] } }])).toEqual({
      a: { b: [1, { c: 2 }] },
    });
    try {
      applyJsonPatch({ a: 1 }, [
        { op: "add", path: "/b", value: 1 },
        { op: "test", path: "/a", value: 2 },
      ]);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(JsonPatchError);
      expect((error as JsonPatchError).opIndex).toBe(1);
      expect((error as JsonPatchError).path).toBe("/a");
    }
  });

  it("escapes ~0 and ~1 in pointers", () => {
    expect(applyJsonPatch({ "a/b": { "c~d": 1 } }, [{ op: "replace", path: "/a~1b/c~0d", value: 2 }])).toEqual({
      "a/b": { "c~d": 2 },
    });
  });

  it("never mutates the input, even when a later op fails", () => {
    const input = { a: [1, 2], b: { c: 1 } };
    const snapshot = structuredClone(input);
    applyJsonPatch(input, [{ op: "add", path: "/a/-", value: 3 }]);
    expect(input).toEqual(snapshot);
    expect(() =>
      applyJsonPatch(input, [
        { op: "remove", path: "/b/c" },
        { op: "remove", path: "/nope" },
      ]),
    ).toThrow(JsonPatchError);
    expect(input).toEqual(snapshot);
  });

  it("rejects bad indexes", () => {
    expect(() => applyJsonPatch({ l: [1] }, [{ op: "add", path: "/l/5", value: 1 }])).toThrow(JsonPatchError);
    expect(() => applyJsonPatch({ l: [1] }, [{ op: "remove", path: "/l/-" }])).toThrow(JsonPatchError);
    expect(() => applyJsonPatch({ l: [1] }, [{ op: "remove", path: "/l/01" }])).toThrow(JsonPatchError);
  });
});

describe("parsePatchResponse", () => {
  it("accepts { patch } or a bare array and rejects the rest", () => {
    const ops = [{ op: "remove", path: "/a" }];
    expect(parsePatchResponse({ patch: ops })).toEqual(ops);
    expect(parsePatchResponse(ops)).toEqual(ops);
    expect(() => parsePatchResponse({ ops })).toThrow();
    expect(() => parsePatchResponse("x")).toThrow();
    expect(() => parsePatchResponse([{ op: "explode", path: "/a" }])).toThrow();
    expect(() => parsePatchResponse([{ op: "add", path: "/a" }])).toThrow();
    expect(() => parsePatchResponse([{ op: "move", path: "/a" }])).toThrow();
  });
});
