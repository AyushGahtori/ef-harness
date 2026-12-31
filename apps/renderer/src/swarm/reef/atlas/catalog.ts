/**
 * The atlas catalogue (spec §7, §10): stable keys for every sprite the scene draws, and the generator behind each one.
 * Actors ask the registry for a key and never draw inline. Swapping in Aseprite PNGs later means replacing the
 * generator for a key, with no change to layout or timing.
 */
import type { Mood } from "../../mood/moodEngine.js";
import { C, HUE_SLOTS } from "../palette.js";
import { MOODS, faceLayer, headBody } from "./faces.js";
import { FX_FRAMES, FX_NAMES, fxRaster, fxVariants, type FxName } from "./fx.js";
import { ACCESSORY_KEYS, POSE_FRAMES, accessory, octlingBody, type AccessoryKey, type EyeLook, type WorkerPose } from "./octling.js";
import {
  ARC_FRAMES,
  BUBBLE_SLICE,
  CONFETTI_COLORS,
  ENVELOPE_FOLD_STAGES,
  ENVELOPE_OPEN_STAGES,
  FILLER_GLYPHS,
  INK_PUFF_FRAMES,
  KELP_FRAMES,
  KELP_LAYERS,
  PAD_FRAMES,
  SCREEN_ANIMS,
  SCREEN_FRAMES,
  SPARKLE_FRAMES,
  WATER_WAVE_FRAMES,
  GLOW_SPOTS,
  SIGN_NAMES,
  arcFrame,
  bellFrame,
  benchFrame,
  bubbleFrame,
  bubbleTail,
  bottleBack,
  bottleFront,
  confettiChip,
  deskFront,
  deskGlow,
  envelopeFold,
  envelopeOpen,
  glowRing,
  glyphSprite,
  iconFrame,
  inkPuffFrame,
  kelpFrame,
  orbFrame,
  padFrame,
  paperStack,
  sparkleFrame,
  planktonFrame,
  signFrame,
  sweatDrop,
  tableBody,
  waterFrame,
  type BubbleVariant,
  type GlowSpot,
  type IconKey,
  type ScreenState,
  type SignName,
} from "./props.js";
import type { Raster } from "./raster.js";

export class AtlasError extends Error {
  readonly code = "REEF_ATLAS" as const;

  constructor(message: string) {
    super(message);
    this.name = "AtlasError";
  }
}

/** Glow colours for the bottle, matched to the Head mood (spec §3.4). */
export type GlowName = "blue" | "gold" | "red" | "dim";
export const GLOW_NAMES: readonly GlowName[] = ["blue", "gold", "red", "dim"];

const GLOW_COLOR: Readonly<Record<GlowName, number>> = {
  blue: C.water,
  gold: C.gold,
  red: C.red,
  dim: C.kelp,
};

export const ATLAS = {
  deskFront: (): string => "desk|front",
  sign: (name: SignName): string => `desk|sign|${name}`,
  deskGlow: (spot: GlowSpot): string => `desk|glow|${spot}`,
  kelp: (layer: number, frame: number): string => `kelp|${String(layer)}|${String(frame)}`,
  head: (breath: 0 | 1 = 0): string => (breath === 0 ? "head|body" : "head|body|1"),
  plankton: (variant: 0 | 1): string => `plankton|${String(variant)}`,
  face: (mood: Mood, blink: boolean): string => `face|${mood}|${blink ? "b" : "o"}`,
  octling: (hueSlot: number, pose: WorkerPose, frame: number, look: EyeLook = ""): string =>
    `octling|${String(hueSlot)}|${pose}|${String(frame)}${look === "" ? "" : `|${look}`}`,
  fx: (name: FxName, variant = 0, frame = 0): string => `fx|${name}|${String(variant)}|${String(frame)}`,
  accessory: (key: AccessoryKey): string => `accessory|${key}`,
  bench: (hueSlot: number, screen: ScreenState, frame: number): string =>
    `bench|${String(hueSlot)}|${screen}|${String(frame)}`,
  bottleBack: (): string => "bottle|back",
  bottleFront: (): string => "bottle|front",
  water: (wave: number): string => `water|${String(wave)}`,
  arc: (frame: number, glow: GlowName): string => `arc|${String(frame)}|${glow}`,
  glow: (glow: GlowName): string => `glow|${glow}`,
  table: (): string => "table|body",
  paper: (): string => "table|paper",
  pad: (frame: number): string => `table|pad|${String(frame)}`,
  bell: (ringing: boolean): string => `table|bell|${ringing ? "1" : "0"}`,
  envFold: (stage: number): string => `env|fold|${String(stage)}`,
  envOpen: (stage: number): string => `env|open|${String(stage)}`,
  orb: (): string => "orb",
  sparkle: (frame: number): string => `sparkle|${String(frame)}`,
  ink: (frame: number): string => `ink|${String(frame)}`,
  sweat: (): string => "sweat",
  icon: (key: IconKey): string => `icon|${key}`,
  bubble: (variant: BubbleVariant): string => `bubble|${variant}`,
  tail: (variant: BubbleVariant): string => `tail|${variant}`,
  glyph: (ch: string, color: number): string => `glyph|${ch}|${String(color)}`,
  confetti: (color: number): string => `confetti|${String(color)}`,
} as const;

function parseInt10(value: string, key: string): number {
  const n = Number.parseInt(value, 10);
  if (!Number.isInteger(n)) throw new AtlasError(`atlas key "${key}" has a non-integer part "${value}"`);
  return n;
}

const SCREEN_STATES: readonly ScreenState[] = ["off", ...SCREEN_ANIMS];
const POSES = Object.keys(POSE_FRAMES) as WorkerPose[];
const MOOD_SET = new Set<string>(MOODS);

/** Builds the raster for an atlas key. Throws AtlasError for a key the catalogue does not know. */
export function rasterFor(key: string): Raster {
  const parts = key.split("|");
  const name = parts[0];
  switch (name) {
    case "desk": {
      if (parts[1] === "front") return deskFront();
      if (parts[1] === "sign" && SIGN_NAMES.includes(parts[2] as SignName)) return signFrame(parts[2] as SignName);
      if (parts[1] === "glow" && GLOW_SPOTS.includes(parts[2] as GlowSpot)) return deskGlow(parts[2] as GlowSpot);
      throw new AtlasError(`unknown desk key "${key}"`);
    }
    case "kelp":
      return kelpFrame(parseInt10(parts[1] ?? "", key), parseInt10(parts[2] ?? "", key));
    case "head":
      return headBody(parts[2] === "1" ? 1 : 0);
    case "plankton":
      return planktonFrame(parts[1] === "1" ? 1 : 0);
    case "face": {
      const mood = parts[1] ?? "";
      if (!MOOD_SET.has(mood)) throw new AtlasError(`unknown mood in "${key}"`);
      return faceLayer(mood as Mood, parts[2] === "b");
    }
    case "octling": {
      const pose = parts[2] ?? "";
      if (!POSES.includes(pose as WorkerPose)) throw new AtlasError(`unknown pose in "${key}"`);
      const look = parts[4] ?? "";
      if (look !== "" && look !== "l" && look !== "r" && look !== "b") throw new AtlasError(`unknown eye look in "${key}"`);
      return octlingBody(parseInt10(parts[1] ?? "", key), pose as WorkerPose, parseInt10(parts[3] ?? "", key), look);
    }
    case "fx": {
      const fx = parts[1] as FxName;
      if (!FX_NAMES.includes(fx)) throw new AtlasError(`unknown effect in "${key}"`);
      return fxRaster(fx, parseInt10(parts[2] ?? "", key), parseInt10(parts[3] ?? "", key));
    }
    case "accessory": {
      const acc = parts[1] ?? "";
      if (!ACCESSORY_KEYS.includes(acc as AccessoryKey)) throw new AtlasError(`unknown accessory in "${key}"`);
      return accessory(acc as AccessoryKey);
    }
    case "bench": {
      const screen = parts[2] ?? "";
      if (!SCREEN_STATES.includes(screen as ScreenState)) throw new AtlasError(`unknown screen in "${key}"`);
      return benchFrame(parseInt10(parts[1] ?? "", key), screen as ScreenState, parseInt10(parts[3] ?? "", key));
    }
    case "bottle":
      return parts[1] === "back" ? bottleBack() : bottleFront();
    case "water":
      return waterFrame(parseInt10(parts[1] ?? "", key));
    case "arc": {
      const glow = parts[2] ?? "";
      if (!GLOW_NAMES.includes(glow as GlowName)) throw new AtlasError(`unknown glow in "${key}"`);
      return arcFrame(parseInt10(parts[1] ?? "", key), GLOW_COLOR[glow as GlowName]);
    }
    case "glow": {
      const glow = parts[1] ?? "";
      if (!GLOW_NAMES.includes(glow as GlowName)) throw new AtlasError(`unknown glow in "${key}"`);
      return glowRing(GLOW_COLOR[glow as GlowName]);
    }
    case "table":
      if (parts[1] === "body") return tableBody();
      if (parts[1] === "paper") return paperStack();
      if (parts[1] === "pad") return padFrame(parseInt10(parts[2] ?? "", key));
      if (parts[1] === "bell") return bellFrame(parts[2] === "1");
      throw new AtlasError(`unknown table key "${key}"`);
    case "env":
      if (parts[1] === "fold") return envelopeFold(parseInt10(parts[2] ?? "", key));
      if (parts[1] === "open") return envelopeOpen(parseInt10(parts[2] ?? "", key));
      throw new AtlasError(`unknown envelope key "${key}"`);
    case "orb":
      return orbFrame();
    case "sparkle":
      return sparkleFrame(parseInt10(parts[1] ?? "", key));
    case "ink":
      return inkPuffFrame(parseInt10(parts[1] ?? "", key));
    case "sweat":
      return sweatDrop();
    case "icon": {
      const icon = parts[1] ?? "";
      if (!ICON_KEYS.includes(icon as IconKey)) throw new AtlasError(`unknown icon in "${key}"`);
      return iconFrame(icon as IconKey);
    }
    case "bubble":
      return bubbleFrame(variantOf(parts[1] ?? "", key));
    case "tail":
      return bubbleTail(variantOf(parts[1] ?? "", key));
    case "glyph":
      return glyphSprite(parts[1] ?? "", parseInt10(parts[2] ?? "", key));
    case "confetti":
      return confettiChip(parseInt10(parts[1] ?? "", key));
    default:
      throw new AtlasError(`unknown atlas key "${key}"`);
  }
}

const ICON_KEYS: readonly IconKey[] = ["book", "keyboard", "pencil", "flask", "gear", "magnifier", "question", "check", "bang", "sparkle"];

function variantOf(value: string, key: string): BubbleVariant {
  if (value === "cream" || value === "alert") return value;
  throw new AtlasError(`unknown bubble variant in "${key}"`);
}

/**
 * Every key the scene can ask for. Used to pre-warm the registry, and by tests to prove that every key builds and
 * that the catalogue has no gaps (for example a missing accessory or a bench frame).
 */
export function atlasManifest(): string[] {
  const keys: string[] = [ATLAS.deskFront(), ...SIGN_NAMES.map(ATLAS.sign), ...GLOW_SPOTS.map(ATLAS.deskGlow), ATLAS.head(0), ATLAS.head(1), ATLAS.plankton(0), ATLAS.plankton(1), ATLAS.bottleBack(), ATLAS.bottleFront(), ATLAS.table(), ATLAS.paper(), ATLAS.orb()];
  for (let layer = 0; layer < KELP_LAYERS; layer += 1) {
    for (let frame = 0; frame < KELP_FRAMES; frame += 1) keys.push(ATLAS.kelp(layer, frame));
  }
  for (const mood of MOODS) {
    keys.push(ATLAS.face(mood, false), ATLAS.face(mood, true));
  }
  for (let hue = 0; hue < HUE_SLOTS; hue += 1) {
    for (const pose of POSES) {
      for (let frame = 0; frame < POSE_FRAMES[pose]; frame += 1) keys.push(ATLAS.octling(hue, pose, frame));
    }
    for (const screen of SCREEN_STATES) {
      const frames = screen === "off" ? 1 : SCREEN_FRAMES;
      for (let frame = 0; frame < frames; frame += 1) keys.push(ATLAS.bench(hue, screen, frame));
    }
  }
  for (const key of ACCESSORY_KEYS) keys.push(ATLAS.accessory(key));
  for (let wave = 0; wave < WATER_WAVE_FRAMES; wave += 1) keys.push(ATLAS.water(wave));
  for (const glow of GLOW_NAMES) {
    keys.push(ATLAS.glow(glow));
    for (let frame = 0; frame < ARC_FRAMES; frame += 1) keys.push(ATLAS.arc(frame, glow));
  }
  for (let frame = 0; frame < PAD_FRAMES; frame += 1) keys.push(ATLAS.pad(frame));
  keys.push(ATLAS.bell(false), ATLAS.bell(true));
  for (let stage = 0; stage < ENVELOPE_FOLD_STAGES; stage += 1) keys.push(ATLAS.envFold(stage));
  for (let stage = 0; stage < ENVELOPE_OPEN_STAGES; stage += 1) keys.push(ATLAS.envOpen(stage));
  for (let frame = 0; frame < SPARKLE_FRAMES; frame += 1) keys.push(ATLAS.sparkle(frame));
  for (let frame = 0; frame < INK_PUFF_FRAMES; frame += 1) keys.push(ATLAS.ink(frame));
  keys.push(ATLAS.sweat());
  for (const name of FX_NAMES) {
    for (const variant of fxVariants(name)) {
      for (let frame = 0; frame < FX_FRAMES[name]; frame += 1) keys.push(ATLAS.fx(name, variant, frame));
    }
  }
  for (const icon of ICON_KEYS) keys.push(ATLAS.icon(icon));
  for (const variant of ["cream", "alert"] as const) keys.push(ATLAS.bubble(variant), ATLAS.tail(variant));
  for (const color of CONFETTI_COLORS) keys.push(ATLAS.confetti(color));
  for (const ch of FILLER_GLYPHS) keys.push(ATLAS.glyph(ch, C.foam));
  return keys;
}

/** Nine-slice border, shared with the bubble renderer. */
export const NINE_SLICE_BORDER = BUBBLE_SLICE;
