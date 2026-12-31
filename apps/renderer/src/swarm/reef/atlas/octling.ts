/**
 * Worker octopi, "Octlings" (spec §3.5, §10): 32 x 32 bodies in a hue slot, with a 16 x 16 role accessory. Bodies
 * are generated per (hue, pose, frame), so a hue change is a palette swap and an animation is a frame index.
 */
import type { WorkerRole } from "@ef-harness/shared-contracts";
import { C, TRANSPARENT, hueRamp } from "../palette.js";
import { Raster } from "./raster.js";

export const OCTLING_PX = 32;
export const ACCESSORY_PX = 16;

export type WorkerPose = "idle" | "swim" | "work" | "happy" | "error" | "sleep" | "wave";

/** Frame counts per pose (spec §10: idle 4f, swim 6f, work 4f, happy 3f, error 3f, sleep 2f, wave 4f). */
export const POSE_FRAMES: Readonly<Record<WorkerPose, number>> = {
  idle: 4,
  swim: 6,
  work: 4,
  happy: 3,
  error: 3,
  sleep: 2,
  wave: 4,
};

/** Tentacle root x positions along the dome's lower rim. Four short strands keep the silhouette readable. */
const STRAND_X: readonly number[] = [8, 13, 18, 22];
const STRAND_Y = 20;
const STRAND_LEN = 8;

/** A tapering tentacle: three pixels thick at the root, two at the tip, with a lit left edge. */
function strand(r: Raster, rootX: number, phase: number, amp: number, base: number, shade: number, lift = 0): void {
  for (let i = 0; i < STRAND_LEN; i += 1) {
    const sway = Math.round(amp * Math.sin(i * 0.7 + phase) * (i / STRAND_LEN));
    const drift = Math.round((lift * i) / STRAND_LEN);
    const x = rootX + sway + drift;
    const w = i < 4 ? 3 : 2;
    r.fillRect(x, STRAND_Y + i, w, 1, shade);
    r.set(x, STRAND_Y + i, base);
  }
}

/** A big eye: white with an ink pupil, so the face reads at a small size. */
function openEye(r: Raster, x: number, pupil = 1): void {
  r.fillRect(x, 11, 4, 5, C.foam);
  r.fillRect(x + pupil, 12, 3, 4, C.ink);
  r.set(x + pupil, 12, C.foam);
}

/** Where the eyes are turned: ahead, left, right, or shut for a blink. */
export type EyeLook = "" | "l" | "r" | "b";

function eyesFor(r: Raster, pose: WorkerPose, frame: number, look: EyeLook): void {
  if (pose === "sleep") {
    r.hline(9, 13, 14 + (frame % 2), C.ink);
    r.hline(18, 22, 14 + (frame % 2), C.ink);
    return;
  }
  if (pose === "happy") {
    for (const x of [9, 18]) {
      r.line(x, 14, x + 2, 12, C.ink);
      r.line(x + 2, 12, x + 4, 14, C.ink);
    }
    return;
  }
  if (pose === "error") {
    for (const x of [9, 19]) {
      r.line(x, 11, x + 3, 14, C.ink);
      r.line(x + 3, 11, x, 14, C.ink);
    }
    return;
  }
  if (look === "b") {
    r.hline(9, 12, 14, C.ink);
    r.hline(19, 22, 14, C.ink);
    return;
  }
  const shift = look === "l" ? -1 : look === "r" ? 1 : 0;
  openEye(r, 9 + shift, look === "l" ? 0 : 1);
  openEye(r, 19 + shift, look === "l" ? 0 : 1);
}

/** A 32 x 32 Octling body for one hue, pose, and frame, lit from the top left. Pure and deterministic. */
export function octlingBody(hueSlot: number, pose: WorkerPose, frame: number, look: EyeLook = ""): Raster {
  const ramp = hueRamp(hueSlot);
  const f = Number.isInteger(frame) && frame >= 0 ? frame : 0;
  const r = new Raster(OCTLING_PX, OCTLING_PX);

  const phase = (f * Math.PI) / 2;
  STRAND_X.forEach((rootX, index) => {
    switch (pose) {
      case "idle":
        strand(r, rootX, phase + index, 1.2, ramp.base, ramp.shade);
        break;
      case "swim":
        strand(r, rootX, (f * Math.PI) / 3 + index * 0.9, 2.4, ramp.base, ramp.shade);
        break;
      case "work":
        // One strand lifts per frame, like tapping a keyboard.
        strand(r, rootX, index, 0.8, ramp.base, ramp.shade, index === f % STRAND_X.length ? -4 : 0);
        break;
      case "happy":
        strand(r, rootX, index * 0.6, 1, ramp.base, ramp.shade, index === 0 ? -3 : index === 3 ? 3 : 0);
        break;
      case "error":
        strand(r, rootX, f * 2 + index, 2.5, ramp.base, ramp.shade);
        break;
      case "sleep":
        strand(r, rootX, 0, 0, ramp.base, ramp.shade);
        break;
      case "wave":
        strand(r, rootX, index, 0.8, ramp.base, ramp.shade, index === 3 ? 4 + f : 0);
        break;
    }
  });

  r.fillEllipse(16, 13.5, 11, 10.5, ramp.shade);
  r.fillEllipse(15, 12.5, 10, 9.5, ramp.base);
  r.fillRect(9, 6, 3, 2, C.foam);
  r.set(8, 8, C.foam);

  eyesFor(r, pose, f, look);
  if (pose === "happy") {
    r.fillRect(14, 17, 4, 2, C.ink);
  } else if (pose === "error") {
    r.hline(13, 18, 18 + (f % 2), C.ink);
  } else {
    r.hline(15, 16, 18, C.ink);
  }
  return r.outlined(C.outline);
}

export const ROLE_ACCESSORY_KEYS: Readonly<Record<WorkerRole, AccessoryKey>> = {
  tester: "goggles",
  spec: "pencil",
  architect: "pencil",
  builder: "hardhat",
  discovery: "magnifier",
  planner: "scroll",
};

export type AccessoryKey = "goggles" | "pencil" | "hardhat" | "magnifier" | "scroll";

export const ACCESSORY_KEYS: readonly AccessoryKey[] = ["goggles", "pencil", "hardhat", "magnifier", "scroll"];

/** A 16 x 16 role accessory, drawn over the dome's top. */
export function accessory(key: AccessoryKey): Raster {
  const r = new Raster(ACCESSORY_PX, ACCESSORY_PX);
  switch (key) {
    case "goggles":
      r.fillEllipse(4, 7, 3, 3, C.ink);
      r.fillEllipse(4, 7, 2, 2, C.water);
      r.fillEllipse(11, 7, 3, 3, C.ink);
      r.fillEllipse(11, 7, 2, 2, C.water);
      r.set(7, 7, C.ink);
      r.set(8, 7, C.ink);
      r.set(3, 5, C.foam);
      r.set(10, 5, C.foam);
      break;
    case "pencil":
      for (let k = 0; k < 2; k += 1) r.line(2, 13 - k, 12, 3 - k, C.gold);
      r.set(2, 13, C.ink);
      r.set(1, 14, C.ink);
      r.set(13, 2, C.red);
      r.set(14, 2, C.red);
      break;
    case "hardhat":
      // Gold dome, then clip everything below the brim so only the crown shows.
      r.fillEllipse(8, 8, 7, 6, C.gold);
      r.fillRect(0, 10, 16, 6, TRANSPARENT);
      r.fillRect(0, 9, 16, 1, C.ink);
      r.hline(4, 11, 5, C.foam);
      break;
    case "magnifier":
      r.fillEllipse(8, 6, 5, 5, C.foam);
      r.fillEllipse(8, 6, 3, 3, C.water);
      r.line(11, 10, 14, 14, C.driftwood);
      r.line(12, 10, 15, 13, C.driftwood);
      break;
    case "scroll":
      r.fillRect(2, 4, 12, 7, C.cream);
      r.fillRect(0, 4, 2, 7, C.driftwood);
      r.fillRect(14, 4, 2, 7, C.driftwood);
      r.hline(4, 11, 6, C.ink);
      r.hline(4, 9, 8, C.ink);
      break;
  }
  return r.outlined(C.outline);
}
