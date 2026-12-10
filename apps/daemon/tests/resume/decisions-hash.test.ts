// covers: AREA-DB — the checkpoint hash follows settled decisions, not chat turns
import { describe, expect, it } from "vitest";
import { computeDecisionsHash } from "../../src/resume/checkpoint-store.js";

type Row = { id: string; text: string; fields: string };

function db(rows: Row[]) {
  return { writer: { all: () => rows } };
}

const settled = (id: string, text: string): Row => ({ id, text, fields: JSON.stringify({ status: "settled", basis: "explicit" }) });
const open = (id: string, text: string): Row => ({ id, text, fields: JSON.stringify({ status: "open", basis: "explicit" }) });

describe("the decisions hash", () => {
  it("does not change when a message that settles no decision arrives after a failure", () => {
    // "hello" is a chat turn; it leaves the settled decisions alone, so the hash (and completed planning) must stay.
    const before = computeDecisionsHash(db([settled("D-purpose", "riders book lessons")]));
    const after = computeDecisionsHash(db([settled("D-purpose", "riders book lessons"), open("D-open", "hello")]));
    expect(after).toBe(before);
  });

  it("changes when a settled decision's value changes", () => {
    const first = computeDecisionsHash(db([settled("D-purpose", "riders book lessons")]));
    const second = computeDecisionsHash(db([settled("D-purpose", "owners book stables")]));
    expect(second).not.toBe(first);
  });

  it("does not depend on the order the rows come back in", () => {
    const a = computeDecisionsHash(db([settled("D-a", "one"), settled("D-b", "two")]));
    const b = computeDecisionsHash(db([settled("D-b", "two"), settled("D-a", "one")]));
    expect(b).toBe(a);
  });
});
