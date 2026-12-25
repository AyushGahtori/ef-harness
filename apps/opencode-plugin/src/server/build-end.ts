/**
 * The words a chat ends a build with when there is no finished report: the build's own reason, and the command that
 * takes it further from that state.
 */
const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

const NAMES_A_COMMAND = /(?:^|\s)\/[a-z]+\b/;

export function buildEndText(payload: unknown): string {
  const body = rec(payload);
  const message = typeof body.message === "string" && body.message.trim() !== "" ? body.message.trim() : "The build stopped.";
  if (body.status === "completed" || NAMES_A_COMMAND.test(message)) return message;
  if (body.status === "stopped" || body.status === "paused") return `${message} Finished work is kept. Say /resume to go on.`;
  return `${message} Finished work is kept. Say /build to try again.`;
}
