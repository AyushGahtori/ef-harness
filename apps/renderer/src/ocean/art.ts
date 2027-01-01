/**
 * The Reef's own sprites, turned into SVG paths for the ordinary pages. Nothing is drawn here: every pixel comes
 * from swarm/reef/atlas, so there is one copy of the art.
 */
import { C, PALETTE_HEX, TRANSPARENT } from "../swarm/reef/palette.js";
import { rasterizeText } from "../swarm/reef/atlas/font.js";
import { accessory, octlingBody, type AccessoryKey } from "../swarm/reef/atlas/octling.js";
import { kelpFrame, signFrame, type SignName } from "../swarm/reef/atlas/props.js";
import { Raster } from "../swarm/reef/atlas/raster.js";
import { sceneryRaster } from "../swarm/reef/atlas/scenery.js";

export type CreatureMood = "asleep" | "awake" | "happy" | "sad" | "waving";

export interface PixelPath {
  readonly fill: string;
  readonly d: string;
}

export interface PixelArt {
  readonly width: number;
  readonly height: number;
  readonly paths: readonly PixelPath[];
}

/** One path per colour, made of one-pixel-high runs. */
export function rasterArt(raster: Raster): PixelArt {
  const runs = new Map<number, string>();
  for (let y = 0; y < raster.height; y += 1) {
    for (let x = 0; x < raster.width; ) {
      const color = raster.get(x, y);
      let end = x + 1;
      while (end < raster.width && raster.get(end, y) === color) end += 1;
      if (color !== TRANSPARENT) {
        runs.set(color, `${runs.get(color) ?? ""}M${String(x)} ${String(y)}h${String(end - x)}v1h-${String(end - x)}z`);
      }
      x = end;
    }
  }
  return {
    width: raster.width,
    height: raster.height,
    paths: [...runs].map(([color, d]) => ({ fill: PALETTE_HEX[color] ?? "#000000", d })),
  };
}

const cache = new Map<string, PixelArt>();
function cached(key: string, draw: () => Raster): PixelArt {
  let art = cache.get(key);
  if (!art) {
    art = rasterArt(draw());
    cache.set(key, art);
  }
  return art;
}

export const CREATURE_PX = { w: 36, h: 38 } as const;

/** A worker octopus as the Reef draws it: 32 x 32 body with room above for its hat. */
export function creatureArt(mood: CreatureMood, hue: number, hat?: AccessoryKey): PixelArt {
  return cached(`creature|${mood}|${String(hue)}|${hat ?? ""}`, () => {
    const r = new Raster(CREATURE_PX.w, CREATURE_PX.h);
    const body =
      mood === "asleep"
        ? octlingBody(hue, "sleep", 0)
        : mood === "awake"
          ? octlingBody(hue, "idle", 1, "r")
          : mood === "happy"
            ? octlingBody(hue, "happy", 0)
            : mood === "sad"
              ? octlingBody(hue, "error", 0)
              : octlingBody(hue, "wave", 1);
    r.blit(body, 2, 5);
    if (hat) r.blit(accessory(hat), 9, 1);
    return r;
  });
}

/** The desk sign for a state: the same shape and colour as in the Reef. */
export function signArt(name: SignName): PixelArt {
  return cached(`sign|${name}`, () => signFrame(name));
}

/** "z Z" in the Reef's bitmap letters. */
export function snoreArt(): PixelArt {
  return cached("snore", () => {
    const small = rasterizeText("z", C.water);
    const big = rasterizeText("Z", C.water);
    const r = new Raster(small.width + big.width + 2, big.height + 3);
    r.blit(small, 0, 3);
    r.blit(big, small.width + 2, 0);
    return r;
  });
}

export function kelpArt(layer: number, frame: number): PixelArt {
  return cached(`kelp|${String(layer)}|${String(frame)}`, () => kelpFrame(layer, frame));
}

/* The sea floor: the Reef's ground as a strip that repeats, and its two rocky corners laid over the ends. */
const SCENE_W = 240;
const SCENE_H = 48;
export const FLOOR_ROWS = 24;
const CORNER_W = 48;
const MIDDLE_FROM = 60;
const MIDDLE_W = 120;

function crop(source: Raster, from: number, width: number): Raster {
  const out = new Raster(width, FLOOR_ROWS);
  for (let y = 0; y < FLOOR_ROWS; y += 1) {
    for (let x = 0; x < width; x += 1) out.set(x, y, source.get(from + x, SCENE_H - FLOOR_ROWS + y));
  }
  return out;
}

export type FloorPiece = "left" | "right" | "middle";

export function floorArt(piece: FloorPiece): PixelArt {
  return cached(`floor|${piece}`, () => {
    if (piece !== "middle") {
      const corners = sceneryRaster(SCENE_W, SCENE_H, undefined, "corners");
      return crop(corners, piece === "left" ? 0 : SCENE_W - CORNER_W, CORNER_W);
    }
    // Followed by its own mirror image, so the repeat has no seam.
    const half = crop(sceneryRaster(SCENE_W, SCENE_H, undefined, "ground"), MIDDLE_FROM, MIDDLE_W);
    const tile = new Raster(MIDDLE_W * 2, FLOOR_ROWS);
    tile.blit(half, 0, 0);
    for (let y = 0; y < FLOOR_ROWS; y += 1) {
      for (let x = 0; x < MIDDLE_W; x += 1) tile.set(MIDDLE_W * 2 - 1 - x, y, half.get(x, y));
    }
    return tile;
  });
}
