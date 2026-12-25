/**
 * What may be said about a finished build, from the facts in `build.completed`. The chat card and EF Center both read it
 * here, so neither calls an app ready that the other calls untried.
 */
export type BuiltAppState = "ready" | "untried" | "issues";

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});
const count = (value: unknown): number => (Array.isArray(value) ? value.length : 0);

/** Why nobody knows yet whether the app works: it was never installed or started, or not one feature was used. */
export function appTrial(payload: unknown): { readonly uninstalled: boolean; readonly noFeatureTried: boolean } {
  const body = rec(payload);
  const layer = rec(rec(body.finalAudit).layerB);
  const report = rec(body.behaviour);
  const uninstalled = body.needsInstall === true || (layer.skipped === true && layer.reason !== "non-UI project");
  const noFeatureTried = !uninstalled && count(report.notTested) > 0 && count(report.tested) + count(report.failed) === 0;
  return { uninstalled, noFeatureTried };
}

export function builtAppState(payload: unknown): BuiltAppState {
  const body = rec(payload);
  const failed = typeof body.status === "string" && body.status !== "completed";
  if (failed || count(body.failedTaskIds) > 0 || Object.keys(rec(body.unlandedFeatures)).length > 0) return "issues";
  const trial = appTrial(payload);
  return trial.uninstalled || trial.noFeatureTried ? "untried" : "ready";
}
