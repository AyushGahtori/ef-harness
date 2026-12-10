/**
 * Integer scaling for the Reef stage (spec §3.1): the 480 x 270 logical stage is drawn at the largest whole-number
 * multiple that fits the host box, and the leftover space is letterboxed. Nearest-neighbour only, so a non-integer
 * factor would smear pixel art; that is why this never returns a fraction.
 */

export const STAGE_WIDTH = 480;
export const STAGE_HEIGHT = 270;
/** Upper bound on the integer factor. Above this a 4K-class window would draw an absurdly large canvas. */
export const MAX_STAGE_SCALE = 8;

export interface StageFit {
  /** Whole-number factor, 1..MAX_STAGE_SCALE. */
  readonly scale: number;
  /** Drawn size in device pixels. */
  readonly width: number;
  readonly height: number;
  /** Letterbox offset, centred. Never negative. */
  readonly offsetX: number;
  readonly offsetY: number;
  /** True when the host box is smaller than the 1x stage; the canvas then clips instead of letterboxing. */
  readonly clipped: boolean;
}

export class StageScaleError extends Error {
  readonly code = "REEF_STAGE_SCALE" as const;

  constructor(message: string) {
    super(message);
    this.name = "StageScaleError";
  }
}

/**
 * Largest integer scale whose drawn size fits the host box. A host box that is too small for 1x returns scale 1 with
 * `clipped: true`. Non-finite or negative sizes throw, because they mean the layout has not been measured yet.
 */
export function computeStageFit(hostWidth: number, hostHeight: number, maxScale: number = MAX_STAGE_SCALE): StageFit {
  if (!Number.isFinite(hostWidth) || !Number.isFinite(hostHeight) || hostWidth < 0 || hostHeight < 0) {
    throw new StageScaleError(`host size must be finite and non-negative, got ${String(hostWidth)} x ${String(hostHeight)}`);
  }
  if (!Number.isInteger(maxScale) || maxScale < 1) {
    throw new StageScaleError(`maxScale must be an integer >= 1, got ${String(maxScale)}`);
  }
  const fitW = Math.floor(hostWidth / STAGE_WIDTH);
  const fitH = Math.floor(hostHeight / STAGE_HEIGHT);
  const scale = Math.max(1, Math.min(maxScale, fitW, fitH));
  const width = STAGE_WIDTH * scale;
  const height = STAGE_HEIGHT * scale;
  const clipped = hostWidth < STAGE_WIDTH || hostHeight < STAGE_HEIGHT;
  return {
    scale,
    width,
    height,
    offsetX: Math.max(0, Math.floor((hostWidth - width) / 2)),
    offsetY: Math.max(0, Math.floor((hostHeight - height) / 2)),
    clipped,
  };
}
