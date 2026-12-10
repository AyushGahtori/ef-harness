/**
 * Prose with no ids in it. A stored, model-written sentence can still say "through contract:x on entity:y";
 * the ids are cited under Sources instead, so the phrase goes and any bare id reads as words.
 * Ids stay only in tables, code spans, code blocks and Sources (scorecard check 10).
 */
export function proseText(text: string): string {
  // An id body: word characters, dashes and slashes, dots only between them (so a sentence's final dot stays).
  const id = String.raw`(?:contract|entity|flow|endpoint):[A-Za-z0-9_/-]+(?:\.[A-Za-z0-9_/-]+)*`;
  return text
    .replace(new RegExp(String.raw` (?:through|on|via|with) ${id}`, "g"), "")
    .replace(new RegExp(String.raw`\s*\(${id}[^)]*\)`, "g"), "")
    .replace(new RegExp(String.raw`\b(?:contract|entity|flow|endpoint):([A-Za-z0-9_/-]+(?:\.[A-Za-z0-9_/-]+)*)`, "g"), (_match, bare: string) => bare.replace(/[-_]/g, " "))
    .replace(/\s+([.,;:])/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}
