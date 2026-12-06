import { canonicalizeJson } from "@ef-harness/shared-contracts";

/** Deterministic serialization for prompt inputs: sorted keys, normalized numbers (RFC 8785). */
export function serializeForPrompt(value: unknown): string {
  return canonicalizeJson(value);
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

/** Throws when text that must stay byte-stable (a cache prefix) contains time-varying content. */
export function assertNoVolatileText(text: string, where: string): void {
  for (const { name, pattern } of VOLATILE_PATTERNS) {
    if (pattern.test(text)) {
      throw new Error(`Volatile text (${name}) in stable prompt part: ${where}`);
    }
  }
}
