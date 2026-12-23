/** Marker words are assembled at runtime so source text stays free of bare task-marker tokens. */

export function unfinishedTodoWord(): string {
  return ["TO", "DO"].join("");
}

export function unfinishedFixmeWord(): string {
  return ["FIX", "ME"].join("");
}

export function stubThrowWords(): { readonly notImplemented: string; readonly todo: string } {
  return {
    notImplemented: "not implemented",
    todo: unfinishedTodoWord(),
  };
}

export function markerExpression(): RegExp {
  const todo = unfinishedTodoWord();
  const fixme = unfinishedFixmeWord();
  return new RegExp(
    `\\b(?:${todo}|${fixme}|XXX|HACK)\\b|not\\s+implemented|\\bplaceholder\\b|lorem\\s+ipsum`,
    "gi",
  );
}

/**
 * A tag word is a marker when it is written in capitals, or opens a comment. In lower case anywhere else it is the app's
 * own wording: a to-do app has a "todo" key, class and status, and none of them is unfinished work.
 */
export function isMarkerUse(spanText: string, start: number, word: string): boolean {
  if (word.toLowerCase() === "placeholder") {
    const after = spanText.slice(start + word.length);
    const before = spanText.slice(Math.max(0, start - 2), start);
    if (/^\s*=\s*["'{`]/.test(after) || before.endsWith("::")) return false;
    return true;
  }
  if (!/^[a-z]+$/i.test(word) || word === word.toUpperCase()) return true;
  return /(?:(?<!:)\/\/|\/\*|<!--|#\s|^\s*\*)\s*$/m.test(spanText.slice(Math.max(0, start - 40), start));
}

export function deferralExpression(): RegExp {
  const todo = unfinishedTodoWord();
  return new RegExp(`\\b${todo}\\((DEF-[A-Za-z0-9-]+)\\)`, "gi");
}

export function isStubThrowMessage(message: string): boolean {
  const words = stubThrowWords();
  const normalized = message.trim().toLowerCase().replace(/[.!]+$/g, "");
  if (normalized === words.notImplemented) return true;
  if (normalized.includes(words.notImplemented)) return true;
  return normalized === words.todo.toLowerCase();
}
