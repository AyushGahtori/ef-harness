import { describe, expect, it } from "vitest";
import { ATLAS, AtlasError, NINE_SLICE_BORDER, atlasManifest, rasterFor } from "../../../src/swarm/reef/atlas/catalog.js";

describe("atlas catalog", () => {
  it("builds every key in atlasManifest() with non-zero opaque pixels", () => {
    const keys = atlasManifest();
    expect(keys.length).toBeGreaterThan(100);
    expect(new Set(keys).size).toBe(keys.length);
    expect(NINE_SLICE_BORDER).toBe(4);

    for (const key of keys) {
      const raster = rasterFor(key);
      expect(raster.width).toBeGreaterThan(0);
      expect(raster.height).toBeGreaterThan(0);
      expect(raster.opaqueCount()).toBeGreaterThan(0);
    }
  });

  it("throws AtlasError on unknown or malformed keys", () => {
    expect(() => rasterFor("not-a-sprite")).toThrow(AtlasError);
    expect(() => rasterFor("face|ecstatic|o")).toThrow(AtlasError);
    expect(() => rasterFor("octling|0|fly|0")).toThrow(AtlasError);
    expect(() => rasterFor("accessory|crown")).toThrow(AtlasError);
    expect(() => rasterFor("bench|0|broken|0")).toThrow(AtlasError);
    expect(() => rasterFor("table|drawer")).toThrow(AtlasError);
    expect(() => rasterFor("env|burn|0")).toThrow(AtlasError);
    expect(() => rasterFor("icon|rocket")).toThrow(AtlasError);
    expect(() => rasterFor("bubble|neon")).toThrow(AtlasError);
    expect(() => rasterFor("arc|0|ultraviolet")).toThrow(AtlasError);
    expect(() => rasterFor("glow|ultraviolet")).toThrow(AtlasError);
    expect(() => rasterFor(ATLAS.kelp(0, 0))).not.toThrow();
  });
});
