/**
 * A snapshot is one channel 0 reply and must fit the frame cap. fitSectionsToBudget trims it until it does: it halves the
 * largest array (keeping the newest entries) and repeats, and reports each trim so the log names the section that grew.
 * Values are replaced, never mutated, so a shared array or object is never changed.
 */

export interface FrameFitTrim {
  readonly section: string;
  readonly field: string | null;
  readonly before: number;
  readonly after: number;
  readonly bytesBefore: number;
}

export interface FrameFitResult {
  readonly fits: boolean;
  readonly bytes: number;
  readonly trims: readonly FrameFitTrim[];
}

const MAX_ROUNDS = 64;

export function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value) ?? "null", "utf8");
}

interface LargestArray {
  readonly section: string;
  readonly field: string | null;
  readonly array: readonly unknown[];
}

/** The largest array among the sections (a top-level array, or an array one level down in an object section). */
function largestArray(sections: Record<string, unknown>, sizeOf: (value: unknown) => number): LargestArray | null {
  let best: LargestArray | null = null;
  let bestBytes = -1;
  const consider = (candidate: LargestArray): void => {
    if (candidate.array.length < 2) return;
    const bytes = sizeOf(candidate.array);
    if (bytes > bestBytes) {
      best = candidate;
      bestBytes = bytes;
    }
  };
  for (const [section, value] of Object.entries(sections)) {
    if (Array.isArray(value)) {
      consider({ section, field: null, array: value });
    } else if (value !== null && typeof value === "object") {
      for (const [field, inner] of Object.entries(value)) {
        if (Array.isArray(inner)) consider({ section, field, array: inner });
      }
    }
  }
  return best;
}

/**
 * Trims `sections` in place (its top-level values are replaced) until `sizeOf(sections)` is at most `budgetBytes`. Stops
 * early, with fits=false, when nothing left to trim is an array (the overflow is not in a list).
 */
export function fitSectionsToBudget(
  sections: Record<string, unknown>,
  budgetBytes: number,
  sizeOf: (value: unknown) => number = jsonBytes,
): FrameFitResult {
  const trims: FrameFitTrim[] = [];
  let bytes = sizeOf(sections);
  for (let round = 0; round < MAX_ROUNDS && bytes > budgetBytes; round += 1) {
    const target = largestArray(sections, sizeOf);
    if (target === null) break;
    const keep = Math.floor(target.array.length / 2);
    const trimmed = target.array.slice(target.array.length - keep);
    if (target.field === null) {
      sections[target.section] = trimmed;
    } else {
      sections[target.section] = { ...(sections[target.section] as Record<string, unknown>), [target.field]: trimmed };
    }
    trims.push({
      section: target.section,
      field: target.field,
      before: target.array.length,
      after: keep,
      bytesBefore: bytes,
    });
    bytes = sizeOf(sections);
  }
  return { fits: bytes <= budgetBytes, bytes, trims };
}
