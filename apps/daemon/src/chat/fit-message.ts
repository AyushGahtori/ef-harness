/** M7: a message longer than EF reads says so, in the message itself, instead of losing its end silently. */
export const MESSAGE_LIMIT = 4_000;

export function fitMessage(full: string, limit: number = MESSAGE_LIMIT): string {
  const text = full.trim();
  if (text.length <= limit) return text;
  const count = (n: number): string => n.toLocaleString("en-US");
  const note = `\n[This message is ${count(text.length)} characters long and only the first ${count(limit)} are shown here. The whole text is kept with the project and read in parts.]`;
  return `${text.slice(0, limit - note.length)}${note}`;
}
