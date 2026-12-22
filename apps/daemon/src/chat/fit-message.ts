/** M7: a message longer than EF reads says so, in the message itself, instead of losing its end silently. */
export const MESSAGE_LIMIT = 4_000;

export function fitMessage(full: string, limit: number = MESSAGE_LIMIT): string {
  const text = full.trim();
  if (text.length <= limit) return text;
  const count = (n: number): string => n.toLocaleString("en-US");
  const note = `\n[EF read only the first part of this message. It is ${count(text.length)} characters long and this reply uses the first ${count(limit)}. The whole text is kept with the project for the design step.]`;
  return `${text.slice(0, limit - note.length)}${note}`;
}
