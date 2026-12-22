/**
 * How every EF card reaches the chat. The app draws only the forms it knows, so ours are "question" forms. Both the app
 * and the terminal draw a question field's `description` and show its `title` only when there is none, so the two are
 * joined here: a card that puts its question in the title still asks it.
 */

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

/** The one text a field shows: its title, then its description, without saying the title twice. */
export function shownText(title: string, description: string): string {
  if (description.includes(title)) return description;
  const lead = /[.?!:…]$/.test(title) ? title : `${title}.`;
  return `${lead}${description.includes("\n") ? "\n\n" : " "}${description}`;
}

export function asQuestionForm(input: Record<string, unknown>): Record<string, unknown> {
  const metadata = rec(input.metadata);
  const fields = Array.isArray(input.fields)
    ? input.fields.map((value) => {
        const field = rec(value);
        return typeof field.title === "string" && typeof field.description === "string"
          ? { ...field, description: shownText(field.title, field.description) }
          : field;
      })
    : input.fields;
  // `ef` keeps which card this is.
  return { ...input, metadata: metadata.kind === "question" ? metadata : { ...metadata, kind: "question", ef: metadata.kind ?? true }, fields };
}
