import { describe, expect, it } from "vitest";
import { C } from "../../../src/swarm/reef/palette.js";
import {
  GLYPH_ADVANCE,
  GLYPH_HEIGHT,
  GLYPH_WIDTH,
  glyphRows,
  measureText,
  rasterizeText,
  supportedCharacters,
} from "../../../src/swarm/reef/atlas/font.js";

describe("pixel font", () => {
  it("measures text width with single-column spacing and no trailing gap", () => {
    expect(GLYPH_ADVANCE).toBe(GLYPH_WIDTH + 1);
    expect(measureText("")).toBe(0);
    expect(measureText("A")).toBe(GLYPH_WIDTH);
    expect(measureText("AB")).toBe(2 * GLYPH_ADVANCE - 1);
    expect(supportedCharacters().length).toBeGreaterThan(50);
  });

  it("counts astral characters once in both measurement and rasterisation", () => {
    const text = "a\u{1F419}b";
    expect(measureText(text)).toBe(3 * GLYPH_ADVANCE - 1);
    expect(rasterizeText(text, C.ink).width).toBe(measureText(text));
  });

  it("rasterizes text to the expected width with opaque pixels and maps lowercase to uppercase", () => {
    const upper = rasterizeText("READ STATE.SQL", C.ink);
    const lower = rasterizeText("read state.sql", C.ink);
    expect(upper.width).toBe(measureText("READ STATE.SQL"));
    expect(upper.height).toBe(GLYPH_HEIGHT);
    expect(upper.opaqueCount()).toBeGreaterThan(0);
    expect(lower.pixels).toEqual(upper.pixels);

    for (let code = 97; code <= 122; code += 1) {
      const ch = String.fromCharCode(code);
      expect(glyphRows(ch)).toEqual(glyphRows(ch.toUpperCase()));
    }

    expect(rasterizeText("", C.ink).opaqueCount()).toBe(0);
    expect(rasterizeText("   ", C.ink).opaqueCount()).toBe(0);
    expect(rasterizeText("§", C.ink).opaqueCount()).toBeGreaterThan(0);
  });
});
