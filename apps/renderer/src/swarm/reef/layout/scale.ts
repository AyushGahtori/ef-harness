/**
 * How the Reef fills its host. A pixel scale is chosen first, then the logical stage is as wide and as tall as the host
 * divided by that scale, so there are no letterbox margins at any size. The scale is a whole number of DEVICE pixels per
 * logical pixel, so the art stays crisp at fractional device pixel ratios such as 1.25 and 1.5. The canvas holds one
 * backing pixel per logical pixel and is scaled up by the browser with nearest-neighbour sampling.
 */
import { DESK_ART_H, createLayout, gridFor, type StageLayout } from "./geometry.js";

/** The default stage size, used where no host has been measured. */
export const STAGE_WIDTH = 480;
export const STAGE_HEIGHT = 270;
/** Upper bound on the CSS pixel scale, so a very large window gets more room rather than giant pixels. */
export const MAX_STAGE_SCALE = 5;

/** How much text a desk has room for. */
export type LabelDensity = "full" | "roomy" | "compact" | "mini";

/** Label heights in CSS pixels, per density. Text is never smaller than 12 px; a smaller stage shows less of it. */
export const LABEL_CSS_HEIGHT: Readonly<Record<LabelDensity, number>> = { roomy: 74, full: 54, compact: 38, mini: 22 };
const COORDINATOR_CSS_HEIGHT: Readonly<Record<LabelDensity, number>> = { roomy: 74, full: 56, compact: 40, mini: 22 };
const LABEL_MAX_CSS_WIDTH = 250;
const LARGE_CELL_CSS_W = 340;
const LARGE_TEXT_FACTOR = 1.2;
/** A desk's art is at most this wide, in logical pixels, with its margin. */
const DESK_CELL_MIN_W = 62;

export interface StageFit {
  /** Whole device pixels per logical pixel. */
  readonly devicePerLogical: number;
  /** CSS pixels per logical pixel. */
  readonly scale: number;
  /** Logical (and canvas backing) size. Rounded up, so the stage covers the host; at most one logical pixel is clipped. */
  readonly width: number;
  readonly height: number;
  /** The canvas's CSS size. */
  readonly cssWidth: number;
  readonly cssHeight: number;
  readonly density: LabelDensity;
  /** A big stage: its text is set larger. */
  readonly large: boolean;
  readonly layout: StageLayout;
}

export class StageScaleError extends Error {
  readonly code = "REEF_STAGE_SCALE" as const;

  constructor(message: string) {
    super(message);
    this.name = "StageScaleError";
  }
}

export function densityFor(cellHeightCss: number): LabelDensity {
  if (cellHeightCss >= 200) return "roomy";
  if (cellHeightCss >= 128) return "full";
  if (cellHeightCss >= 84) return "compact";
  return "mini";
}

export function computeStageFit(hostWidth: number, hostHeight: number, devicePixelRatio = 1): StageFit {
  if (!Number.isFinite(hostWidth) || !Number.isFinite(hostHeight) || hostWidth < 0 || hostHeight < 0) {
    throw new StageScaleError(`host size must be finite and non-negative, got ${String(hostWidth)} x ${String(hostHeight)}`);
  }
  if (!Number.isFinite(devicePixelRatio) || devicePixelRatio <= 0) {
    throw new StageScaleError(`devicePixelRatio must be positive, got ${String(devicePixelRatio)}`);
  }
  const cssW = Math.max(1, hostWidth);
  const cssH = Math.max(1, hostHeight);
  const { cols, rows } = gridFor(cssW, cssH);
  const cellW = cssW / cols;
  const cellH = cssH / rows;
  const density = densityFor(cellH);
  const wanted = Math.min((cellH - LABEL_CSS_HEIGHT[density] - 4) / DESK_ART_H, cellW / DESK_CELL_MIN_W, MAX_STAGE_SCALE);
  const devicePerLogical = Math.max(1, Math.floor(wanted * devicePixelRatio + 1e-6));
  const scale = devicePerLogical / devicePixelRatio;
  const width = Math.max(1, Math.ceil((cssW * devicePixelRatio) / devicePerLogical - 1e-6));
  const height = Math.max(1, Math.ceil((cssH * devicePixelRatio) / devicePerLogical - 1e-6));
  const large = density === "roomy" && cellW >= LARGE_CELL_CSS_W;
  const grow = large ? LARGE_TEXT_FACTOR : 1;
  const layout = createLayout(width, height, {
    labelHeight: (LABEL_CSS_HEIGHT[density] * grow) / scale,
    coordinatorLabelHeight: (COORDINATOR_CSS_HEIGHT[density] * grow) / scale,
    labelMaxWidth: (LABEL_MAX_CSS_WIDTH * grow) / scale,
    gap: 4 / scale,
  });
  return { devicePerLogical, scale, width, height, cssWidth: width * scale, cssHeight: height * scale, density, large, layout };
}
