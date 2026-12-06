import { createHash } from "node:crypto";

/** One versioned prompt text. Change the text, bump the version: the hash guard test enforces it. */
export interface PromptEntry {
  readonly id: string;
  readonly version: string;
  readonly text: string;
}

export function definePrompt(entry: PromptEntry): PromptEntry {
  return Object.freeze({ ...entry });
}

/** SHA-256 of the exact prompt text. */
export function promptTextHash(entry: Pick<PromptEntry, "text">): string {
  return createHash("sha256").update(entry.text).digest("hex");
}

/** `id@version`, the value stored per model turn and printed in receipts. */
export function promptVersionId(entry: Pick<PromptEntry, "id" | "version">): string {
  return `${entry.id}@${entry.version}`;
}

/** id -> { version, sha256 }, the shape of a committed `prompt-hashes.json`. */
export function promptHashTable(entries: readonly PromptEntry[]): Record<string, { version: string; sha256: string }> {
  const table: Record<string, { version: string; sha256: string }> = {};
  for (const entry of [...entries].sort((a, b) => a.id.localeCompare(b.id))) {
    if (table[entry.id] !== undefined) throw new Error(`duplicate prompt id ${entry.id}`);
    table[entry.id] = { version: entry.version, sha256: promptTextHash(entry) };
  }
  return table;
}
