import { describe, expect, it } from "vitest";
import { atlasManifest } from "../../../src/swarm/reef/atlas/catalog.js";
import { ShelfPacker } from "../../../src/swarm/reef/atlas/shelfPacker.js";
import { Raster } from "../../../src/swarm/reef/atlas/raster.js";
import { subTexture, TextureSheets } from "../../../src/swarm/reef/atlas/textures.js";
import { RenderTextures } from "../../../src/swarm/reef/render/renderTextures.js";

function rects(packer: ShelfPacker, sizes: readonly (readonly [number, number])[]) {
  return sizes.map(([w, h]) => {
    const slot = packer.place(w, h);
    return { ...slot, w, h };
  });
}

function overlaps(a: { sheet: number; x: number; y: number; w: number; h: number }, b: typeof a): boolean {
  if (a.sheet !== b.sheet) return false;
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

describe("ShelfPacker: placement rules", () => {
  it("never overlaps, keeps every rectangle inside its sheet, and keeps the gutter clear", () => {
    const packer = new ShelfPacker(64, 1);
    let seed = 12345;
    const next = () => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return 1 + (seed % 30);
    };
    const sizes = Array.from({ length: 60 }, () => [next(), next()] as const);
    const placed = rects(packer, sizes);
    const outside: string[] = [];
    for (const r of placed) {
      if (r.x + r.w > 64 || r.y + r.h > 64) outside.push(`${String(r.x)},${String(r.y)} ${String(r.w)}x${String(r.h)}`);
    }
    expect(outside).toEqual([]);
    const overlapping: string[] = [];
    for (let i = 0; i < placed.length; i += 1) {
      for (let j = i + 1; j < placed.length; j += 1) {
        const a = placed[i];
        const b = placed[j];
        if (a === undefined || b === undefined) continue;
        // Each rectangle owns width+gutter by height+gutter, so the padded boxes must not overlap.
        if (overlaps({ ...a, w: a.w + 1, h: a.h + 1 }, { ...b, w: b.w + 1, h: b.h + 1 })) overlapping.push(`${String(i)}:${String(j)}`);
      }
    }
    expect(overlapping).toEqual([]);
  });

  it("opens a second sheet when the first has no room", () => {
    const packer = new ShelfPacker(16, 0);
    const placed = rects(packer, [[16, 16], [16, 16], [8, 8]]);
    expect(placed.map((r) => r.sheet)).toEqual([0, 1, 2]);
    expect(packer.sheetCount).toBe(3);
  });

  it("rejects a rectangle larger than a sheet, and a non-positive or fractional size", () => {
    const packer = new ShelfPacker(16, 1);
    expect(() => packer.place(16, 4)).toThrow(RangeError);
    expect(() => packer.place(0, 4)).toThrow(RangeError);
    expect(() => packer.place(2.5, 4)).toThrow(RangeError);
    expect(() => new ShelfPacker(0)).toThrow(RangeError);
  });
});

describe("TextureSheets: atlas art on shared sheets", () => {
  it("frames several textures on one shared source, at their packed positions", () => {
    const sheets = new TextureSheets(64);
    const a = sheets.add(new Raster(8, 8), "a");
    const b = sheets.add(new Raster(8, 8), "b");
    expect(a.source).toBe(b.source);
    expect(sheets.sheetCount).toBe(1);
    expect(a.frame.x === b.frame.x && a.frame.y === b.frame.y).toBe(false);
    expect(a.frame.width).toBe(8);
  });

  it("crops a sub-texture relative to its own frame, not the sheet origin", () => {
    const sheets = new TextureSheets(64);
    sheets.add(new Raster(8, 8), "first");
    const packed = sheets.add(new Raster(12, 10), "packed");
    expect(packed.frame.x).toBeGreaterThan(0);
    const crop = subTexture(packed, 2, 3, 4, 5, "crop");
    expect(crop.frame.x).toBe(packed.frame.x + 2);
    expect(crop.frame.y).toBe(packed.frame.y + 3);
    expect(crop.frame.width).toBe(4);
    expect(crop.frame.height).toBe(5);
    expect(crop.source).toBe(packed.source);
  });
});

describe("RenderTextures: the atlas on shared sheets", () => {
  it("builds every manifest key on a small number of shared sheets", () => {
    const textures = new RenderTextures();
    try {
      textures.atlas.prewarm(atlasManifest());
      expect(textures.atlas.size).toBe(atlasManifest().length);
      const sources = new Set(atlasManifest().map((key) => textures.atlas.get(key).source));
      expect(sources.size).toBeLessThanOrEqual(4);
    } finally {
      textures.destroy();
    }
  });
});
