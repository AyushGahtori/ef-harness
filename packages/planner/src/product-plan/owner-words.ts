/** One way to cut the owner's words for a model call: what is newest stays, and the cut is said. */
export const NEWEST_CHANGE = "Newest change (wins over what was said before): ";

const CUT_NOTE = "[The owner wrote more than fits here: the oldest messages are left out.]";

export function fitOwnerWords(words: string, limit = 4_000): { readonly text: string; readonly cut: boolean } {
  if (words.length <= limit) return { text: words, cut: false };
  const room = limit - CUT_NOTE.length - 1;
  let tail = words.slice(-room);
  const marked = words.lastIndexOf(`\n${NEWEST_CHANGE}`) + 1;
  const at = marked > 0 || words.startsWith(NEWEST_CHANGE) ? marked : -1;
  // A change said again early in a long conversation is older than the tail: it is put in front of it.
  if (at >= 0 && at < words.length - room) {
    const change = words.slice(at, at + Math.floor(room / 2));
    tail = `${change}\n${words.slice(-(room - change.length - 1))}`;
  }
  return { text: `${CUT_NOTE}\n${tail}`, cut: true };
}
