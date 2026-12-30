/**
 * V2 P0.4 — Failure-Classified Recovery State Machine.
 *
 * Replaces blind attempt-number clean resets with fingerprint-classified recovery:
 * - Static audit failures and NEW failure fingerprints carry the worktree forward so prior progress is never wasted.
 * - Repeating the EXACT same failure fingerprint twice triggers a clean reset paired with a Structured Post-Mortem
 *   (prior files changed, exact repeated error, and explicit instruction to try an alternative approach) so the
 *   worker never wakes up in an empty worktree with amnesia.
 */

export type FailureStage = "completeness_gate" | "clean_verify" | "own_test_fails";

export interface FailureMemoryEntry {
  readonly fingerprint: string;
  readonly count: number;
  readonly stage: FailureStage;
  readonly summary: string;
}

export interface RecoveryDecision {
  readonly action: "carry" | "clean_reset_with_postmortem";
  readonly feedback: string;
  readonly memory: FailureMemoryEntry;
}

/** Normalizes a failure message into a short deterministic fingerprint key. */
export function normalizeFailureFingerprint(stage: FailureStage, rawKey: string): string {
  const cleaned = rawKey
    .replace(/\batt-[a-z0-9_-]+/gi, "<att>")
    .replace(/[a-f0-9]{7,40}/gi, "<sha>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 220);
  return `${stage}:${cleaned}`;
}

export function decideRetryRecovery(input: {
  readonly previous: FailureMemoryEntry | undefined;
  readonly stage: FailureStage;
  readonly fingerprintKey: string;
  readonly summary: string;
  readonly changedFiles: readonly string[];
}): RecoveryDecision {
  const fingerprint = normalizeFailureFingerprint(input.stage, input.fingerprintKey);
  const sameAsPrevious = input.previous !== undefined && input.previous.fingerprint === fingerprint;
  const count = sameAsPrevious ? input.previous.count + 1 : 1;
  const memory: FailureMemoryEntry = {
    fingerprint,
    count,
    stage: input.stage,
    summary: input.summary,
  };

  // Static audit fixes are surgical edits — always carry files forward unless stuck on identical audit findings twice.
  // For verification / own-test failures, carry files on every new fingerprint; reset cleanly WITH post-mortem only on exact repeat >= 2.
  if (count < 2) {
    return {
      action: "carry",
      feedback: input.summary,
      memory,
    };
  }

  const fileList = input.changedFiles.length > 0 ? input.changedFiles.join(", ") : "(none)";
  const postMortem = [
    "## Structured Post-Mortem (Clean Reset After Repeated Failure)",
    `The prior implementation failed ${String(count)} consecutive times at stage \`${input.stage}\` with the same error.`,
    `Files modified by the failed approach: ${fileList}`,
    `Repeated error:\n${input.summary.slice(0, 1_800)}`,
    "Do NOT repeat the previous implementation verbatim. Implement an alternative, clean solution from base that directly resolves the failure above.",
  ].join("\n\n");

  return {
    action: "clean_reset_with_postmortem",
    feedback: postMortem,
    memory,
  };
}
