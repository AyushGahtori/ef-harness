/**
 * The art of the desktop's opening screen. That screen lives in opencode/, which cannot import this app, so the Reef's
 * sprites are written into a small file there. Run `node apps/renderer/scripts/generate-splash-art.mjs` after the art
 * changes; tests/ocean fails while the file is out of date.
 */
import { creatureArt, floorArt, kelpArt, snoreArt } from "./art.js";

export const SPLASH_ART_FILE = "opencode/packages/desktop/src/renderer/startup/splash-art.ts";

/** The teal builder of the Reef. */
const TEAL = 0;

export function splashArtSource(): string {
  const art = {
    asleep: creatureArt("asleep", TEAL),
    awake: creatureArt("awake", TEAL),
    happy: creatureArt("happy", TEAL, "hardhat"),
    snore: snoreArt(),
    kelpLeft: kelpArt(0, 0),
    kelpRight: kelpArt(1, 2),
    floorLeft: floorArt("left"),
    floorMiddle: floorArt("middle"),
    floorRight: floorArt("right"),
  };
  const entries = Object.entries(art).map(([name, value]) => `  ${name}: ${JSON.stringify(value)},`);
  return [
    "// Generated from the Reef's art by apps/renderer/scripts/generate-splash-art.mjs. Do not edit by hand.",
    "export const SPLASH_ART = {",
    ...entries,
    "}",
    "",
  ].join("\n");
}
