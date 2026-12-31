/**
 * Small art for motion: typing hands, sparks, bubbles, notes, the stamp, passing sea life and swaying coral. Pure, like
 * the rest of the atlas; render/effects.ts moves these about.
 */
import { C, hueRamp } from "../palette.js";
import { Raster, rasterFromRows } from "./raster.js";

export type FxName = "hand" | "cuff" | "spark" | "bubble" | "dot" | "sigh" | "note" | "letter" | "scroll" | "stamp" | "stampMark" | "fish" | "jelly" | "coral";

export const FX_FRAMES: Readonly<Record<FxName, number>> = {
  hand: 1, cuff: 1, spark: 2, bubble: 2, dot: 1, sigh: 1, note: 1, letter: 1, scroll: 1, stamp: 1, stampMark: 1, fish: 2, jelly: 2, coral: 4,
};

export const FX_NAMES = Object.keys(FX_FRAMES) as FxName[];

/** Variants: a hue slot for hand, fish and coral; a palette index for dot; 0 for the rest. */
export function fxVariants(name: FxName): readonly number[] {
  if (name === "hand") return [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  if (name === "fish") return [5, 7, 8];
  if (name === "coral") return [2, 6];
  // Dots: the accents, and each worker hue's base for the selection ring.
  if (name === "dot") return [C.foam, C.gold, C.green, C.water, 0, 2, 4, 6, 8, 10, 12, 14, 16, 18];
  return [0];
}

function coral(hueSlot: number, frame: number): Raster {
  const ramp = hueRamp(hueSlot);
  const r = new Raster(30, 24);
  const lean = [0, 1, 0, -1][frame] ?? 0;
  for (let i = -3; i <= 3; i += 1) {
    const angle = (i / 3) * 1.1;
    const length = 17 * (1 - Math.abs(i) * 0.08);
    const tx = 14 + Math.round(Math.sin(angle) * length) + lean;
    const ty = 22 - Math.round(Math.cos(angle) * length);
    r.line(14, 22, tx, ty, ramp.shade);
    r.line(15, 22, tx + 1, ty, ramp.shade);
    r.fillRect(tx, ty - 1, 2, 2, ramp.base);
    r.line(14, 19, 14 + Math.round(Math.sin(angle + 0.18) * length * 0.7), 22 - Math.round(Math.cos(angle + 0.18) * length * 0.7), ramp.shade);
  }
  return r;
}

export function fxRaster(name: FxName, variant: number, frame: number): Raster {
  switch (name) {
    case "hand": {
      const ramp = hueRamp(variant);
      const r = new Raster(7, 6);
      r.fillRect(2, 1, 3, 4, ramp.base);
      r.fillRect(1, 2, 5, 2, ramp.base);
      r.fillRect(2, 4, 3, 1, ramp.shade);
      return r.outlined(C.outline);
    }
    case "cuff": {
      const r = new Raster(7, 4);
      r.fillRect(1, 1, 5, 2, C.cream);
      return r.outlined(C.outline);
    }
    case "spark":
      return frame === 0
        ? rasterFromRows([".y.", "yfy", ".y."], { y: C.gold, f: C.foam })
        : rasterFromRows(["y.y", ".f.", "y.y"], { y: C.gold, f: C.foam });
    case "bubble":
      return frame === 0
        ? rasterFromRows([".ww.", "wf.w", "w..w", ".ww."], { w: C.water, f: C.foam })
        : rasterFromRows([".w.", "w.w", ".w."], { w: C.water });
    case "dot": {
      const r = new Raster(2, 2);
      r.fillRect(0, 0, 2, 2, variant);
      return r;
    }
    case "sigh":
      return rasterFromRows(["..fff..", ".f...f.", "f.f...f", "f.....f", "f.....f", ".f...f.", "..fff.."], { f: C.foam });
    case "note":
      return rasterFromRows(
        ["kkkkkkkkk", "kccccccck", "kcckkkcck", "kccccckck", "kcccckcck", "kccccccck", "kcccckcck", "kccccccck", "kkkkkkkkk"],
        { k: C.ink, c: C.cream },
      );
    case "letter":
      return rasterFromRows(["kkkkkkkkkk", "kgccccccgk", "kcgccccgck", "kccgccgcck", "kcccggccck", "kcccccccck", "kkkkkkkkkk"], { k: C.ink, c: C.cream, g: C.green });
    case "scroll": {
      const r = new Raster(14, 9);
      r.fillRect(2, 1, 10, 7, C.cream);
      r.fillRect(1, 1, 2, 7, C.driftwood);
      r.fillRect(11, 1, 2, 7, C.driftwood);
      r.hline(4, 9, 3, C.ink);
      r.hline(4, 8, 5, C.ink);
      return r.outlined(C.outline);
    }
    case "stamp": {
      const r = new Raster(11, 13);
      r.fillEllipse(5.5, 3.5, 3, 3, C.driftwood);
      r.fillRect(4, 5, 3, 3, C.driftwood);
      r.fillRect(1, 8, 9, 3, C.driftwood);
      r.fillRect(1, 11, 9, 1, C.green);
      return r.outlined(C.outline);
    }
    case "stampMark": {
      const r = new Raster(13, 7);
      r.fillEllipse(6.5, 3.5, 6, 3, C.green);
      r.line(4, 3, 6, 5, C.foam);
      r.line(6, 5, 9, 2, C.foam);
      return r;
    }
    case "fish": {
      const ramp = hueRamp(variant);
      const r = new Raster(14, 9);
      r.fillEllipse(8, 4.5, 5, 3, ramp.shade);
      r.fillEllipse(8, 4, 4, 2, ramp.base);
      r.set(11, 3, C.ink);
      const tail = frame === 0 ? 0 : 1;
      r.fillRect(1, 2 + tail, 2, 5 - tail * 2, ramp.base);
      r.fillRect(3, 4, 1, 1, ramp.base);
      return r;
    }
    case "jelly": {
      const r = new Raster(13, 18);
      r.fillEllipse(6.5, 6, 6, 5, hueRamp(4).shade);
      r.fillRect(0, 8, 13, 4, 255);
      r.fillRect(3, 3, 3, 2, hueRamp(4).base);
      for (let x = 2; x <= 10; x += 4) {
        for (let y = 8; y < 16; y += 1) r.set(x + ((Math.floor(y / 2) + frame) % 2), y, hueRamp(4).base);
      }
      return r;
    }
    case "coral":
      return coral(variant, frame);
  }
}
