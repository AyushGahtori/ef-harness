/**
 * A procedurally drawn pixel octopus on an 8-column grid. Pure data, so tests can check it without a DOM.
 * The tentacle pattern is chosen from the worker's id, so two workers with the same hue still look different.
 * Cell kinds: "body" uses the worker's hue, "eye" is the dark eye, "crown" is the coordinator's crown.
 */

export type OctopusVariant = "octopus" | "head";

export type OctopusCellKind = "body" | "eye" | "crown";

export interface OctopusCell {
  readonly x: number;
  readonly y: number;
  readonly kind: OctopusCellKind;
}

export interface OctopusSprite {
  readonly width: number;
  readonly height: number;
  readonly cells: readonly OctopusCell[];
}

const COLUMNS = 8;

/** 1 = body, 2 = eye. Rows 0-5 are the head, rows 6-7 the tentacles. */
const HEAD_ROWS: readonly string[] = ["..1111..", ".111111.", "11211211", "11111111", "11111111", ".111111."];

const TENTACLES: readonly (readonly [string, string])[] = [
  ["1.1..1.1", "1......1"],
  ["1..1.1.1", ".1....1."],
];

const CROWN_ROW = "..3.3.3.";

/** A stable 32-bit hash of a worker id (FNV-1a). Used only to pick a tentacle pattern. */
export function hashId(id: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < id.length; index += 1) {
    hash ^= id.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

export function octopusSprite(seed: string, variant: OctopusVariant = "octopus"): OctopusSprite {
  const pattern = TENTACLES[hashId(seed) % TENTACLES.length] ?? TENTACLES[0];
  const rows: string[] = [...HEAD_ROWS, pattern?.[0] ?? "1.1..1.1", pattern?.[1] ?? "1......1"];
  const offset = variant === "head" ? 1 : 0;
  const cells: OctopusCell[] = [];
  if (variant === "head") {
    for (let x = 0; x < COLUMNS; x += 1) {
      if (CROWN_ROW.charAt(x) === "3") cells.push({ x, y: 0, kind: "crown" });
    }
  }
  rows.forEach((row, y) => {
    for (let x = 0; x < COLUMNS; x += 1) {
      const char = row.charAt(x);
      if (char === "1") cells.push({ x, y: y + offset, kind: "body" });
      else if (char === "2") cells.push({ x, y: y + offset, kind: "eye" });
    }
  });
  return { width: COLUMNS, height: rows.length + offset, cells };
}

/** The 10 worker hue slots (spec §3.5). Slots are stable per worker id, so a hue never changes mid-run. */
export const HUE_PALETTE: readonly string[] = [
  "#2bb3a3",
  "#4a72d8",
  "#f0735a",
  "#7fdcb4",
  "#9b7cf0",
  "#e0b44c",
  "#e0619a",
  "#a3d957",
  "#5bc0eb",
  "#f2b38c",
];

export function hueFor(slot: number): string {
  const size = HUE_PALETTE.length;
  const index = ((Math.trunc(slot) % size) + size) % size;
  return HUE_PALETTE[index] ?? HUE_PALETTE[0] ?? "#2bb3a3";
}

export const OCTOPUS_EYE = "#0b0b0c";
export const OCTOPUS_CROWN = "#e0b44c";
