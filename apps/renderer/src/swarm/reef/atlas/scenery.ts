/**
 * The sea floor behind the desks, drawn at the stage's own size: a far reef ridge, a sand floor lit from above, and a few
 * corals and rocks at the edges. The water itself (depth gradient and soft light rays) is a CSS background under the
 * transparent canvas, so it costs nothing per frame. Everything stays dim: the desks and their words come first.
 */
import { C, hueRamp } from "../palette.js";
import { createRng } from "../director/random.js";
import { bayerThreshold, Raster } from "./raster.js";

/** A fan coral: ribs spreading from one foot, with rounded tips. */
function fanCoral(r: Raster, x: number, base: number, size: number, color: number, tip: number): void {
  for (let i = -3; i <= 3; i += 1) {
    const angle = (i / 3) * 1.1;
    const length = size * (1 - Math.abs(i) * 0.08);
    const tx = x + Math.round(Math.sin(angle) * length);
    const ty = base - Math.round(Math.cos(angle) * length);
    r.line(x, base, tx, ty, color);
    r.line(x + 1, base, tx + 1, ty, color);
    r.fillRect(tx, ty - 1, 2, 2, tip);
    r.line(x, base - 3, x + Math.round(Math.sin(angle + 0.18) * length * 0.7), base - Math.round(Math.cos(angle + 0.18) * length * 0.7), color);
  }
}

/** A round brain coral with a lit top. */
function domeCoral(r: Raster, cx: number, base: number, radius: number, color: number, tip: number): void {
  for (let y = 0; y <= radius; y += 1) {
    const half = Math.round(Math.sqrt(radius * radius - y * y) * 1.3);
    for (let x = -half; x <= half; x += 1) r.set(cx + x, base - y, y > radius * 0.6 && x < 0 ? tip : (x + y * 2) % 5 === 0 ? C.outline : color);
  }
}

function rock(r: Raster, cx: number, base: number, rx: number, ry: number): void {
  r.fillEllipse(cx, base, rx, ry, C.outline);
  r.fillEllipse(cx - 1, base - 1, rx - 2, ry - 2, C.bgBottom);
}

export function sceneryRaster(width: number, height: number, seed = 0x5ea): Raster {
  const r = new Raster(Math.max(1, width), Math.max(1, height));
  const rng = createRng(seed);
  const floor = height - Math.max(8, Math.round(height * 0.055));

  // Far ridge: a soft silhouette behind everything.
  for (let x = 0; x < width; x += 1) {
    const top = floor - 6 - Math.round(5 * Math.sin(x * 0.035) + 3 * Math.sin(x * 0.11 + 2));
    for (let y = top; y < floor; y += 1) {
      if (y >= top + 3 || bayerThreshold(x, y) < 0.5) r.set(x, y, C.bgBottom);
    }
  }
  // Sand floor: lit at its upper edge, darker toward the viewer.
  for (let x = 0; x < width; x += 1) {
    const top = floor + Math.round(1.5 * Math.sin(x * 0.06 + 1));
    r.set(x, top, C.water);
    for (let y = top + 1; y < height; y += 1) {
      const depth = (y - top) / Math.max(1, height - top);
      r.set(x, y, bayerThreshold(x, y) > depth ? C.kelp : C.bgBottom);
    }
  }
  // Pebbles.
  for (let i = 0; i < Math.round(width / 14); i += 1) {
    const x = Math.floor(rng() * width);
    const y = floor + 3 + Math.floor(rng() * Math.max(1, height - floor - 4));
    r.fillRect(x, y, 2, 1, C.outline);
  }
  // Rocks and corals in the two corners.
  rock(r, 6, floor + 4, 16, 9);
  rock(r, width - 8, floor + 5, 20, 11);
  fanCoral(r, 13, floor + 2, 15, hueRamp(2).shade, hueRamp(2).base);
  domeCoral(r, 27, floor + 5, 5, hueRamp(4).shade, hueRamp(4).base);
  fanCoral(r, width - 17, floor + 3, 13, hueRamp(6).shade, hueRamp(6).base);
  domeCoral(r, width - 33, floor + 6, 4, hueRamp(5).shade, hueRamp(5).base);
  return r;
}
