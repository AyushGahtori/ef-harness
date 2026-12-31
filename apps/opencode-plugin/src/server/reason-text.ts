/** S9: every internal reason code the build can send, as one sentence with the next step. */
export const REASON_TEXT: Readonly<Record<string, string>> = {
  missing_write_scope: "The plan did not say which files to change. Retry planning.",
  dependency_merge_conflict: "Work it depends on could not be combined. Resume the build to try again.",
  dependency_pool_miss: "The app's packages were not ready. Resume the build.",
  dependency_population_none: "The app's packages were not ready. Resume the build.",
  missing_required_checks: "It has no check that proves it works. Retry planning.",
  worker_blocked: "The model says it cannot do this task as planned. Try a stronger model, or leave the task out.",
  worker_error: "The model stopped with an error on this task. Try again, or choose another model.",
  task_wall_timeout: "This task took too long and was stopped so the build could move on. Try again, or choose a faster model.",
  empty_candidate_diff: "The model changed no files. Try again, or choose a stronger model.",
  containment_escape_main_repo: "The model wrote into your own folder, so its work was refused. Build again.",
  out_of_scope_write: "The model changed files outside its job, so its work was refused. Build again.",
  completeness_gate: "Parts of the code were left unfinished. Try again, or choose a stronger model.",
  red_before_green: "Its check could not tell working code from missing code. Retry planning.",
  false_green_on_base: "Its check passed before any code was written. Retry planning.",
  check_not_behavioral: "Its check does not try the behaviour. Retry planning.",
  stub_detected: "The code only pretends to work. Try again, or choose a stronger model.",
  import_failed: "The code could not be loaded. Try again, or choose a stronger model.",
  path_missing: "A file it should have written is missing. Try again.",
  candidate_failed: "The code did not pass its check. Try again, or choose a stronger model.",
  check_blocked_by_sandbox: "Its check could not run because the safety limits on this PC blocked it, so the feature was not added. Build again.",
  no_ai_connection: "There is no AI connection that can write code. Add one under System, Connections, then resume.",
  spending_cap_reached: "The spending cap is reached. Raise it in EF Center, under System, Models & Budget, then resume.",
  global_daily_spend_cap_exceeded: "Today's spending limit is reached. Raise it, or resume tomorrow.",
  queued_for_agent_slot: "It is waiting for a free worker. Nothing to do.",
  broker_grant_exhausted: "It used up its allowed tool actions. Resume the build.",
  broker_grant_denied: "It was not allowed to use a tool it needs. Resume the build.",
  feature_not_landed: "A finished feature could not be added to the app. Build again.",
  own_test_fails: "A test it wrote fails. It tries again.",
  waits_for_feature: "It needs another feature that could not be added yet. Build again.",
  landing_check: "A finished feature failed a check when it was added to the app, so it was left out. Build again.",
  earlier_feature_regressed: "It broke an earlier feature, so it was left out. Build again.",
  static_audit: "A code check found a serious problem. Build again.",
  user_pause: "You paused the build. Say /resume to go on.",
  user_stop: "You stopped the build. Say /resume to go on.",
  model_error: "The model connection failed. Check Connections, then resume.",
  antigravity_stopped: "EF stopped using Antigravity for this build, so the work waits. Check its sign-in and usage under System, Connections, then resume.",
  model_not_available_replaced: "The chosen model was not available, so another one is used. Nothing to do.",
  model_rate_limit_wait: "The provider asked for a pause. It goes on by itself.",
  refusal: "The model refused this step. Choose another model, then resume.",
  context_overflow: "It is too big for the model. Choose a model with a larger context window.",
  task_too_large_for_model: "It is too big for the model. Choose a model with a larger context window.",
  auth: "The sign-in or API key was refused. Fix it under System, Connections, then resume.",
  billing: "The account has no credit left. Add credit, then resume.",
  rate_limit: "The provider is limiting requests. Wait, then resume.",
  usage_limit: "The plan's usage limit is reached. Resume when it resets.",
  overloaded: "The provider is busy. Resume in a few minutes.",
  stream_stall: "The model stopped answering. Check your internet, then resume.",
  stream_terminated: "The connection to the model broke. Check your internet, then resume.",
  unknown_timeout: "The model did not answer in time. Resume the build.",
  malformed_request: "The provider rejected the request. Choose another model, then resume.",
  unknown: "Something unexpected went wrong. Resume the build.",
};

export function reasonSentence(code: string): string {
  return REASON_TEXT[code] ?? `${code.replaceAll("_", " ")}.`;
}

/** Faults of the PC or the folder, which Node and Git report in their own codes. */
const PC_FAULTS: readonly (readonly [RegExp, string])[] = [
  [/dubious ownership|safe\.directory/i, "Git does not trust this folder: it is on a network or USB drive, or belongs to another Windows user. Copy the project into a folder on this PC, for example in Documents, and open that one."],
  [/ENOSPC|SQLITE_FULL|no space left|disk is full/i, "The disk is full. Free some space, then try again."],
  [/ENAMETOOLONG|file ?name too long/i, "The folder path is too long for Windows. Use a shorter one, for example C:\\Projects\\my-app."],
  [/EBUSY/, "A file is in use by another program, often antivirus or OneDrive. Wait a moment or close that program, then try again."],
  [/EACCES|EPERM|EROFS|permission denied/i, "EF cannot write there. The folder may be read-only or protected, or antivirus is blocking it. Pick a folder you can write to, for example in Documents."],
];

/** An error as a person can act on it. The original stays after it, short, for a support report. */
export function plainFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const found = PC_FAULTS.find(([pattern]) => pattern.test(message));
  return found ? `${found[1]} (${message.split("\n")[0]!.slice(0, 160)})` : message;
}
