/**
 * The line the settings window shows after a key save (BUG-043). A save that did not go through shows the daemon's
 * readable message, so the user sees why; a bare outcome word is shown only when there is no message.
 */
export function keyOutcomeText(answer: unknown): string {
  const record = answer && typeof answer === "object" ? (answer as { outcome?: unknown; message?: unknown }) : {};
  const outcome = typeof record.outcome === "string" ? record.outcome : "saved";
  if (outcome === "saved") return "saved";
  const message = typeof record.message === "string" ? record.message.trim() : "";
  return message.length > 0 ? message : outcome;
}
