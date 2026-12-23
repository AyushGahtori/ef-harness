/**
 * M7: the chat reads the first part of a long message. The whole text is kept with the project, where the design step
 * reads it, with anything that looks like a secret removed.
 */
import { createLocalSecretRedactor } from "@ef-harness/worker-loop";

export const META_LONG_MESSAGES = "owner_long_messages";
const MAX_KEPT = 100_000;

/** The kept text after adding this message: the newest is kept when the room runs out. */
export function keepLongMessage(stored: string | null | undefined, message: string): string {
  const clean = createLocalSecretRedactor().redact(message.trim());
  const kept = (stored ?? "").trim();
  const next = kept.length === 0 || kept === clean ? clean : `${kept}\n\n---\n\n${clean}`;
  return next.slice(-MAX_KEPT);
}
