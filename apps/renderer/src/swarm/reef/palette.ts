/**
 * The Reef's one locked 32-colour palette (spec §3.1, §10). Every sprite is authored in palette indices, so a hue
 * change is a palette swap and never a re-authored sprite. Nothing outside this module may introduce a colour.
 *
 * Layout: 20 entries are the 10 worker hues (base + shadow each), 12 are the deep-sea, bubble, and accent colours.
 */

export const PALETTE_SIZE = 32;
/** Sentinel palette index for a transparent pixel. Real indices are 0..31. */
export const TRANSPARENT = 255;

export const PALETTE_HEX: readonly string[] = [
  // Worker hues: base then shadow. Slot order matches WorkerInfo.hueSlot (0..9).
  "#2ec4b6", // 0  teal base
  "#1d8a80", // 1  teal shadow
  "#3366ff", // 2  cobalt base
  "#22479e", // 3  cobalt shadow
  "#ff6f61", // 4  coral base
  "#c4523f", // 5  coral shadow
  "#8fe3b1", // 6  mint base
  "#4fae7f", // 7  mint shadow
  "#9b7bff", // 8  violet base
  "#6a4fc4", // 9  violet shadow
  "#ffb62e", // 10 amber base
  "#c98712", // 11 amber shadow
  "#ff6ba8", // 12 rose base
  "#c2407d", // 13 rose shadow
  "#b7e35a", // 14 lime base
  "#7fa83a", // 15 lime shadow
  "#6ac8ff", // 16 sky base
  "#3d8fc4", // 17 sky shadow
  "#ffc39a", // 18 peach base
  "#d4875e", // 19 peach shadow
  // Deep sea, bubble, and accent colours.
  "#06121f", // 20 outline ink
  "#1b1b22", // 21 text ink
  "#f4f1ea", // 22 bubble cream
  "#e8f1f5", // 23 foam highlight
  "#0b1c2e", // 24 background top
  "#143250", // 25 background bottom
  "#236b66", // 26 kelp
  "#3f86ad", // 27 water / bottle / Head body
  "#ffd23f", // 28 gold glow (celebration)
  "#ff4d4d", // 29 red (angry, errors)
  "#7cc36b", // 30 green (done tick)
  "#c2946c", // 31 driftwood (table and desk tops)
];

if (PALETTE_HEX.length !== PALETTE_SIZE) {
  throw new Error(`reef palette must hold exactly ${PALETTE_SIZE} colours, found ${PALETTE_HEX.length}`);
}

/** Named palette indices. Art code refers to these names, never to raw numbers. */
export const C = {
  outline: 20,
  ink: 21,
  cream: 22,
  foam: 23,
  bgTop: 24,
  bgBottom: 25,
  kelp: 26,
  water: 27,
  gold: 28,
  red: 29,
  green: 30,
  driftwood: 31,
} as const;

export const HUE_SLOTS = 10;
export const HUE_NAMES: readonly string[] = [
  "teal",
  "cobalt",
  "coral",
  "mint",
  "violet",
  "amber",
  "rose",
  "lime",
  "sky",
  "peach",
];

export interface HueRamp {
  readonly base: number;
  readonly shade: number;
}

/** Base and shadow palette indices for each worker hue slot. */
export const HUE_RAMPS: readonly HueRamp[] = HUE_NAMES.map((_, slot) => ({ base: slot * 2, shade: slot * 2 + 1 }));

/** Clamps a hue slot into range. Out-of-range slots wrap so a bad id never throws in the renderer. */
export function hueRamp(hueSlot: number): HueRamp {
  const safe = Number.isInteger(hueSlot) ? ((hueSlot % HUE_SLOTS) + HUE_SLOTS) % HUE_SLOTS : 0;
  const ramp = HUE_RAMPS[safe];
  if (ramp === undefined) throw new Error("unreachable: hue slot is always in range");
  return ramp;
}

/** Parses `#rrggbb` into 0..255 channels. Used to build RGBA rasters. */
export function paletteRgb(index: number): readonly [number, number, number] {
  const hex = PALETTE_HEX[index];
  if (hex === undefined) throw new RangeError(`palette index ${String(index)} is outside 0..${String(PALETTE_SIZE - 1)}`);
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}
