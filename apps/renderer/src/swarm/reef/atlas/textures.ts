/**
 * Pixi texture conversion for the atlas. The only module in the atlas that imports pixi.js. Every source is
 * nearest-neighbour, so pixel art never smears at integer scales. Atlas art is packed onto a few shared sheets, so
 * the batcher binds a sheet once for many sprites instead of binding one texture per sprite.
 */
import { BufferImageSource, Rectangle, Texture } from "pixi.js";
import type { Raster } from "./raster.js";
import { ShelfPacker } from "./shelfPacker.js";

export const SHEET_SIZE = 512;

export function rasterToTexture(raster: Raster, label: string): Texture {
  const source = new BufferImageSource({
    resource: raster.toRgba(),
    width: raster.width,
    height: raster.height,
    format: "rgba8unorm",
    scaleMode: "nearest",
    label,
  });
  return new Texture({ source, label });
}

interface Sheet {
  readonly pixels: Uint8Array;
  readonly source: BufferImageSource;
}

/** Shared sheets for the atlas art. Each texture is a frame onto one sheet, so no per-sprite GPU texture exists. */
export class TextureSheets {
  private readonly packer: ShelfPacker;
  private readonly sheets: Sheet[] = [];

  constructor(readonly size: number = SHEET_SIZE) {
    this.packer = new ShelfPacker(size);
  }

  get sheetCount(): number {
    return this.sheets.length;
  }

  /** Packs the raster onto a sheet and returns a texture framed on it. The sheet source is shared and never freed early. */
  add(raster: Raster, label: string): Texture {
    const { width, height } = raster;
    const slot = this.packer.place(width, height);
    while (this.sheets.length <= slot.sheet) this.sheets.push(this.createSheet());
    const sheet = this.sheets[slot.sheet] as Sheet;
    const rgba = raster.toRgba();
    const stride = this.size * 4;
    for (let row = 0; row < height; row += 1) {
      sheet.pixels.set(rgba.subarray(row * width * 4, (row + 1) * width * 4), (slot.y + row) * stride + slot.x * 4);
    }
    sheet.source.update();
    return new Texture({ source: sheet.source, frame: new Rectangle(slot.x, slot.y, width, height), label });
  }

  destroy(): void {
    for (const sheet of this.sheets) sheet.source.destroy();
    this.sheets.length = 0;
  }

  private createSheet(): Sheet {
    const pixels = new Uint8Array(this.size * this.size * 4);
    const source = new BufferImageSource({
      resource: pixels,
      width: this.size,
      height: this.size,
      format: "rgba8unorm",
      scaleMode: "nearest",
      label: `atlas-sheet-${String(this.sheets.length)}`,
    });
    return { pixels, source };
  }
}

/** A frame of an existing texture: used to crop water and paper to a level without copying pixels. Coordinates are relative to the base frame. */
export function subTexture(base: Texture, x: number, y: number, w: number, h: number, label: string): Texture {
  // A zero-size crop (no open tasks, no fill) has no frame to show. Reject it rather than hand Pixi an empty frame.
  if (!(w > 0) || !(h > 0)) throw new RangeError(`subTexture ${label} needs a positive size, got ${String(w)}x${String(h)}`);
  return new Texture({ source: base.source, frame: new Rectangle(base.frame.x + x, base.frame.y + y, w, h), label });
}
