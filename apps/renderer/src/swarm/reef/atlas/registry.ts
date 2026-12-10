/**
 * The atlas registry: one memoised lookup from a catalogue key to a texture-like value. Generic on purpose. The
 * scene passes in a Pixi converter; the tests pass the identity converter, so caching and disposal are checked
 * without a GPU.
 */
import { rasterFor, AtlasError } from "./catalog.js";
import type { Raster } from "./raster.js";

export class RegistryDisposedError extends Error {
  readonly code = "REEF_REGISTRY_DISPOSED" as const;

  constructor(key: string) {
    super(`atlas registry was destroyed; cannot resolve "${key}"`);
    this.name = "RegistryDisposedError";
  }
}

export class AtlasRegistry<T> {
  private readonly cache = new Map<string, T>();
  private destroyed = false;

  constructor(
    private readonly convert: (raster: Raster, key: string) => T,
    private readonly dispose: (value: T) => void = () => undefined,
  ) {}

  /** The texture for a key, generated and converted on first use. Unknown keys throw AtlasError. */
  get(key: string): T {
    if (this.destroyed) throw new RegistryDisposedError(key);
    const hit = this.cache.get(key);
    if (hit !== undefined) return hit;
    const value = this.convert(rasterFor(key), key);
    this.cache.set(key, value);
    return value;
  }

  /** Builds every key up front so the first frame of a burst never pays for generation. */
  prewarm(keys: readonly string[]): void {
    for (const key of keys) this.get(key);
  }

  has(key: string): boolean {
    return this.cache.has(key);
  }

  get size(): number {
    return this.cache.size;
  }

  /** Releases every cached value and refuses further lookups. Safe to call twice. */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const value of this.cache.values()) this.dispose(value);
    this.cache.clear();
  }

  get isDestroyed(): boolean {
    return this.destroyed;
  }
}

export { AtlasError };
