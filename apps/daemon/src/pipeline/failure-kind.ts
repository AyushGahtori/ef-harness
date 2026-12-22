/** P3: what kind of failure a stage hit, so retrying is decided by kind and not only by guessing at words. */
export type FailureKind = "account" | "other";

/** A wrong key or an empty account fails the same way every time. */
const ACCOUNT = /\b40[123]\b|invalid[ _-]?(api[ _-]?)?key|incorrect api key|unauthorized|authentication (failed|error)|insufficient[ _-](quota|credit|balance|funds)|out of credit|payment required|credit balance is too low/i;

export function failureKind(message: string): FailureKind {
  return ACCOUNT.test(message) ? "account" : "other";
}
