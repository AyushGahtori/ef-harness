/** One way to cut the owner's words for a model call: what is newest stays, and the cut is said. */
export const NEWEST_CHANGE = "Newest change (wins over what was said before): ";

const CUT_NOTE = "[... the middle of what the owner wrote is left out here ...]";

/** Keeps the start (what the app is), the newest words and the newest change; the middle is cut. */
export function fitOwnerWords(words: string, limit = 4_000): { readonly text: string; readonly cut: boolean } {
  if (words.length <= limit) return { text: words, cut: false };
  const room = limit - 2 * (CUT_NOTE.length + 2);
  const head = words.slice(0, Math.floor(room * 0.4));
  const marked = words.lastIndexOf(`\n${NEWEST_CHANGE}`) + 1;
  const at = marked > 0 || words.startsWith(NEWEST_CHANGE) ? marked : -1;
  let change = at < 0 ? "" : words.slice(at, at + Math.floor(room / 4));
  // Already whole in the start or in the end: it need not be given again.
  if (at + change.length <= head.length || at >= words.length - (room - head.length)) change = "";
  const tail = words.slice(-(room - head.length - change.length));
  return { text: [head, CUT_NOTE, ...(change === "" ? [] : [change, CUT_NOTE]), tail].join("\n"), cut: true };
}
