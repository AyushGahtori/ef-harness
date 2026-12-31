/**
 * Inko the Head Octopus: the body (64 x 64, never moves) and one face layer per mood (spec §3.3, §10). The body and
 * the face are separate rasters so a mood change cross-fades only the face layer.
 */
import type { Mood } from "../../mood/moodEngine.js";
import { C, hueRamp } from "../palette.js";
import { rasterizeText } from "./font.js";
import { Raster } from "./raster.js";

export const HEAD_PX = 36;
/** Coral is hue slot 2 (see HUE_NAMES in palette.ts). Blush uses its base colour. */
const CORAL = hueRamp(2).base;

/** Eye top-left corners and the mouth centre. Shared by every face so layers line up exactly. */
const LEFT_EYE = { x: 12, y: 17 } as const;
const RIGHT_EYE = { x: 22, y: 17 } as const;
const MOUTH = { x: 18, y: 23 } as const;

/**
 * The Head body: a round dome with a captain's hat and short curled tentacles, lit from the top left. `breath` 1 lifts
 * the dome and the hat by one pixel (spec §3.3). The sprite itself never moves.
 */
export function headBody(breath: 0 | 1 = 0): Raster {
  const r = new Raster(HEAD_PX, HEAD_PX);
  // Tentacles first, so the dome overlaps their roots.
  for (let i = 0; i < 5; i += 1) {
    const x = 6 + i * 6;
    const out = i < 2 ? -1 : i > 2 ? 1 : 0;
    r.fillRect(x, 27, 3, 5, C.kelp);
    r.fillRect(x + out, 31, 3, 3, C.kelp);
    r.fillRect(x, 27, 1, 4, C.water);
  }
  r.fillEllipse(18, 19 - breath, 15, 13, C.kelp); // shaded edge, bottom right
  r.fillEllipse(17, 18 - breath, 14, 12, C.water); // lit dome
  r.fillEllipse(10, 12 - breath, 3, 2, C.foam); // highlight
  // Captain's hat: gold crown, ink band.
  r.fillRect(12, 1 - breath, 12, 4, C.gold);
  r.fillRect(12, 1 - breath, 2, 3, C.foam);
  r.fillRect(10, 5 - breath, 16, 2, C.ink);
  r.fillRect(17, 2 - breath, 2, 2, C.ink);
  return r.outlined(C.outline);
}

type EyeStyle = "dot" | "happy" | "sparkle" | "lid" | "brow-raised" | "angry" | "closed" | "sad";

function drawClosedEyes(r: Raster): void {
  r.hline(LEFT_EYE.x - 1, LEFT_EYE.x + 2, LEFT_EYE.y + 1, C.ink);
  r.hline(RIGHT_EYE.x - 1, RIGHT_EYE.x + 2, RIGHT_EYE.y + 1, C.ink);
}

function drawEyes(r: Raster, style: EyeStyle, blink: boolean): void {
  if (blink && style !== "happy") {
    drawClosedEyes(r);
    return;
  }
  switch (style) {
    case "dot":
      for (const eye of [LEFT_EYE, RIGHT_EYE]) {
        r.fillRect(eye.x - 1, eye.y - 1, 4, 5, C.foam);
        r.fillRect(eye.x, eye.y, 3, 4, C.ink);
        r.set(eye.x, eye.y, C.foam);
      }
      r.hline(7, 8, 22, CORAL);
      r.hline(27, 28, 22, CORAL);
      return;
    case "happy":
      // ^ ^ eyes: two chevrons.
      r.line(LEFT_EYE.x - 1, LEFT_EYE.y + 2, LEFT_EYE.x + 1, LEFT_EYE.y, C.ink);
      r.line(LEFT_EYE.x + 1, LEFT_EYE.y, LEFT_EYE.x + 3, LEFT_EYE.y + 2, C.ink);
      r.line(RIGHT_EYE.x - 1, RIGHT_EYE.y + 2, RIGHT_EYE.x + 1, RIGHT_EYE.y, C.ink);
      r.line(RIGHT_EYE.x + 1, RIGHT_EYE.y, RIGHT_EYE.x + 3, RIGHT_EYE.y + 2, C.ink);
      return;
    case "sparkle":
      for (const eye of [LEFT_EYE, RIGHT_EYE]) {
        r.set(eye.x + 1, eye.y + 1, C.foam);
        r.set(eye.x, eye.y + 1, C.ink);
        r.set(eye.x + 2, eye.y + 1, C.ink);
        r.set(eye.x + 1, eye.y, C.ink);
        r.set(eye.x + 1, eye.y + 2, C.ink);
      }
      return;
    case "lid":
      // Half-lidded: a dot with a lid line across its top.
      r.fillRect(LEFT_EYE.x, LEFT_EYE.y + 1, 2, 1, C.ink);
      r.fillRect(RIGHT_EYE.x, RIGHT_EYE.y + 1, 2, 1, C.ink);
      r.hline(LEFT_EYE.x - 1, LEFT_EYE.x + 2, LEFT_EYE.y, C.ink);
      r.hline(RIGHT_EYE.x - 1, RIGHT_EYE.x + 2, RIGHT_EYE.y, C.ink);
      return;
    case "brow-raised":
      r.fillRect(LEFT_EYE.x, LEFT_EYE.y, 2, 2, C.ink);
      r.fillRect(RIGHT_EYE.x, RIGHT_EYE.y - 1, 2, 2, C.ink);
      r.hline(RIGHT_EYE.x - 1, RIGHT_EYE.x + 2, RIGHT_EYE.y - 3, C.ink);
      return;
    case "angry":
      r.fillRect(LEFT_EYE.x, LEFT_EYE.y + 1, 2, 1, C.ink);
      r.fillRect(RIGHT_EYE.x, RIGHT_EYE.y + 1, 2, 1, C.ink);
      r.line(LEFT_EYE.x - 2, LEFT_EYE.y - 3, LEFT_EYE.x + 3, LEFT_EYE.y - 1, C.ink);
      r.line(RIGHT_EYE.x + 3, RIGHT_EYE.y - 3, RIGHT_EYE.x - 2, RIGHT_EYE.y - 1, C.ink);
      return;
    case "sad":
      r.fillRect(LEFT_EYE.x, LEFT_EYE.y + 1, 2, 2, C.ink);
      r.fillRect(RIGHT_EYE.x, RIGHT_EYE.y + 1, 2, 2, C.ink);
      r.line(LEFT_EYE.x - 1, LEFT_EYE.y, LEFT_EYE.x + 2, LEFT_EYE.y + 2, C.ink);
      r.line(RIGHT_EYE.x + 2, RIGHT_EYE.y, RIGHT_EYE.x - 1, RIGHT_EYE.y + 2, C.ink);
      return;
    case "closed":
      drawClosedEyes(r);
      return;
  }
}

function smile(r: Raster): void {
  r.hline(MOUTH.x - 2, MOUTH.x + 1, MOUTH.y + 1, C.ink);
  r.set(MOUTH.x - 3, MOUTH.y, C.ink);
  r.set(MOUTH.x + 2, MOUTH.y, C.ink);
}

function openSmile(r: Raster): void {
  r.fillRect(MOUTH.x - 3, MOUTH.y, 6, 2, C.ink);
  r.hline(MOUTH.x - 2, MOUTH.x + 1, MOUTH.y + 2, C.ink);
  r.hline(MOUTH.x - 2, MOUTH.x + 1, MOUTH.y, C.cream);
}

function flatMouth(r: Raster): void {
  r.hline(MOUTH.x - 2, MOUTH.x + 1, MOUTH.y + 1, C.ink);
}

function frown(r: Raster): void {
  r.hline(MOUTH.x - 2, MOUTH.x + 1, MOUTH.y, C.ink);
  r.set(MOUTH.x - 3, MOUTH.y + 1, C.ink);
  r.set(MOUTH.x + 2, MOUTH.y + 1, C.ink);
}

function wobbly(r: Raster): void {
  [0, 1, 0, 1, 0, 1].forEach((step, i) => r.set(MOUTH.x - 3 + i, MOUTH.y + step, C.ink));
}

function sparkleStar(r: Raster, cx: number, cy: number, color: number): void {
  r.set(cx, cy, color);
  r.set(cx - 1, cy, color);
  r.set(cx + 1, cy, color);
  r.set(cx, cy - 1, color);
  r.set(cx, cy + 1, color);
}

function glyphAt(r: Raster, ch: string, x: number, y: number, color: number): void {
  r.blit(rasterizeText(ch, color), x, y);
}

/**
 * One face layer for a mood. `blink` closes the eyes (2-frame blink). Happy eyes stay as they are, since they are
 * already closed. The layer is transparent everywhere except the face marks.
 */
export function faceLayer(mood: Mood, blink = false): Raster {
  const r = new Raster(HEAD_PX, HEAD_PX);
  switch (mood) {
    case "neutral":
      drawEyes(r, "dot", blink);
      smile(r);
      break;
    case "focused":
      drawEyes(r, "lid", blink);
      flatMouth(r);
      break;
    case "happy":
      drawEyes(r, "happy", blink);
      openSmile(r);
      break;
    case "joyful":
      drawEyes(r, "sparkle", blink);
      openSmile(r);
      sparkleStar(r, 3, 6, C.foam);
      sparkleStar(r, 32, 6, C.foam);
      break;
    case "proud":
      drawEyes(r, "closed", blink);
      smile(r);
      r.hline(8, 10, 21, CORAL);
      r.hline(25, 27, 21, CORAL);
      sparkleStar(r, 32, 6, C.gold);
      break;
    case "curious":
      drawEyes(r, "brow-raised", blink);
      r.fillRect(MOUTH.x - 1, MOUTH.y, 2, 2, C.ink);
      glyphAt(r, "?", 31, 4, C.gold);
      break;
    case "worried":
      drawEyes(r, "dot", blink);
      wobbly(r);
      r.set(28, 13, C.foam);
      r.fillRect(27, 14, 3, 2, C.foam);
      break;
    case "sad":
      drawEyes(r, "sad", blink);
      frown(r);
      r.set(LEFT_EYE.x, LEFT_EYE.y + 4, C.foam);
      break;
    case "angry":
      drawEyes(r, "angry", blink);
      flatMouth(r);
      r.fillRect(8, 21, 3, 2, C.red);
      r.fillRect(25, 21, 3, 2, C.red);
      for (let i = -2; i <= 2; i += 1) {
        r.set(32 + i, 6 + i, C.red);
        r.set(32 + i, 6 - i, C.red);
      }
      break;
    case "sleepy":
      drawEyes(r, "closed", blink);
      flatMouth(r);
      glyphAt(r, "z", 31, 4, C.foam);
      break;
  }
  return r;
}

/** Every mood layer, both frames, keyed for the registry. */
export const MOODS: readonly Mood[] = [
  "angry",
  "sad",
  "curious",
  "joyful",
  "proud",
  "happy",
  "worried",
  "focused",
  "sleepy",
  "neutral",
];

export const BLINK_FRAMES = 2;
