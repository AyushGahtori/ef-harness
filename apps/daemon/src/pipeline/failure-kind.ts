/** P3: what kind of failure a stage hit, so retrying is decided by kind and not only by guessing at words. */
export type FailureKind = "account" | "transient" | "other";

/** A wrong key, an empty account or a used-up spending cap fails the same way every time. */
const ACCOUNT = /\b40[123]\b|invalid[ _-]?(api[ _-]?)?key|incorrect api key|unauthorized|authentication (failed|error)|insufficient[ _-](quota|credit|balance|funds)|out of credit|payment required|credit balance is too low|spending (?:cap|limit)/i;

/** The network or a busy provider: the same model, a little later, is the right answer. */
const TRANSIENT = /transient|network|timed? ?out|timeout|stall|ECONN|ENOTFOUND|EAI_AGAIN|fetch failed|socket|rate.?limit|overloaded|busy|\b(429|50[0-4]|529)\b/i;

export function failureKind(message: string): FailureKind {
  if (ACCOUNT.test(message)) return "account";
  return TRANSIENT.test(message) ? "transient" : "other";
}

/** Two failures with the same signature are the same mistake, whatever ids and counts they quote. */
export function failureSignature(stage: string, message: string): string {
  const shape = message.replace(/"[^"]*"|'[^']*'/g, "\"\"").replace(/\b[\w-]*\d[\w:.-]*/g, "#").replace(/\s+/g, " ").trim().toLowerCase();
  return `${stage}:${shape.slice(0, 160)}`;
}
