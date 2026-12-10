/**
 * The hidden sprites behind one kind of particle. A pool grows on demand, up to the director's cap, as particles
 * appear, so a quiet scene never holds sprites it is not using. trim() gives back the spare sprites above the peak
 * demand since the last trim, plus a small slack, so a burst after a quiet spell still needs no allocation.
 *
 * Only hidden sprites are ever removed: draws fill the pool from the front and hide the rest, so every sprite above
 * the peak demand is already invisible when trim() runs.
 */
import { Container, Sprite } from "pixi.js";

/** Spare sprites kept above the peak demand, so a small burst needs no allocation. */
export const POOL_SLACK = 4;

export class SpritePool {
  readonly sprites: Sprite[] = [];
  private readonly parent: Container;
  private readonly cap: number;
  private peak = 0;

  constructor(parent: Container, cap: number) {
    this.parent = parent;
    this.cap = cap;
  }

  /** Makes sure `need` particles have a sprite, never more than the cap. Records the demand for the next trim. */
  reserve(need: number): void {
    if (need > this.peak) this.peak = need;
    const target = Math.min(need, this.cap);
    while (this.sprites.length < target) {
      const sprite = new Sprite();
      sprite.visible = false;
      this.parent.addChild(sprite);
      this.sprites.push(sprite);
    }
  }

  /** Destroys the hidden sprites above peak demand plus slack, then measures the peak afresh from here. */
  trim(): void {
    const keep = Math.min(this.cap, this.peak + POOL_SLACK);
    while (this.sprites.length > keep) {
      const sprite = this.sprites.pop();
      sprite?.removeFromParent();
      sprite?.destroy();
    }
    this.peak = 0;
  }
}
