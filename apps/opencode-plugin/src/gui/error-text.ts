// The text a user sees for a failed call. A call through the OpenCode client can reject with an Error, a plain object
// (`{ message }`, `{ data: { message } }`, `{ error }`), or an HTTP body as text. String() of an object gives
// "[object Object]", so the message is read out of the shape and, failing that, the object is shown as JSON.

const MESSAGE_KEYS = ["message", "error", "detail", "statusText", "description"] as const;
const NESTED_KEYS = ["data", "body", "cause", "errors"] as const;
const MAX_DEPTH = 4;
const MAX_JSON_CHARS = 200;

/** The best message inside `value`, or undefined when it has none. */
function messageOf(value: unknown, depth: number): string | undefined {
  if (depth > MAX_DEPTH) return undefined;
  if (typeof value === "string") return textOfString(value, depth);
  if (value instanceof Error) return value.message.trim() !== "" ? value.message.trim() : undefined;
  if (typeof value !== "object" || value === null) return undefined;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = messageOf(item, depth + 1);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  const record = value as Record<string, unknown>;
  for (const key of MESSAGE_KEYS) {
    const found = messageOf(record[key], depth + 1);
    if (found !== undefined) return found;
  }
  for (const key of NESTED_KEYS) {
    const found = messageOf(record[key], depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** A plain string, or the message inside an HTTP body that is JSON text. */
function textOfString(text: string, depth: number): string | undefined {
  const trimmed = text.trim();
  if (trimmed === "") return undefined;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      const found = messageOf(parsed, depth + 1);
      if (found !== undefined) return found;
    } catch {
      // Not JSON: the text itself is the message.
    }
  }
  return trimmed;
}

/** The object as JSON, shortened, when it has no message to show. Undefined when it cannot be serialised. */
function jsonOf(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  try {
    const json = JSON.stringify(value);
    if (json === undefined || json === "{}" || json === "[]") return undefined;
    return json.length > MAX_JSON_CHARS ? `${json.slice(0, MAX_JSON_CHARS)}...` : json;
  } catch {
    return undefined;
  }
}

/** The text for a failed call: the error's message, else the JSON of the object, else `fallback`. Never "[object Object]". */
export function errorText(cause: unknown, fallback = "unknown error"): string {
  if (typeof cause === "string") return textOfString(cause, 0) ?? fallback;
  return messageOf(cause, 0) ?? jsonOf(cause) ?? fallback;
}
