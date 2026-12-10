import { Container } from "pixi.js";
import { describe, expect, it } from "vitest";
import { SceneDirector, type ParticleSnapshot, type SceneSnapshot } from "../../../src/swarm/reef/director/SceneDirector.js";
import { createRng } from "../../../src/swarm/reef/director/random.js";
import { RenderTextures } from "../../../src/swarm/reef/render/renderTextures.js";
import { SceneRenderer, type SceneRenderOptions } from "../../../src/swarm/reef/render/sceneRenderer.js";
import { POOL_SLACK, SpritePool } from "../../../src/swarm/reef/render/spritePool.js";

describe("sprite pool: grows on demand, never past the cap", () => {
  it("starts empty, then holds one hidden sprite per reserved particle", () => {
    const parent = new Container();
    const pool = new SpritePool(parent, 12);
    expect(pool.sprites.length).toBe(0);
    pool.reserve(5);
    expect(pool.sprites.length).toBe(5);
    expect(pool.sprites.every((sprite) => !sprite.visible)).toBe(true);
    expect(parent.children.length).toBe(5);
  });

  it("never grows past the cap", () => {
    const pool = new SpritePool(new Container(), 12);
    pool.reserve(40);
    expect(pool.sprites.length).toBe(12);
  });
});

describe("sprite pool: trim gives back spares above peak demand plus slack", () => {
  it("after demand drops, trim keeps the new peak plus slack and removes the rest from the scene", () => {
    const parent = new Container();
    const pool = new SpritePool(parent, 16);
    pool.reserve(16);
    pool.trim(); // the burst was real demand, so nothing is removed
    expect(pool.sprites.length).toBe(16);
    pool.reserve(2);
    pool.trim();
    expect(pool.sprites.length).toBe(2 + POOL_SLACK);
    expect(parent.children.length).toBe(2 + POOL_SLACK);
  });

  it("never trims below the slack, and a later burst grows the pool back", () => {
    const pool = new SpritePool(new Container(), 16);
    pool.reserve(10);
    pool.trim(); // the 10 were real demand: kept
    pool.reserve(0);
    pool.trim();
    expect(pool.sprites.length).toBe(POOL_SLACK);
    pool.reserve(10);
    expect(pool.sprites.length).toBe(10);
  });
});

function particle(i: number): ParticleSnapshot {
  return { id: i, kind: "confetti", x: 100 + i, y: 100, text: "", tone: "gold", progress: 0.2 };
}

describe("renderer: particle pools give back spares after a quiet spell and grow back on demand", () => {
  it("trimPools drops the spare confetti sprites, and a later burst regrows them", () => {
    const textures = new RenderTextures();
    const renderer = new SceneRenderer(textures);
    const director = new SceneDirector({ random: createRng(3) });
    const base: SceneSnapshot = director.snapshot();
    const burst = (n: number): SceneSnapshot => ({ ...base, confetti: Array.from({ length: n }, (_, i) => particle(i)) });
    const opts: SceneRenderOptions = { reducedMotion: false, hoveredId: null, selectedId: null, nowMs: 1000 };

    renderer.update(base, opts);
    const before = renderer.nodeCount;

    renderer.update(burst(30), opts);
    expect(renderer.nodeCount - before).toBe(30);
    renderer.trimPools(); // the burst was real demand: 30 plus slack is kept (capped at 40)
    expect(renderer.nodeCount - before).toBe(30);

    renderer.update(base, opts); // quiet now
    renderer.trimPools(); // demand since the last trim was zero: only the slack is kept
    expect(renderer.nodeCount - before).toBe(POOL_SLACK);

    renderer.update(burst(30), opts); // a new burst grows the pool back without error
    expect(renderer.nodeCount - before).toBe(30);

    renderer.destroy();
    textures.destroy();
  });
});
