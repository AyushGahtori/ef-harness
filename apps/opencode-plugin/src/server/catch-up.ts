/**
 * The one-line catch-up a chat gets when it attaches to a planning run already in progress (B10). Read only: the feature
 * counts come from `resume.status`, the task and stage from the run's live progress, the cost from the window. No model call.
 */

export interface CatchUpInput {
  /** Feature counts from `resume.status`; null when that read failed. */
  readonly features: { readonly cachedFeatureCount: number; readonly totalFeatureCount: number } | null;
  /** "Writing task N of M" from the live run, when a task is being written. */
  readonly task: { readonly index: number; readonly total: number } | null;
  /** The stage the run is in now, as the stage name ("planning", "architecture"); null when unknown. */
  readonly stage: string | null;
  /** The spend so far in USD; null when unknown. */
  readonly costUsd: number | null;
}

/** "Planning is running: 5 of 7 features done, writing tasks (34 of 60), $2.80 so far." Only the parts it knows. */
export function catchUpLine(input: CatchUpInput): string {
  const parts: string[] = [];
  if (input.features !== null && input.features.totalFeatureCount > 0) {
    parts.push(`${input.features.cachedFeatureCount} of ${input.features.totalFeatureCount} features done`);
  }
  if (input.task !== null && input.task.total > 0) {
    parts.push(`writing tasks (${input.task.index} of ${input.task.total})`);
  } else if (input.stage !== null && input.stage.length > 0) {
    parts.push(`now in ${input.stage.replaceAll("_", " ")}`);
  }
  if (input.costUsd !== null && Number.isFinite(input.costUsd)) {
    parts.push(`$${input.costUsd.toFixed(2)} so far`);
  }
  return parts.length > 0 ? `Planning is running: ${parts.join(", ")}.` : "Planning is running.";
}

/** Reads the feature counts out of a `resume.status` answer; null when the fields are not there. */
export function featuresFromResumeStatus(
  status: unknown,
): { readonly cachedFeatureCount: number; readonly totalFeatureCount: number } | null {
  if (typeof status !== "object" || status === null) return null;
  const record = status as Record<string, unknown>;
  const cached = record.cachedFeatureCount;
  const total = record.totalFeatureCount;
  if (typeof cached !== "number" || typeof total !== "number") return null;
  return { cachedFeatureCount: cached, totalFeatureCount: total };
}
