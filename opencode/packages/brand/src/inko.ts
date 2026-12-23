// Inko, EF Harness's logo, as pixel art. Three drawings, each made for its own sizes, because a large picture made
// small becomes a blur:
//   face    the Reef's Head Octopus with the gold hat (46 x 61), for 64 px and larger, scaled by whole numbers
//   small   the same character drawn natively on an n x n grid, for 32 to 48 px
//   tiny    head and eyes only, no hat, for 16 to 24 px
import { REEF_FACES } from "./faces"

export type Face = keyof typeof REEF_FACES

/** A pixel drawing: `colors[y * width + x]` is a `#rrggbb` colour, or undefined for a transparent pixel. */
export type Art = { width: number; height: number; colors: (string | undefined)[] }

const INK = "#05080f"
const TEXT_INK = "#1b1b22"
const KELP = "#2e7d6b"
const WATER = "#3f7a9c"
const FOAM = "#e8f1f5"
const GOLD = "#ffd23f"

/** The Reef palette indices that the stored faces use, keyed by their base-36 digit. */
const FACE_KEY: Record<string, string> = {
  "4": "#ff6f61",
  k: INK,
  l: TEXT_INK,
  m: "#f4f1ea",
  n: FOAM,
  q: KELP,
  r: WATER,
  s: GOLD,
  t: "#ff4d4d",
}

export function faceArt(face: Face = "happy"): Art {
  const rows = REEF_FACES[face]
  return {
    width: rows[0].length,
    height: rows.length,
    colors: rows.flatMap((row) => [...row].map((key) => (key === "." ? undefined : (FACE_KEY[key] ?? INK)))),
  }
}

function canvas(n: number) {
  const art: Art = { width: n, height: n, colors: new Array<string | undefined>(n * n) }
  const set = (x: number, y: number, color: string) => {
    if (x >= 0 && y >= 0 && x < n && y < n) art.colors[y * n + x] = color
  }
  const rect = (x: number, y: number, w: number, h: number, color: string) => {
    for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) set(xx, yy, color)
  }
  const ellipse = (cx: number, cy: number, rx: number, ry: number, color: string) => {
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++)
        if (((x + 0.5 - cx) / rx) ** 2 + ((y + 0.5 - cy) / ry) ** 2 <= 1) set(x, y, color)
  }
  /** A one pixel dark edge, so the head is visible on a light and on a dark taskbar. */
  const outline = () => {
    const before = art.colors.slice()
    const at = (x: number, y: number) => x >= 0 && y >= 0 && x < n && y < n && before[y * n + x] !== undefined
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++)
        if (!at(x, y) && (at(x - 1, y) || at(x + 1, y) || at(x, y - 1) || at(x, y + 1))) set(x, y, INK)
  }
  return { art, set, rect, ellipse, outline }
}

/** Head and eyes on an n x n grid, n from 16 to 24. */
export function tinyArt(n: number): Art {
  const draw = canvas(n)
  const middle = n / 2
  const headHeight = Math.round(n * 0.72)
  draw.ellipse(middle, 1 + headHeight / 2, middle - 1, headHeight / 2, WATER)
  // Three short arms under the head, so it still reads as an octopus.
  const armTop = headHeight - 1
  const armWidth = Math.max(2, Math.floor(n / 8))
  for (const at of [0.17, 0.5, 0.83]) {
    draw.rect(Math.round(n * at - armWidth / 2), armTop, armWidth, n - 1 - armTop, KELP)
  }
  draw.outline()
  const eye = Math.max(2, Math.floor(n / 8))
  const eyeTop = Math.round(headHeight * 0.45)
  draw.rect(Math.round(n * 0.33 - eye / 2), eyeTop, eye, eye + 1, TEXT_INK)
  draw.rect(Math.round(n * 0.67 - eye / 2), eyeTop, eye, eye + 1, TEXT_INK)
  draw.set(Math.round(n * 0.3), Math.round(n * 0.2), FOAM)
  draw.set(Math.round(n * 0.3) + 1, Math.round(n * 0.2), FOAM)
  return draw.art
}

/** The whole character with its hat on an n x n grid, n from 32 to 48. */
export function smallArt(n: number): Art {
  const draw = canvas(n)
  const unit = n / 32
  const at = (value: number) => Math.round(value * unit)
  const middle = n / 2
  for (const [x, sway] of [
    [6, -1],
    [11, 1],
    [19, -1],
    [24, 1],
  ] as const) {
    for (let y = at(21); y < at(30); y++) {
      const shift = y > at(25) ? sway : 0
      draw.rect(at(x) + shift, y, Math.max(2, at(2)), 1, KELP)
    }
  }
  draw.ellipse(middle, at(15.5), at(12), at(10.5), KELP)
  draw.ellipse(middle, at(15), at(11), at(9.5), WATER)
  draw.ellipse(at(11), at(11), at(3), at(2), FOAM)
  // Captain hat: gold crown, ink brim.
  draw.rect(at(12), at(2), n - 2 * at(12), at(4), GOLD)
  draw.rect(at(10), at(6), n - 2 * at(10), Math.max(1, at(1)), TEXT_INK)
  draw.rect(at(15), at(3), Math.max(1, at(2)), at(2), TEXT_INK)
  draw.outline()
  // Happy eyes, two small chevrons, and an open mouth.
  for (const x of [at(11), n - at(11) - 3]) {
    draw.set(x, at(16), TEXT_INK)
    draw.set(x + 1, at(16) - 1, TEXT_INK)
    draw.set(x + 2, at(16), TEXT_INK)
  }
  draw.rect(middle - at(2), at(19), at(2) * 2, Math.max(2, at(2)), TEXT_INK)
  return draw.art
}

/** One horizontal run of same coloured pixels per `<rect>`. */
export function artRects(art: Art, offsetX = 0, offsetY = 0) {
  const rects: { x: number; y: number; width: number; color: string }[] = []
  for (let y = 0; y < art.height; y++) {
    for (let x = 0; x < art.width; ) {
      const color = art.colors[y * art.width + x]
      let end = x + 1
      while (end < art.width && art.colors[y * art.width + end] === color) end++
      if (color) rects.push({ x: x + offsetX, y: y + offsetY, width: end - x, color })
      x = end
    }
  }
  return rects
}

export function artSvg(art: Art) {
  const body = artRects(art)
    .map((r) => `<rect x="${r.x}" y="${r.y}" width="${r.width}" height="1" fill="${r.color}"/>`)
    .join("")
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${art.width} ${art.height}" shape-rendering="crispEdges">${body}</svg>\n`
}

/** The one colour mark: Inko's outline filled, with the eyes and mouth cut out. */
export function markPath() {
  const art = smallArt(32)
  const solid = { ...art, colors: art.colors.map((color) => (color && color !== TEXT_INK ? "x" : undefined)) }
  return artRects(solid)
    .map((r) => `M${r.x} ${r.y}h${r.width}v1h-${r.width}z`)
    .join("")
}

// A 3 x 5 pixel alphabet, the Reef's, for the letters of the wordmark only.
const GLYPHS: Record<string, string> = {
  A: ".#.#.#####.##.#",
  E: "####..##.#..###",
  F: "####..##.#..#..",
  H: "#.##.#####.##.#",
  N: "##.#.##.##.##.#",
  R: "##.#.###.#.##.#",
  S: ".###...#...###.",
}

/** The path and width of `text` in pixel letters, 5 units high. Only the letters of the product name exist. */
export function lettersPath(text: string) {
  let d = ""
  let x = 0
  for (const letter of text.toUpperCase()) {
    if (letter === " ") {
      x += 3
      continue
    }
    const glyph = GLYPHS[letter]
    if (!glyph) throw new Error(`no pixel letter for ${letter}`)
    for (let i = 0; i < glyph.length; i++)
      if (glyph[i] === "#") d += `M${x + (i % 3)} ${Math.floor(i / 3)}h1v1h-1z`
    x += 4
  }
  return { d, width: x - 1 }
}
