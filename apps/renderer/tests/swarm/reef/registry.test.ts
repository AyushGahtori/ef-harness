import { describe, expect, it } from "vitest";
import { ATLAS, AtlasError, atlasManifest } from "../../../src/swarm/reef/atlas/catalog.js";
import { AtlasRegistry, RegistryDisposedError } from "../../../src/swarm/reef/atlas/registry.js";

describe("AtlasRegistry", () => {
  it("memoizes hits and prewarms the manifest", () => {
    let conversions = 0;
    const registry = new AtlasRegistry((raster, key) => {
      conversions += 1;
      return { key, pixels: raster.opaqueCount() };
    });

    const first = registry.get(ATLAS.head());
    const second = registry.get(ATLAS.head());
    expect(second).toBe(first);
    expect(conversions).toBe(1);
    expect(registry.has(ATLAS.head())).toBe(true);

    const manifest = atlasManifest();
    registry.prewarm(manifest);
    expect(registry.size).toBe(new Set(manifest).size);
    expect(conversions).toBe(new Set(manifest).size);
  });

  it("disposes cached values on destroy() and rejects later lookups with RegistryDisposedError", () => {
    const disposed: string[] = [];
    const registry = new AtlasRegistry(
      (_raster, key) => ({ key }),
      (value) => {
        disposed.push(value.key);
      },
    );

    registry.get(ATLAS.orb());
    registry.get(ATLAS.sweat());
    registry.destroy();
    registry.destroy();

    expect(registry.isDestroyed).toBe(true);
    expect(registry.size).toBe(0);
    expect(disposed).toEqual([ATLAS.orb(), ATLAS.sweat()]);
    expect(() => registry.get(ATLAS.orb())).toThrow(RegistryDisposedError);
  });

  it("propagates AtlasError for unknown keys without caching", () => {
    const registry = new AtlasRegistry((_r, key) => key);
    expect(() => registry.get("missing|key")).toThrow(AtlasError);
    expect(registry.size).toBe(0);
  });
});
