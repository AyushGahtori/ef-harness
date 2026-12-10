/**
 * Palette-indexed pixel buffers. Every procedural sprite is drawn into a Raster first. Rasters are pure data, so the
 * art can be unit-tested in Node; only `textures.ts` turns them into Pixi textures.
 */
import { PALETTE_SIZE, TRANSPARENT, paletteRgb } from "../palette.js";

export class RasterError extends Error {
  readonly code = "REEF_RASTER" as const;

  constructor(message: string) {
    super(message);
    this.name = "RasterError";
  }
}

export class Raster {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;

  constructor(width: number, height: number) {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
      throw new RasterError(`raster size must be positive integers, got ${String(width)} x ${String(height)}`);
    }
    this.width = width;
    this.height = height;
    this.pixels = new Uint8Array(width * height).fill(TRANSPARENT);
  }

  inBounds(x: number, y: number): boolean {
    return Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < this.width && y < this.height;
  }

  get(x: number, y: number): number {
    if (!this.inBounds(x, y)) return TRANSPARENT;
    return this.pixels[y * this.width + x] ?? TRANSPARENT;
  }

  set(x: number, y: number, color: number): void {
    if (!this.inBounds(x, y)) return;
    if (color !== TRANSPARENT && (!Number.isInteger(color) || color < 0 || color >= PALETTE_SIZE)) {
      throw new RasterError(`palette index ${String(color)} is outside the palette`);
    }
    this.pixels[y * this.width + x] = color;
  }

  fillRect(x: number, y: number, w: number, h: number, color: number): void {
    for (let yy = y; yy < y + h; yy += 1) {
      for (let xx = x; xx < x + w; xx += 1) this.set(xx, yy, color);
    }
  }

  hline(x0: number, x1: number, y: number, color: number): void {
    const from = Math.min(x0, x1);
    const to = Math.max(x0, x1);
    for (let x = from; x <= to; x += 1) this.set(x, y, color);
  }

  line(x0: number, y0: number, x1: number, y1: number, color: number): void {
    const dx = Math.abs(x1 - x0);
    const dy = -Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1;
    const sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    let x = x0;
    let y = y0;
    for (;;) {
      this.set(x, y, color);
      if (x === x1 && y === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) {
        err += dy;
        x += sx;
      }
      if (e2 <= dx) {
        err += dx;
        y += sy;
      }
    }
  }

  /** Filled ellipse, sampled at pixel centres so it is symmetric about (cx, cy). */
  fillEllipse(cx: number, cy: number, rx: number, ry: number, color: number): void {
    if (rx <= 0 || ry <= 0) return;
    const minY = Math.floor(cy - ry);
    const maxY = Math.ceil(cy + ry);
    const minX = Math.floor(cx - rx);
    const maxX = Math.ceil(cx + rx);
    for (let y = minY; y <= maxY; y += 1) {
      for (let x = minX; x <= maxX; x += 1) {
        const nx = (x + 0.5 - cx) / rx;
        const ny = (y + 0.5 - cy) / ry;
        if (nx * nx + ny * ny <= 1) this.set(x, y, color);
      }
    }
  }

  /** Copies every opaque pixel of `source` onto this raster at (dx, dy). Transparent source pixels are skipped. */
  blit(source: Raster, dx: number, dy: number): void {
    for (let y = 0; y < source.height; y += 1) {
      for (let x = 0; x < source.width; x += 1) {
        const color = source.get(x, y);
        if (color !== TRANSPARENT) this.set(dx + x, dy + y, color);
      }
    }
  }

  clone(): Raster {
    const copy = new Raster(this.width, this.height);
    copy.pixels.set(this.pixels);
    return copy;
  }

  /** Returns a new raster with a 1px `color` border around every opaque pixel. The source is not changed. */
  outlined(color: number): Raster {
    const out = this.clone();
    for (let y = 0; y < this.height; y += 1) {
      for (let x = 0; x < this.width; x += 1) {
        if (this.get(x, y) !== TRANSPARENT) continue;
        const touches =
          this.get(x - 1, y) !== TRANSPARENT ||
          this.get(x + 1, y) !== TRANSPARENT ||
          this.get(x, y - 1) !== TRANSPARENT ||
          this.get(x, y + 1) !== TRANSPARENT;
        if (touches) out.set(x, y, color);
      }
    }
    return out;
  }

  /** Count of opaque pixels. Used by tests to assert that a sprite was actually drawn. */
  opaqueCount(): number {
    let count = 0;
    for (const value of this.pixels) if (value !== TRANSPARENT) count += 1;
    return count;
  }

  /** RGBA bytes for a texture upload. Transparent pixels are fully transparent black. */
  toRgba(): Uint8Array {
    const out = new Uint8Array(this.width * this.height * 4);
    for (let i = 0; i < this.pixels.length; i += 1) {
      const index = this.pixels[i] ?? TRANSPARENT;
      const o = i * 4;
      if (index === TRANSPARENT) continue;
      const [r, g, b] = paletteRgb(index);
      out[o] = r;
      out[o + 1] = g;
      out[o + 2] = b;
      out[o + 3] = 255;
    }
    return out;
  }
}

/**
 * Builds a raster from hand-authored rows. Each character maps to a palette index through `key`; '.' is transparent.
 * Rows must all have the same length. This keeps small faces and icons readable in source.
 */
export function rasterFromRows(rows: readonly string[], key: Readonly<Record<string, number>>): Raster {
  const height = rows.length;
  const width = rows[0]?.length ?? 0;
  const raster = new Raster(width, height);
  rows.forEach((row, y) => {
    if (row.length !== width) throw new RasterError(`row ${String(y)} has width ${String(row.length)}, expected ${String(width)}`);
    for (let x = 0; x < width; x += 1) {
      const ch = row.charAt(x);
      if (ch === ".") continue;
      const color = key[ch];
      if (color === undefined) throw new RasterError(`no palette mapping for "${ch}"`);
      raster.set(x, y, color);
    }
  });
  return raster;
}

/** 4x4 ordered-dither threshold matrix. Dithering two palette colours makes a gradient without an off-palette colour. */
const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5] as const;

export function bayerThreshold(x: number, y: number): number {
  return (BAYER4[(y & 3) * 4 + (x & 3)] ?? 0) / 16;
}
