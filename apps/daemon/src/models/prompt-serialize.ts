import { canonicalizeJson } from "@ef-harness/shared-contracts";

/** Deterministic serialization for prompt inputs: sorted keys, normalized numbers (RFC 8785). */
export function serializeForPrompt(value: unknown): string {
  return canonicalizeJson(value);
}

/**
 * The same text with these top-level keys first, in this order, and the others behind them. A provider's cache reuses a
 * prompt only up to the first difference, so what several calls share goes in front of what belongs to one call.
 */
export function serializeSharedFirst(value: Readonly<Record<string, unknown>>, order: readonly string[]): string {
  const given = (key: string): boolean => value[key] !== undefined;
  const keys = [...order.filter(given), ...Object.keys(value).filter((key) => given(key) && !order.includes(key)).sort()];
  return `{${keys.map((key) => `${JSON.stringify(key)}:${serializeForPrompt(value[key])}`).join(",")}}`;
}

/** Sorts by `id` with a fixed locale. Stable for equal ids. Returns a new array. */
export function sortById<T extends { readonly id: string }>(items: readonly T[]): T[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => a.item.id.localeCompare(b.item.id, "en") || a.index - b.index)
    .map((entry) => entry.item);
}

const VOLATILE_PATTERNS: ReadonlyArray<{ readonly name: string; readonly pattern: RegExp }> = [
  { name: "ISO timestamp", pattern: /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/ },
  { name: "13-digit epoch number", pattern: /(?<!\d)\d{13}(?!\d)/ },
  { name: "attempt counter", pattern: /\battempt\s+\d+/i },
  { name: "retry counter", pattern: /\bretry\s+\d+/i },
  { name: "reminder counter", pattern: /\breminder\s+\d+/i },
  { name: "elapsed time", pattern: /\brunning for\s+\d+\s+minutes/i },
];

export interface VolatileTextHit {
  /** The kind of time-varying content, e.g. "13-digit epoch number". */
  readonly name: string;
  /** The first 40 characters from the match. */
  readonly excerpt: string;
}

/** The first time-varying content in text that must stay byte-stable, or null when there is none. */
export function findVolatileText(text: string): VolatileTextHit | null {
  for (const { name, pattern } of VOLATILE_PATTERNS) {
    const match = pattern.exec(text);
    if (match !== null) return { name, excerpt: text.slice(match.index, match.index + 40) };
  }
  return null;
}

/** Throws when text that must stay byte-stable (a cache prefix) contains time-varying content. */
export function assertNoVolatileText(text: string, where: string): void {
  const hit = findVolatileText(text);
  if (hit !== null) {
    throw new Error(`Volatile text (${hit.name}) in stable prompt part: ${where}`);
  }
}
