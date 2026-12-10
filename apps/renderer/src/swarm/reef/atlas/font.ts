/**
 * Procedural 3 x 5 pixel font for the Reef's speech bubbles and glyphs (spec §3.8, "procedurally generated font OK").
 * Lowercase letters use the uppercase shapes (small caps), so file names stay legible at 8 px logical. Emoji cannot
 * render here, so bubbles use the pixel icons in `props.ts` instead.
 */
import { Raster } from "./raster.js";

export const GLYPH_WIDTH = 3;
export const GLYPH_HEIGHT = 5;
/** One column of spacing between glyphs. Advance = GLYPH_WIDTH + 1. */
export const GLYPH_ADVANCE = GLYPH_WIDTH + 1;
export const LINE_HEIGHT = GLYPH_HEIGHT + 2;

const UNKNOWN: readonly string[] = ["###", "#.#", "#.#", "#.#", "###"];

const GLYPHS: Readonly<Record<string, readonly string[]>> = {
  " ": ["...", "...", "...", "...", "..."],
  "!": [".#.", ".#.", ".#.", "...", ".#."],
  '"': ["#.#", "#.#", "...", "...", "..."],
  "#": ["#.#", "###", "#.#", "###", "#.#"],
  $: [".##", "##.", ".#.", ".##", "##."],
  "%": ["#.#", "..#", ".#.", "#..", "#.#"],
  "&": [".#.", "#.#", ".#.", "#.#", ".##"],
  "'": [".#.", ".#.", "...", "...", "..."],
  "(": ["..#", ".#.", ".#.", ".#.", "..#"],
  ")": ["#..", ".#.", ".#.", ".#.", "#.."],
  "*": ["...", "#.#", ".#.", "#.#", "..."],
  "+": ["...", ".#.", "###", ".#.", "..."],
  ",": ["...", "...", "...", ".#.", "#.."],
  "-": ["...", "...", "###", "...", "..."],
  ".": ["...", "...", "...", "...", ".#."],
  "/": ["..#", "..#", ".#.", "#..", "#.."],
  "0": ["###", "#.#", "#.#", "#.#", "###"],
  "1": [".#.", "##.", ".#.", ".#.", "###"],
  "2": ["##.", "..#", ".#.", "#..", "###"],
  "3": ["##.", "..#", ".#.", "..#", "##."],
  "4": ["#.#", "#.#", "###", "..#", "..#"],
  "5": ["###", "#..", "##.", "..#", "##."],
  "6": [".##", "#..", "##.", "#.#", ".#."],
  "7": ["###", "..#", ".#.", ".#.", ".#."],
  "8": [".#.", "#.#", ".#.", "#.#", ".#."],
  "9": [".##", "#.#", ".##", "..#", "##."],
  ":": ["...", ".#.", "...", ".#.", "..."],
  "<": ["..#", ".#.", "#..", ".#.", "..#"],
  "=": ["...", "###", "...", "###", "..."],
  ">": ["#..", ".#.", "..#", ".#.", "#.."],
  "?": ["##.", "..#", ".#.", "...", ".#."],
  "@": [".##", "#.#", "##.", "#..", ".##"],
  "A": [".#.", "#.#", "###", "#.#", "#.#"],
  B: ["##.", "#.#", "##.", "#.#", "##."],
  C: [".##", "#..", "#..", "#..", ".##"],
  D: ["##.", "#.#", "#.#", "#.#", "##."],
  E: ["###", "#..", "##.", "#..", "###"],
  F: ["###", "#..", "##.", "#..", "#.."],
  G: [".##", "#..", "#.#", "#.#", ".##"],
  H: ["#.#", "#.#", "###", "#.#", "#.#"],
  I: ["###", ".#.", ".#.", ".#.", "###"],
  J: ["..#", "..#", "..#", "#.#", ".#."],
  K: ["#.#", "#.#", "##.", "#.#", "#.#"],
  L: ["#..", "#..", "#..", "#..", "###"],
  M: ["#.#", "###", "###", "#.#", "#.#"],
  N: ["##.", "#.#", "#.#", "#.#", "#.#"],
  O: [".#.", "#.#", "#.#", "#.#", ".#."],
  P: ["##.", "#.#", "##.", "#..", "#.."],
  Q: ["###", "#.#", "#.#", "###", "..#"],
  R: ["##.", "#.#", "##.", "#.#", "#.#"],
  S: [".##", "#..", ".#.", "..#", "##."],
  T: ["###", ".#.", ".#.", ".#.", ".#."],
  U: ["#.#", "#.#", "#.#", "#.#", "###"],
  V: ["#.#", "#.#", "#.#", "#.#", ".#."],
  W: ["#.#", "#.#", "###", "###", "#.#"],
  X: ["#.#", "#.#", ".#.", "#.#", "#.#"],
  Y: ["#.#", "#.#", ".#.", ".#.", ".#."],
  Z: ["###", "..#", ".#.", "#..", "###"],
  "[": ["##.", "#..", "#..", "#..", "##."],
  "\\": ["#..", "#..", ".#.", "..#", "..#"],
  "]": [".##", "..#", "..#", "..#", ".##"],
  "^": [".#.", "#.#", "...", "...", "..."],
  _: ["...", "...", "...", "...", "###"],
  "`": ["#..", ".#.", "...", "...", "..."],
  "{": [".##", ".#.", "##.", ".#.", ".##"],
  "|": [".#.", ".#.", ".#.", ".#.", ".#."],
  "}": ["##.", ".#.", ".##", ".#.", "##."],
  "~": ["...", ".##", "##.", "...", "..."],
};

/** The glyph rows for one character. Lowercase maps to small caps; anything unknown draws a box. */
export function glyphRows(ch: string): readonly string[] {
  const key = ch.length === 1 && ch >= "a" && ch <= "z" ? ch.toUpperCase() : ch;
  return GLYPHS[key] ?? UNKNOWN;
}

/** Every character the font can draw, for building the bitmap-font table. Includes the unknown-box fallback. */
export function supportedCharacters(): readonly string[] {
  return Object.keys(GLYPHS);
}

/** Pixel width of a string at the fixed advance. The last glyph has no trailing gap. */
export function measureText(text: string): number {
  // Count code points, not UTF-16 units, so astral characters measure the same as rasterizeText draws them.
  // A code point is one unit, or a high surrogate plus its low surrogate: count the units that do not start a pair.
  let len = 0;
  for (let i = 0; i < text.length; i += 1) {
    const unit = text.charCodeAt(i);
    if (unit < 0xdc00 || unit > 0xdfff) len += 1;
  }
  if (len === 0) return 0;
  return len * GLYPH_ADVANCE - 1;
}

/** Rasterises a single line of text in one palette colour. Used for glyph particles and bubble text. */
export function rasterizeText(text: string, color: number): Raster {
  const width = Math.max(1, measureText(text));
  const raster = new Raster(width, GLYPH_HEIGHT);
  [...text].forEach((ch, index) => {
    const rows = glyphRows(ch);
    const originX = index * GLYPH_ADVANCE;
    rows.forEach((row, y) => {
      for (let x = 0; x < GLYPH_WIDTH; x += 1) {
        if (row.charAt(x) === "#") raster.set(originX + x, y, color);
      }
    });
  });
  return raster;
}
