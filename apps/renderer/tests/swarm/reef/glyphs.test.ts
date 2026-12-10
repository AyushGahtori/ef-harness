import { describe, expect, it } from "vitest";
import {
  GLYPH_BOARD,
  GLYPH_BUDGET,
  GLYPH_DEPENDENCY,
  GLYPH_ERROR,
  GLYPH_PROGRESS,
  GLYPH_QUESTION,
  fillerIntervalMs,
  glyphForAction,
  glyphForContextKind,
  pickFiller,
} from "../../../src/swarm/reef/director/glyphs.js";
import { createRng } from "../../../src/swarm/reef/director/random.js";

describe("glyphs: action, context, and filler mapping", () => {
  it("maps spec documents to { }, written code to <>, Read of code or plain files to #, and non-file actions to null", () => {
    expect(glyphForAction("Read", "docs/spec.md")).toEqual({ ch: "{ }", tone: "event" });
    expect(glyphForAction("Edit", "db/schema.sql")).toEqual({ ch: "{ }", tone: "event" });
    expect(glyphForAction("Write", "src/gateway.ts")).toEqual({ ch: "<>", tone: "event" });
    expect(glyphForAction("Edit", "src/app.tsx")).toEqual({ ch: "<>", tone: "event" });
    expect(glyphForAction("Read", "src/gateway.ts")).toEqual({ ch: "#", tone: "event" });
    expect(glyphForAction("Search", "src/gateway.ts")).toEqual({ ch: "#", tone: "event" });
    expect(glyphForAction("Read", "package.json")).toEqual({ ch: "#", tone: "event" });
    expect(glyphForAction("Write", "notes.txt")).toEqual({ ch: "#", tone: "event" });
    expect(glyphForAction("Read", "no-extension")).toBeNull();
    expect(glyphForAction("Run", "src/gateway.ts")).toBeNull();
    expect(glyphForAction("Test", "src/gateway.test.ts")).toBeNull();
    expect(glyphForAction("Think", "architecture")).toBeNull();
  });

  it("reads the extension from the basename and ignores a trailing :line suffix", () => {
    expect(glyphForAction("Write", "foo.ts:12")).toEqual({ ch: "<>", tone: "event" });
    expect(glyphForAction("Read", "dir.v2/README")).toBeNull();
    expect(glyphForAction("Read", "dir.v2\\README")).toBeNull();
    expect(glyphForAction("Read", ".gitignore")).toBeNull();
    expect(glyphForAction("Read", "trailing.")).toBeNull();
  });

  it("maps context kinds, fixed event glyphs, and seeded fillers deterministically", () => {
    expect(glyphForContextKind("spec")).toEqual({ ch: "{ }", tone: "event" });
    expect(glyphForContextKind("architecture")).toEqual({ ch: "{ }", tone: "event" });
    expect(glyphForContextKind("decision")).toEqual({ ch: "{ }", tone: "event" });
    expect(glyphForContextKind("code")).toEqual({ ch: "<>", tone: "event" });
    expect(glyphForContextKind("file")).toEqual({ ch: "#", tone: "event" });
    expect(glyphForContextKind("discovery")).toEqual({ ch: "#", tone: "event" });

    expect(GLYPH_BOARD.ch).toBe("@");
    expect(GLYPH_BUDGET.ch).toBe("$");
    expect(GLYPH_PROGRESS.ch).toBe("%");
    expect(GLYPH_DEPENDENCY.ch).toBe("&");
    expect(GLYPH_ERROR).toEqual({ ch: "!", tone: "alert" });
    expect(GLYPH_QUESTION.ch).toBe("?");

    expect(pickFiller(createRng(42))).toEqual(pickFiller(createRng(42)));
    expect(pickFiller(createRng(42)).tone).toBe("muted");
    expect(fillerIntervalMs(true)).toBe(1_000);
    expect(fillerIntervalMs(false)).toBe(2_000);
  });

  it("keeps a filler glyph inside the filler set even when the random source returns an edge value", () => {
    expect(["*", "+", "~", ":"]).toContain(pickFiller(() => 0).ch);
    expect(["*", "+", "~", ":"]).toContain(pickFiller(() => 0.999999).ch);
  });
});
