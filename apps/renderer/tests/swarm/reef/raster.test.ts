import { describe, expect, it } from "vitest";
import { C, PALETTE_SIZE, TRANSPARENT, paletteRgb } from "../../../src/swarm/reef/palette.js";
import { Raster, RasterError, rasterFromRows } from "../../../src/swarm/reef/atlas/raster.js";

describe("Raster", () => {
  it("handles in-bounds and out-of-bounds set/get and validates palette indices", () => {
    const r = new Raster(4, 3);
    expect(r.get(-1, 0)).toBe(TRANSPARENT);
    expect(r.get(4, 0)).toBe(TRANSPARENT);
    r.set(-1, 0, C.gold);
    r.set(4, 3, C.gold);
    expect(r.opaqueCount()).toBe(0);

    r.set(2, 1, C.red);
    expect(r.get(2, 1)).toBe(C.red);
    expect(r.opaqueCount()).toBe(1);

    expect(() => r.set(0, 0, -1)).toThrow(RasterError);
    expect(() => r.set(0, 0, PALETTE_SIZE)).toThrow(RasterError);
    expect(() => r.set(0, 0, Number.NaN)).toThrow(RasterError);
    expect(() => new Raster(0, 4)).toThrow(RasterError);
    expect(() => new Raster(4, -1)).toThrow(RasterError);
  });

  it("validates rasterFromRows dimensions and key mappings", () => {
    const r = rasterFromRows([".k.", "kfk"], { k: C.ink, f: C.foam });
    expect(r.width).toBe(3);
    expect(r.height).toBe(2);
    expect(r.get(0, 0)).toBe(TRANSPARENT);
    expect(r.get(1, 0)).toBe(C.ink);
    expect(r.get(1, 1)).toBe(C.foam);

    expect(() => rasterFromRows([], {})).toThrow(RasterError);
    expect(() => rasterFromRows(["kk", "k"], { k: C.ink })).toThrow(RasterError);
    expect(() => rasterFromRows(["kx"], { k: C.ink })).toThrow(RasterError);
  });

  it("outlines without mutating the source and produces width*height*4 RGBA bytes", () => {
    const base = new Raster(5, 5);
    base.set(2, 2, C.gold);
    const out = base.outlined(C.outline);

    expect(base.opaqueCount()).toBe(1);
    expect(out.opaqueCount()).toBe(5);
    expect(out.get(2, 2)).toBe(C.gold);
    expect(out.get(1, 2)).toBe(C.outline);
    expect(out.get(3, 2)).toBe(C.outline);
    expect(out.get(2, 1)).toBe(C.outline);
    expect(out.get(2, 3)).toBe(C.outline);

    const rgba = out.toRgba();
    expect(rgba).toHaveLength(5 * 5 * 4);
    expect(Array.from(rgba.slice(0, 4))).toEqual([0, 0, 0, 0]);
    const centerOffset = (2 * 5 + 2) * 4;
    expect(Array.from(rgba.slice(centerOffset, centerOffset + 4))).toEqual([...paletteRgb(C.gold), 255]);
  });
});
