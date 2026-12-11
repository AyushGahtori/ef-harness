/**
 * A planning run that stopped is still waiting after the app is closed. Reopening the folder posts the same
 * "Run planning again from where it stopped?" card the live failure ends with.
 */

const PLANNING_STAGES = new Set(["spec_expansion", "research", "architecture", "planning", "plan_preview"]);

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

export interface PlanningRetry {
  readonly stage: string;
  readonly message: string;
}

/** The resume snapshot of a stopped planning run, or null when there is nothing to run again. */
export function planningRetryFromResume(resume: unknown): PlanningRetry | null {
  const body = rec(resume);
  if (body.canResume !== true) return null;
  const stage = typeof body.nextStage === "string" ? body.nextStage : "";
  if (!PLANNING_STAGES.has(stage)) return null;
  const error = typeof body.lastError === "string" && body.lastError.trim().length > 0 ? body.lastError.trim() : null;
  // A saved plan with no error is the Start build card, not this retry.
  if (stage === "plan_preview" && error === null) return null;
  if (error === null && body.interrupted !== true) return null;
  const label = stage.replaceAll("_", " ");
  const detail = error ?? "it stopped before the plan was ready";
  return {
    stage,
    message: `Planning stopped at ${label}: ${detail} — press Retry Say /retry to run it again from where it stopped.`,
  };
}
