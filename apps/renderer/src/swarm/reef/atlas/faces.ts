/**
 * Inko the Head Octopus: the body (64 x 64, never moves) and one face layer per mood (spec §3.3, §10). The body and
 * the face are separate rasters so a mood change cross-fades only the face layer.
 */
import type { Mood } from "../../mood/moodEngine.js";
import { C, hueRamp } from "../palette.js";
import { rasterizeText } from "./font.js";
import { Raster } from "./raster.js";

export const HEAD_PX = 64;
/** Coral is hue slot 2 (see HUE_NAMES in palette.ts). Blush uses its base colour. */
const CORAL = hueRamp(2).base;

/** Eye top-left corners and the mouth centre. Shared by every face so layers line up exactly. */
const LEFT_EYE = { x: 23, y: 30 } as const;
const RIGHT_EYE = { x: 39, y: 30 } as const;
const MOUTH = { x: 32, y: 40 } as const;

/**
 * The Head body: dome, tentacle skirt, a shade band, a highlight, and a captain hat. `breath` 1 lifts the dome and the
 * hat by one pixel (spec §3.3). The sprite itself never moves; only the top of the body changes between the frames.
 */
export function headBody(breath: 0 | 1 = 0): Raster {
  const r = new Raster(HEAD_PX, HEAD_PX);
  // Skirt first so the dome overlaps its roots.
  for (let i = 0; i < 6; i += 1) {
    const x0 = 14 + i * 6;
    const sway = i % 2 === 0 ? 1 : -1;
    for (let y = 44; y < 62; y += 1) {
      const x = x0 + Math.round(sway * Math.sin((y - 44) * 0.5 + i) * 1.4);
      r.set(x, y, C.kelp);
      r.set(x + 1, y, C.kelp);
    }
  }
  r.fillEllipse(32, 30 - breath, 22, 21, C.kelp); // shade ring
  r.fillEllipse(32, 29 - breath, 21, 19, C.water); // main dome
  r.fillEllipse(24, 20 - breath, 6, 4, C.foam); // highlight
  r.set(24, 17 - breath, C.foam);
  // Captain hat: gold crown, ink brim.
  r.fillRect(25, 3 - breath, 14, 5, C.gold);
  r.fillRect(22, 8 - breath, 20, 2, C.ink);
  r.fillRect(29, 4 - breath, 2, 3, C.ink);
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
      r.fillRect(LEFT_EYE.x, LEFT_EYE.y, 2, 2, C.ink);
      r.fillRect(RIGHT_EYE.x, RIGHT_EYE.y, 2, 2, C.ink);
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
  r.line(MOUTH.x - 4, MOUTH.y - 1, MOUTH.x, MOUTH.y + 2, C.ink);
  r.line(MOUTH.x, MOUTH.y + 2, MOUTH.x + 4, MOUTH.y - 1, C.ink);
}

function openSmile(r: Raster): void {
  r.fillEllipse(MOUTH.x, MOUTH.y, 5, 3, C.ink);
  r.hline(MOUTH.x - 3, MOUTH.x + 3, MOUTH.y - 1, C.cream);
}

function flatMouth(r: Raster): void {
  r.hline(MOUTH.x - 3, MOUTH.x + 3, MOUTH.y + 1, C.ink);
}

function frown(r: Raster): void {
  r.line(MOUTH.x - 4, MOUTH.y + 2, MOUTH.x, MOUTH.y - 1, C.ink);
  r.line(MOUTH.x, MOUTH.y - 1, MOUTH.x + 4, MOUTH.y + 2, C.ink);
}

function wobbly(r: Raster): void {
  const zig = [0, 1, 0, 1, 0, 1, 0, 1, 0];
  zig.forEach((step, i) => r.set(MOUTH.x - 4 + i, MOUTH.y + step, C.ink));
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
      r.set(46, 14, C.foam);
      r.set(49, 14, C.foam);
      r.set(52, 14, C.foam);
      break;
    case "happy":
      drawEyes(r, "happy", blink);
      openSmile(r);
      break;
    case "joyful":
      drawEyes(r, "sparkle", blink);
      openSmile(r);
      sparkleStar(r, 12, 12, C.foam);
      sparkleStar(r, 52, 12, C.foam);
      break;
    case "proud":
      drawEyes(r, "closed", blink);
      smile(r);
      r.hline(19, 21, 37, CORAL);
      r.hline(43, 45, 37, CORAL);
      sparkleStar(r, 50, 14, C.gold);
      break;
    case "curious":
      drawEyes(r, "brow-raised", blink);
      r.fillEllipse(MOUTH.x, MOUTH.y + 1, 1, 2, C.ink);
      glyphAt(r, "?", 47, 10, C.foam);
      break;
    case "worried":
      drawEyes(r, "dot", blink);
      wobbly(r);
      r.set(46, 27, C.foam);
      r.fillRect(45, 28, 3, 2, C.foam);
      r.set(46, 30, C.foam);
      break;
    case "sad":
      drawEyes(r, "sad", blink);
      frown(r);
      r.set(LEFT_EYE.x, LEFT_EYE.y + 4, C.foam);
      break;
    case "angry":
      drawEyes(r, "angry", blink);
      flatMouth(r);
      r.fillEllipse(18, 40, 2, 2, C.red);
      r.fillEllipse(46, 40, 2, 2, C.red);
      // 💢-style anger mark as a red cross.
      for (let i = -2; i <= 2; i += 1) {
        r.set(50 + i, 12 + i, C.red);
        r.set(50 + i, 12 - i, C.red);
      }
      break;
    case "sleepy":
      drawEyes(r, "closed", blink);
      flatMouth(r);
      glyphAt(r, "z", 44, 20, C.foam);
      glyphAt(r, "z", 49, 14, C.foam);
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
