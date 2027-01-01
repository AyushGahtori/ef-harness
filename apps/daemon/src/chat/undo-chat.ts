/**
 * "Undo" typed in chat: is it the last small fix, or something the person named? The model only says the message is an
 * undo; what is really taken back is decided here, and when both are possible EF asks.
 */
import { sqlAll } from "../execution/build-coordinator-support.js";
import { readLeftOut } from "../execution/held-tasks.js";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";
import type { Classification } from "./classify-message.js";
import { keptTitle, undoneAlready } from "./quick-change.js";

/** A whole message that names the small fix by itself: no model is needed to read it. */
const NAMES_FIX = /^(?:please )?(?:(?:undo|revert|take back|take out) )(?:the )?(?:(?:last|small|quick) ){1,2}(?:fix|change)(?: please)?\s*[.!]*$/i;
/** The answer to EF's own question, without a verb. */
const SHORT_ANSWER = /^(?:the )?(?:(?:last|small|quick) ){1,2}(?:fix|change)(?: please)?\s*[.!]*$/i;
const ASKED = '"undo the small fix"';
const SAYS_FIX = /\b(?:small|quick) (?:fix|change)\b/i;
const SAYS_LAST = /\b(?:last|latest|previous) (?:(?:small|quick) )?(?:fix|change)\b/i;
const SAYS_FEATURE = /\b(?:feature|request)\b/i;
/** Words that say "undo" or point at "that", and name nothing. A few other languages, for the bare phrases. */
const EMPTY_WORDS = new Set(
  ("undo undid revert reverse rollback roll back take taken taking get rid remove delete drop cancel forget never mind out off again " +
    "that this those these it its the and but for you your my our can could would will please pls now just actually okay yes sorry " +
    "last latest previous recent small quick little one thing change changes changed fix fixes fixed edit made did done make do " +
    "what was before put way how " +
    "rückgängig mach mache das die den bitte letzte letzten änderung zurück nimm " +
    "annule annuler annulez ça cela dernier dernière modification " +
    "deshaz deshacer eso esto último última cambio favor " +
    "annulla annullare quello questo ultimo ultima modifica " +
    "desfaz desfazer desfaça isso mudança ongedaan maak dat").split(" "),
);

const wordsOf = (text: string): string[] =>
  (text.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []).filter((word) => !EMPTY_WORDS.has(word)).map((word) => (word.length > 3 ? word.replace(/s$/, "") : word));

const shares = (asked: readonly string[], title: string): boolean => {
  const own = new Set(wordsOf(title));
  return asked.some((word) => word.length > 2 && own.has(word));
};

interface Named {
  readonly id: string;
  readonly title: string;
  /** Asked for in chat and not built yet. */
  readonly openRequest: boolean;
}

function planned(runtime: ActiveProjectRuntime): Named[] {
  const out = readLeftOut(runtime.stateDb);
  return sqlAll(
    runtime.stateDb,
    `SELECT n.id, n.title, t.state FROM nodes n LEFT JOIN task_runtime t ON t.task = n.id
      WHERE n.status = 'active' AND n.kind IN ('task', 'feature') ORDER BY n.created_rev, n.rowid`,
  ).map((row) => {
    const id = String(row.id);
    const state = String(row.state ?? "");
    return { id, title: String(row.title ?? ""), openRequest: id.startsWith("task-steer-") && !out.has(id) && state !== "ACCEPTED" && state !== "MERGED_TO_FEATURE" };
  });
}

export type UndoMove =
  /** Drop the waiting proposal, or take the last kept fix out. */
  { readonly kind: "undo" } | { readonly kind: "ask"; readonly question: string };

/** Read without a model: the full phrase, or the short answer right after EF asked. */
export function namesSmallFix(runtime: ActiveProjectRuntime, words: string, lastSaid: string | null): boolean {
  if (keptTitle(runtime) === null) return false;
  return NAMES_FIX.test(words) || (SHORT_ANSWER.test(words) && lastSaid?.includes(ASKED) === true);
}

/** Null: the message is about a feature or an earlier request, and takes the road it always took. */
export function chooseUndo(runtime: ActiveProjectRuntime, words: string, sorted: Classification, waiting: boolean): UndoMove | null {
  const kept = keptTitle(runtime);
  const asked = wordsOf(words);
  const bare = asked.length === 0;
  const all = planned(runtime);
  // A bare "undo" names nothing, whatever the model guessed it is about.
  const named = bare ? [] : all.filter((item) => sorted.targets.includes(item.id) || shares(asked, item.title));
  const open = all.filter((item) => item.openRequest);
  const explicit = SAYS_FIX.test(words);
  if (waiting) return named.length === 0 && (bare || explicit || SAYS_LAST.test(words)) ? { kind: "undo" } : null;

  if (kept === null) {
    // The fix was taken back already: a second "undo" must not reach for something else on its own.
    if (!undoneAlready(runtime) || !(bare || explicit)) return null;
    const names = open.slice(-3).map((item) => `"${item.title}"`);
    return {
      kind: "ask",
      question: `The last small fix is already taken back. To take back something else, say "undo" and its name${names.length > 0 ? ` (waiting: ${names.join(", ")})` : ""}. Nothing has changed.`,
    };
  }
  if (explicit) return { kind: "undo" };
  const fix = shares(asked, kept);
  const both = (other: string): UndoMove => ({
    kind: "ask",
    question: `Which should I take back: the last small fix ("${kept}") or "${other}"? Say ${ASKED}, or "undo" and the other one's name. Nothing has changed yet.`,
  });
  // The full name of one of them settles it, even when the two share words.
  if (named.some((item) => item.title && words.toLowerCase().includes(item.title.toLowerCase()))) return null;
  if (words.toLowerCase().includes(kept.toLowerCase())) return { kind: "undo" };
  if (named.length > 0) return fix || SAYS_LAST.test(words) ? both(named[0]!.title) : null;
  if (bare) return open.length > 0 ? both(open[open.length - 1]!.title) : { kind: "undo" };
  if (SAYS_FEATURE.test(words) && !fix) return null;
  if (fix) return { kind: "undo" };
  // Words that match nothing here may be another language or something older: never guess.
  return {
    kind: "ask",
    question: `Do you mean the last small fix ("${kept}")? Say ${ASKED}, or name the feature you mean. Nothing has changed yet.`,
  };
}
