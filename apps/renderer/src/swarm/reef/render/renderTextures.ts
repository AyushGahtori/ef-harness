/**
 * Owns every texture the Reef draws. Atlas art comes from one AtlasRegistry (so swapping the art means changing the
 * atlas, not the actors). Text labels and cropped sub-textures (water level, paper stack) are small bounded LRU caches,
 * so a long-running scene never accumulates textures. Pixi is imported only through atlas/textures.ts.
 */
import type { Texture } from "pixi.js";
import { rasterizeText } from "../atlas/font.js";
import { AtlasRegistry } from "../atlas/registry.js";
import { rasterToTexture, subTexture, TextureSheets } from "../atlas/textures.js";
import { C } from "../palette.js";

export const TEXT_CACHE_LIMIT = 96;
export const CROP_CACHE_LIMIT = 400;

/** A bounded map: when full, the least recently used entry is evicted and its texture destroyed. */
class TextureLru {
  private readonly entries = new Map<string, Texture>();

  constructor(private readonly limit: number) {}

  get size(): number {
    return this.entries.size;
  }

  get(key: string, make: () => Texture): Texture {
    const hit = this.entries.get(key);
    if (hit !== undefined) {
      this.entries.delete(key);
      this.entries.set(key, hit);
      return hit;
    }
    const created = make();
    this.entries.set(key, created);
    while (this.entries.size > this.limit) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.get(oldest)?.destroy(false);
      this.entries.delete(oldest);
    }
    return created;
  }

  clear(): void {
    for (const texture of this.entries.values()) texture.destroy(false);
    this.entries.clear();
  }
}

export class RenderTextures {
  readonly atlas: AtlasRegistry<Texture>;
  private readonly sheets = new TextureSheets();
  private readonly labels = new TextureLru(TEXT_CACHE_LIMIT);
  private readonly crops = new TextureLru(CROP_CACHE_LIMIT);

  constructor() {
    // Atlas art lives on shared sheets; releasing a frame must not free the sheet the other sprites still use.
    this.atlas = new AtlasRegistry<Texture>(
      (raster, key) => this.sheets.add(raster, key),
      (texture) => texture.destroy(false),
    );
  }

  /** A one-line label in the bitmap font, cached by text and colour. */
  label(text: string, color: number = C.ink): Texture {
    const clean = text.length > 0 ? text : " ";
    return this.labels.get(`${String(color)}|${clean}`, () => rasterToTexture(rasterizeText(clean, color), `label:${clean}`));
  }

  /** A bottom-aligned crop of an atlas texture, cached by source key and size. Returns null for an empty crop. */
  bottomCrop(sourceKey: string, base: Texture, heightPx: number): Texture | null {
    const h = Math.round(heightPx);
    if (h <= 0) return null;
    const w = base.width;
    const top = Math.max(0, base.height - h);
    return this.crops.get(`${sourceKey}|${String(h)}`, () => subTexture(base, 0, top, w, base.height - top, `${sourceKey}:${String(h)}`));
  }

  get cachedLabels(): number {
    return this.labels.size;
  }

  get cachedCrops(): number {
    return this.crops.size;
  }

  destroy(): void {
    this.labels.clear();
    this.crops.clear();
    this.atlas.destroy();
    this.sheets.destroy();
  }
}
