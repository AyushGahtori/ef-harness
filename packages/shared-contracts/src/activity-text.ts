import type { ActivityDraft, ActivityItem } from "./packets/activity.js";

import { connectionTrouble, connectionTroubleText } from "./connection-trouble.js";

/** The words for a run, shared by the chat plugin and the EF Center page so both say the same thing. */

type Payload = Record<string, unknown>;
type Stage = ActivityItem["stage"];
type Kind = ActivityItem["kind"];
type Status = ActivityItem["status"];

const STEP_NAMES: Record<string, string> = {
  spec_expansion: "Expanding the spec",
  research: "Researching",
  architecture: "Writing the architecture",
  planning: "Planning the tasks",
  coding: "Writing the code",
};

export const stepName = (stage: string): string => STEP_NAMES[stage] ?? `Working on ${stage.replaceAll("_", " ")}`;

/**
 * The line a failure shows. A missing provider key names the fix (B9.5): "Add your key under System, Connections, then press Retry",
 * not only "press Retry". Other messages stay as the backend wrote them.
 */
export function failureHint(message: string): string {
  if (/no enabled provider key/i.test(message)) {
    return "Add an AI key under System, Connections, then press Retry.";
  }
  if (/auth_required|not logged in|needs sign-in/i.test(message)) {
    return `${message}. Sign in again under System, Connections, then press Retry.`;
  }
  if (/quota_exhausted|plan allowance limit/i.test(message)) {
    return `${message}. Choose another connection under System, Connections, then press Retry.`;
  }
  const trouble = connectionTrouble(message);
  if (trouble !== null) return connectionTroubleText(trouble, "press Retry");
  return message;
}

/**
 * One `pipeline.activity` line (contract 2a): the daemon's plain-English text, or `Wrote <path>` for a file with no text.
 * "Step n of m:" is added only when the text does not already carry the counts. Null when there is nothing to say.
 */
export function activityLine(payload: Payload): string | null {
  const text = typeof payload.text === "string" ? payload.text.trim() : "";
  const path = typeof payload.path === "string" ? payload.path.trim() : "";
  let line = text.length > 0 ? text : payload.kind === "file" && path.length > 0 ? `Wrote ${path}` : "";
  if (line.length === 0) return null;
  const index = payload.index;
  const total = payload.total;
  if (typeof index === "number" && typeof total === "number" && total > 0 && index >= 1 && !line.includes(`${String(index)} of ${String(total)}`)) {
    line = `Step ${String(index)} of ${String(total)}: ${line}`;
  }
  return line.length > 160 ? `${line.slice(0, 159)}…` : line;
}

/** 2m 10s, 45s, 1h 05m. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  if (total < 60) return `${String(total)}s`;
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  if (minutes < 60) return `${String(minutes)}m ${String(seconds).padStart(2, "0")}s`;
  return `${String(Math.floor(minutes / 60))}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/** Events that are machine chatter: nothing a person needs to read. */
export const IGNORED_ACTIVITY_EVENTS: readonly string[] = [
  "board.snapshot",
  "state.patch",
  "activity.item",
  "swarm.event",
  "build.task_brief",
  "build.relay_call",
  "build.runtime_relay",
  "model.thinking.delta",
  "spend.updated",
  "canvas.architecture.published",
  "preview.updated",
];

/** The lines a whole read of existing code starts and ends with; screens use them to tell whether one is running. */
export const SCAN_TEXT = {
  started: "Reading your existing code.",
  completed: "Finished reading your existing code.",
  cancelled: "Reading your code was cancelled.",
  failed: "Reading your existing code failed.",
} as const;

const str = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : []);
const words = (value: unknown): string => str(value).replaceAll("_", " ");
const count = (n: number, one: string): string => `${String(n)} ${one}${n === 1 ? "" : "s"}`;
const short = (text: string, max = 300): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

function stageOf(stage: string): Stage {
  if (stage === "spec_expansion") return "spec";
  if (stage === "research" || stage === "architecture" || stage === "planning" || stage === "discovery") return stage;
  return stage === "plan_preview" ? "planning" : "system";
}

interface Line {
  readonly stage: Stage;
  readonly kind: Kind;
  readonly status: Status;
  readonly text: string;
  readonly reason?: string;
  readonly detail?: string;
}

const line = (stage: Stage, kind: Kind, status: Status, text: string, reason?: string, detail?: string): Line => ({
  stage,
  kind,
  status,
  text,
  ...(reason ? { reason } : {}),
  ...(detail ? { detail } : {}),
});

const TASK_NOT_STARTED: Readonly<Record<string, string>> = {
  global_daily_spend_cap_exceeded: "today's spending limit is reached",
  broker_grant_exhausted: "no money could be set aside for it",
  broker_grant_denied: "no money could be set aside for it",
  window_exhausted: "your AI plan's allowance is used up for now",
  burn_paced: "your AI plan's allowance is being spread out",
  reserve_protected: "the rest of your AI plan's allowance is kept for your chat",
  backoff_429: "the AI service asked EF to slow down",
  concurrency_full: "the AI service is already busy with other tasks",
  interactive_slot_busy: "the AI service is already busy with other tasks",
};

/** The titles the plan gave to steps and features. Without one a line says "a build step", never the id. */
export interface ActivityNames {
  readonly task?: (id: string) => string | null | undefined;
  readonly feature?: (id: string) => string | null | undefined;
}

/** The two steps every plan has, whose titles are written for programmers. */
const FIXED_NAMES: Readonly<Record<string, string>> = { "FI-APP": "Putting the whole app together", "phase0-foundation": "The project set-up" };

function named(id: string, look: ((id: string) => string | null | undefined) | undefined, otherwise: string): string {
  const title = FIXED_NAMES[id] ?? (id === "" ? null : look?.(id));
  return title ? `"${title}"` : otherwise;
}

/** What a model call is for, from the label the code gave it. */
const CALL_WORDS: readonly (readonly [RegExp, string])[] = [
  [/repair/i, "correcting its last answer"],
  [/walk-?through/i, "looking for gaps"],
  [/opening-review/i, "reading your idea"],
  [/batch-resolve/i, "reading your answers"],
  [/critic/i, "looking for missing questions"],
  [/clarify/i, "wording a question for you"],
  [/spec expansion/i, "working out the details"],
  [/product plan/i, "deciding what version 1 does"],
  [/oracle-author/i, "writing the checks"],
  [/feature-planner/i, "planning a feature"],
  [/task-author/i, "writing a build step"],
  [/architect/i, "designing the app"],
  [/final-audit/i, "checking the finished app"],
  // A feature's answer is checked under the feature's id alone.
  [/^F-[\w-]+$/, "planning a feature"],
];

export function plainCallName(raw: string): string {
  // The start, the answer and the repeat of one call read the same, so the screen can group them.
  const label = raw.replace(/ \u00b7 fix \d+ problems?$/, "");
  const known = CALL_WORDS.find(([pattern]) => pattern.test(label))?.[1];
  if (known) return known;
  // A label that is already a few plain words is kept.
  return /^[A-Za-z]+( [a-z]+)*$/.test(label) ? `${label.charAt(0).toLowerCase()}${label.slice(1)}` : "the next step";
}

const outcome = (status: string): string => (/fail/i.test(status) ? "failed" : /held/i.test(status) ? "on hold" : /pass/i.test(status) ? "passed" : "finished");

function sentence(type: string, p: Payload, names: ActivityNames): Line | null {
  const task = named(str(p.taskId), names.task, "A build step");
  const feature = named(str(p.featureId), names.feature, "A feature");
  const stepNames = (ids: readonly string[]): string => {
    const found = ids.map((id) => named(id, names.task, ""));
    return ids.length <= 2 && found.every(Boolean) ? found.join(" and ") : `${String(ids.length)} ${ids.length === 1 ? "earlier step" : "earlier steps"}`;
  };
  const reason = words(p.reason);
  const files = list(p.files);
  switch (type) {
    case "pipeline.activity": {
      const text = activityLine(p);
      if (text === null) return null;
      return line(stageOf(str(p.stage)), p.kind === "file" ? "file" : p.kind === "task" ? "task" : "step", "info", text);
    }
    case "pipeline.stage": {
      const stage = str(p.stage);
      const status = str(p.status);
      const name = stepName(stage);
      const took = typeof p.elapsedMs === "number" ? ` in ${formatElapsed(p.elapsedMs)}` : "";
      // "running" is the heartbeat of a step already announced.
      if (stage === "discovery" || status === "running") return null;
      if (status === "started") return line(stageOf(stage), "step", "started", `${name}…`);
      if (stage === "plan_preview" && status === "complete") return line("planning", "step", "done", "The plan is ready.");
      if (status === "complete") return line(stageOf(stage), "step", "done", `${name}: done${took}.`);
      if (status === "slow") return line(stageOf(stage), "step", "info", `${name} is taking longer than usual. Still working.`);
      if (status === "retrying") return line(stageOf(stage), "step", "info", str(p.message) || `${name} stalled. Restarting only the stuck part.`);
      if (status === "stopped") return line(stageOf(stage), "problem", "info", `${name} was stopped.`);
      if (status === "failed") {
        const message = str(p.message) || reason;
        return line(stageOf(stage), "problem", "failed", `${name} failed.`, message ? failureHint(message) : undefined);
      }
      return null;
    }
    case "pipeline.failed": {
      const message = str(p.message) || reason || "unknown error";
      return line(stageOf(str(p.stage)), "problem", "failed", "Planning stopped.", short(failureHint(message)), message);
    }
    case "pipeline.plan_preview":
      return line("planning", "step", "done", "The plan is ready.");
    case "pipeline.reopen_discovery":
      return line("discovery", "step", "waiting", "A question needs your answer before the work can go on.", str(p.reason) || undefined);
    case "pipeline.phase_update_failed":
      return line("system", "problem", "failed", "The project's stage could not be saved.", reason || undefined);
    case "planning.repair.pass":
      return line("planning", "step", "info", `Fixing gaps in the plan${typeof p.pass === "number" ? ` (pass ${String(p.pass)})` : ""}.`);
    case "planning.gap": {
      const label = str(p.label) || str(p.rule) || "a gap";
      const state = str(p.state);
      if (state === "left" || state === "escalated") return line("planning", "problem", "failed", `Plan gap still open: ${label}`);
      return line("planning", "check", state === "fixed" ? "done" : "info", `${state === "fixed" ? "Fixed a plan gap" : "Plan gap found"}: ${label}`);
    }
    case "planning.files_changed":
      return line("planning", "file", "done", `Updated ${count(files.length || Number(p.count) || 0, "plan file")}.`);
    case "model.thinking.started": {
      const which = [
        typeof p.partIndex === "number" && typeof p.partTotal === "number" ? `part ${String(p.partIndex)} of ${String(p.partTotal)}` : "",
        typeof p.attempt === "number" && p.attempt > 1 ? `attempt ${String(p.attempt)}` : "",
      ].filter(Boolean);
      return line(stageOf(str(p.stage)), "model", "started", `Asking the AI: ${plainCallName(str(p.label) || str(p.role))}${which.length > 0 ? ` (${which.join(", ")})` : ""}`);
    }
    case "model.thinking.completed": {
      const failed = p.status === "failed";
      const took = typeof p.elapsedMs === "number" ? ` in ${formatElapsed(p.elapsedMs)}` : "";
      const label = str(p.label) || str(p.feature);
      const about = label ? ` (${plainCallName(label)})` : "";
      return line(stageOf(str(p.stage)), "model", failed ? "failed" : "done", failed ? `The AI call failed${about}.` : `The AI answered${took}${about}.`, failed ? str(p.error) || undefined : undefined);
    }
    case "steering.paused":
      return line("coding", "step", "info", "The build was paused from the chat.");
    case "steering.stopped":
      return line("coding", "step", "info", "The build was stopped from the chat.");
    case "steering.routed":
      return line("coding", "step", "info", p.buildState === "building" || p.buildState === "verifying" ? "Your message was passed to the build." : p.buildState === "waiting" ? "Your message was saved. The build is not running." : "Your message was read.");
    case "steering.scope_updated":
      return line("planning", "step", "done", "The plan was updated from your message.");
    case "steering.welcome_back":
      return line("system", "step", "info", "Picked up where the project left off.");
    case "model.answer.checked": {
      const problems = Number(p.problemCount) || 0;
      const label = str(p.label) ? ` (${plainCallName(str(p.label))})` : "";
      return p.accepted === true
        ? line(stageOf(str(p.stage)), "check", "done", `The answer was accepted${label}.`)
        : line(stageOf(str(p.stage)), "check", "rejected", `The answer was rejected: ${count(problems, "problem")}${label}. Asking again.`, list(p.firstProblems)[0], list(p.firstProblems).join("\n"));
    }
    case "build.phase0":
      return line("setup", "check", p.status === "failed" || p.status === "held" ? "failed" : "done", `Setup checks: ${outcome(str(p.status))}.`);
    case "build.project_prepared":
      return line("setup", "file", "done", `Prepared the project (${count(files.length, "file")}).`);
    case "build.wave_scheduled": {
      const tasks = list(p.waveTaskIds);
      const titled = tasks.map((id) => named(id, names.task, "")).filter(Boolean);
      return line("coding", "step", "started", `Starting ${count(tasks.length, "build step")}${titled.length > 0 ? `: ${titled.join(", ")}` : ""}.`);
    }
    case "build.task_started":
      return line("coding", "task", "started", `${task}: started${typeof p.attemptNumber === "number" && p.attemptNumber > 1 ? ` (attempt ${String(p.attemptNumber)})` : ""}.`);
    case "build.task_blocked":
      return line("coding", "task", "waiting", `${task} waits for ${list(p.blockedBy).length > 0 ? stepNames(list(p.blockedBy)) : "another step"}.`);
    case "build.task_debug": {
      // This event carries many kinds of debugging data. Only a known reason for not starting a task becomes a line.
      const code = str(p.reason);
      const why = TASK_NOT_STARTED[code] ?? (code.startsWith("allowance_") ? "your AI plan's allowance is nearly used up" : null);
      return why === null ? null : line("coding", "task", "waiting", `${task} is on hold: ${why}.`, words(code));
    }
    case "build.task_held":
      return line("coding", "task", "waiting", `${task} is on hold.`, reason || undefined);
    case "build.task_red_before_green":
      return line("checking", "check", "done", `${task}: the new checks fail before the code is written, as they should.`);
    case "build.check_executed": {
      const passed = p.status === "pass";
      return line("checking", "check", passed ? "done" : "failed", `${task}: a check ${passed ? "passed" : p.status === "fail" ? "failed" : words(p.status) || "failed"}.`, passed ? undefined : str(p.failure) === "assertion" ? "The result was not what the check expected." : words(p.failure) || undefined, passed ? undefined : str(p.detail) || undefined);
    }
    case "build.task_audit":
      return line("checking", "check", p.passed === true ? "done" : "failed", p.passed === true ? `${task}: code review passed.` : `${task}: code review found ${count(Number(p.findingsCount) || 0, "problem")}.`);
    case "build.task_verified":
      return line("checking", "check", p.accepted === true ? "done" : "rejected", p.accepted === true ? `${task} passed its checks.` : `${task} did not pass its checks.`);
    case "build.task_accepted":
      return line("coding", "task", "done", `${task}: done.`);
    case "build.task_failed":
      return line("coding", "task", "failed", `${task} failed.`, reason || undefined);
    case "build.typecheck_failed":
      return line("checking", "check", "failed", `${task}: the type check failed.`, undefined, str(p.errors) || undefined);
    case "build.permission_requested":
      return line("coding", "permission", "waiting", `${task} asks to use ${str(p.tool) || "a tool"}.`, str(p.detail) || undefined);
    case "build.permission_decided":
      return line("coding", "permission", "done", p.decision === "allow" ? "You allowed the request." : "You refused the request.");
    case "build.unguarded_setup":
      return line("setup", "step", "info", str(p.message));
    case "build.install_needs_permission":
      return line("setup", "permission", "waiting", "Installing packages needs your permission.", str(p.detail) || undefined);
    case "build.install_started":
      return line("setup", "step", "started", `Installing packages (${str(p.manager) || "pnpm"})...`);
    case "build.install_completed":
      return p.ok === false
        ? line("setup", "problem", "failed", "Package install finished with errors.", undefined, str(p.detail) || undefined)
        : line("setup", "step", "done", `Packages installed (${str(p.manager) || "pnpm"}${typeof p.durationMs === "number" ? `, ${String(Math.max(1, Math.round(p.durationMs / 1000)))}s` : ""}).`);
    case "build.install_failed":
      return line("setup", "problem", "failed", "Installing packages failed.", undefined, str(p.detail) || undefined);
    case "assumption.recorded":
      return line("coding", "step", "info", `${task} recorded a ${str(p.impact) || "low"}-impact assumption: ${str(p.topic) || "detail"}.`, str(p.assumption) || undefined);
    case "build.task_test_dropped":
      return line("coding", "problem", "done", `Removed a test that still failed: ${str(p.file)}.`, "The plan's own checks judge this task.", str(p.detail) || undefined);
    case "build.wiring_started":
      return line("merging", "step", "started", "Connecting the new parts to the app.");
    case "build.wiring_done":
      return line("merging", "merge", "done", `Connected the new parts (${count(files.length, "file")}).`);
    case "build.wiring_rejected":
      return line("merging", "merge", "rejected", "Connecting the new parts did not work.", str(p.problem) || undefined);
    case "build.wiring_skipped":
      return line("merging", "step", "info", "Nothing to connect.", reason || undefined);
    case "build.journey":
      return p.status === "passed"
        ? line("checking", "check", "done", `Used "${str(p.title)}" in the app: it works.`)
        : p.status === "failed"
          ? line("checking", "check", "failed", `Used "${str(p.title)}" in the app: it does not work.`, str(p.detail) || undefined)
          : p.pending === true
            ? line("checking", "check", "info", `"${str(p.title)}" is not tried yet. It is used once the whole app is put together.`)
            : line("checking", "check", "info", `"${str(p.title)}" could not be tried in the app.`, str(p.detail) || undefined);
    case "build.repair_started":
      return line("checking", "step", "started", "Fixing a problem the final check found.", str(p.finding) || undefined);
    case "build.repair_done":
      return line("checking", "step", "done", "A problem the final check found was fixed; checking again.", str(p.finding) || undefined);
    case "build.repair_rejected":
      return line("checking", "step", "rejected", "A fix for the final check was not kept.", str(p.problem) || undefined);
    case "build.repair_skipped":
      return line("checking", "problem", "info", "Problems were not fixed: the spending limit is reached.");
    case "build.rules_advisory":
      return line("checking", "check", "info", `Advice: ${count(Array.isArray(p.rules) ? p.rules.length : 0, "general rule")} for this feature ${Array.isArray(p.rules) && p.rules.length === 1 ? "has" : "have"} no passing check.`);
    case "build.merge_started":
      return line("merging", "merge", "started", `${feature}: resolving a merge conflict in ${count(files.length, "file")}.`);
    case "build.merge_resolved":
      return line("merging", "merge", "done", `${feature}: merge conflict resolved.`);
    case "build.merge_rejected":
      return line("merging", "merge", "rejected", `${feature}: the merge was not accepted.`, str(p.problem) || undefined);
    case "build.feature_landed":
      return line("merging", "merge", p.done === false ? "info" : "done", p.done === false ? `${feature} is merged but not finished.` : `${feature} is finished and merged.`, list(p.failedConditions).join(", ") || undefined);
    case "build.feature_refused":
      return line("merging", "problem", "rejected", `${feature} was not merged.`, reason || undefined);
    case "build.landed":
      return line("merging", "merge", "done", `The work is in your branch${str(p.targetBranch) ? ` ${str(p.targetBranch)}` : ""}.`);
    case "build.landing_undone":
      return line("merging", "merge", "info", "Putting the work into your branch was undone.");
    case "build.runtime_degraded":
      return line("coding", "problem", "info", "The coding tool is not fully available.", str(p.notice) || reason || undefined);
    case "build.other_branch":
      return line("setup", "step", "info", `Your folder is on the branch ${str(p.branch)}. This build goes on from ${str(p.base)}, so commits made only on ${str(p.branch)} are not in it.`);
    case "build.baseline_excluded":
      return line("setup", "step", "info", `Left ${count(files.length, "file")} of yours out of the starting point.`);
    case "build.rate_limit_wait":
      return line("coding", "step", "waiting", "Waiting for your AI connection's limit to reset.");
    case "build.paused":
      return line("coding", "step", "info", "The build is paused.", reason || undefined);
    case "build.stopped":
      return line("coding", "step", "info", "The build stopped.", reason || undefined);
    case "build.failed":
      return line("coding", "step", "failed", "The build stopped with an error.", reason || undefined);
    case "recovery.unexpected_end":
      return line("setup", "step", "info", "EF was not closed properly last time.", str(p.message) || undefined);
    case "build.completed": {
      if (p.status === "failed") return line("coding", "step", "failed", "The build finished with failures.");
      const held = Array.isArray(p.heldTaskIds) ? p.heldTaskIds.length : 0;
      if (p.status === "paused" && held > 0) return line("coding", "step", "waiting", `The build stopped early: ${count(held, "build step")} waiting.`);
      if (p.status === "paused") return line("coding", "step", "info", "The build is paused.");
      if (p.status === "stopped") return line("coding", "step", "info", "The build stopped.");
      return line("coding", "step", "done", "The build finished.");
    }
    case "sweep.progress":
      return line("audit", "step", "info", `Checking the whole project: ${words(p.phase) || words(p.kind)}`, undefined, str(p.detail) || undefined);
    case "sweep.verified":
      return line("audit", "check", "done", "A project-wide fix passed its checks.");
    case "sweep.failed":
      return line("audit", "check", "failed", "A project-wide check failed.", reason || undefined);
    case "sweep.landed":
      return line("audit", "merge", "done", "A project-wide fix was merged.");
    case "brownfield.scan.started":
      return line("audit", "step", "started", "Scanning your existing code.");
    case "brownfield.scan.completed":
      return line("audit", "step", "done", "Finished scanning your existing code.");
    case "brownfield.service.failed":
      return line("audit", "problem", "failed", SCAN_TEXT.failed, str(p.error) || reason || undefined);
    case "brownfield.step.failed":
      return line("audit", "problem", "failed", "One part of reading your code failed.", str(p.error) || reason || undefined);
    case "brownfield.xray.updated":
      return line("audit", "step", "info", "The project map was updated.");
    case "brownfield.today.drifted":
      return line("audit", "step", "info", "Your code has changed since the last scan.");
    case "brownfield.test_health.completed":
      return line("audit", "check", "done", "Finished running your existing tests.");
    case "brownfield.l2.estimated":
      return line("audit", "step", "info", "Estimated the cost of a deeper scan.");
    case "planning.repair.spend_unknown":
      return line("planning", "problem", "info", "The cost of fixing the plan is not known yet.");
    case "planning.repair.route_adapter_added":
    case "planning.repair.leaf_group_renamed":
    case "planning.repair.contract_task_added":
      return line("planning", "step", "done", "Fixed a gap in the plan automatically.");
    case "planning.repair.no_progress":
      return line("planning", "problem", "info", "Fixing the plan made no progress on this pass.");
    case "brownfield.service.started":
      return line("audit", "step", "started", SCAN_TEXT.started);
    case "brownfield.service.completed":
      return line("audit", "step", "done", SCAN_TEXT.completed);
    case "brownfield.service.cancelled":
      return line("audit", "step", "info", SCAN_TEXT.cancelled);
    case "brownfield.index.started":
      return line("audit", "step", "started", "Indexing the code.");
    case "brownfield.index.completed":
      return line("audit", "step", "done", `Indexed ${count(Number(p.indexedFiles) || 0, "file")}.`);
    case "brownfield.debt.started":
      return line("audit", "step", "started", "Looking for existing problems.");
    case "brownfield.debt.recorded":
      return line("audit", "step", "done", `Recorded ${count(Number(p.open) || 0, "existing problem")}.`);
    case "brownfield.assets.recorded":
      return line("audit", "step", "done", `Listed ${count(Number(p.count) || 0, "asset")}.`);
    case "brownfield.conventions.captured":
      return line("audit", "step", "done", "Noted how your code is written.");
    case "brownfield.names.seeded":
      return line("audit", "step", "done", "Noted the names your code uses.");
    case "brownfield.test_health.started":
      return line("audit", "check", "started", "Running your existing tests.");
    case "brownfield.test_health.skipped":
      return line("audit", "check", "info", "Your existing tests were not run.", str(p.reason) || undefined);
    case "brownfield.rescan.skipped":
      return line("audit", "step", "info", "Nothing changed since the last scan.");
    case "recovery.build_waiting":
      return line("system", "step", "waiting", "An interrupted build is waiting for you to resume it.");
    case "recovery.pipeline_resumed":
      return line("system", "step", "info", "Planning resumed after a restart.");
    case "recovery.pipeline_resume_failed":
      return line("system", "problem", "failed", "Planning could not resume after a restart.", reason || undefined);
    case "recovery.turn_resumed":
      return line("system", "step", "info", "A chat reply resumed after a restart.");
    case "recovery.turn_failed":
      return line("system", "problem", "failed", "A chat reply could not be resumed after a restart.", reason || undefined);
    case "recovery.gave_up":
      return line("system", "problem", "failed", "Some work could not be recovered after a restart.", reason || undefined);
    case "recovery.report":
      return line("system", "step", "info", "Checked for unfinished work after a restart.");
    default:
      if (type.startsWith("combination.")) return line("audit", "step", "info", `Combination check: ${words(type.slice("combination.".length).replaceAll(".", " "))}.`);
      return null;
  }
}

/**
 * The feed entry for one event. Null when there is nothing to show. An event with no sentence comes back hidden, so it
 * is kept and can be noticed instead of silently lost.
 */
export function describeActivity(type: string, payload: unknown, names: ActivityNames = {}): ActivityDraft | null {
  if (IGNORED_ACTIVITY_EVENTS.includes(type)) return null;
  const p = (typeof payload === "object" && payload !== null ? payload : {}) as Payload;
  const found = sentence(type, p, names);
  if (!found) {
    const silent = type === "pipeline.stage" || type === "pipeline.activity" || type === "discovery.card" || type === "build.task_debug" || type.startsWith("chat.") || type.startsWith("discovery.");
    return silent ? null : { stage: "system", kind: "step", status: "info", text: type, hidden: true };
  }
  const attempt = typeof p.attemptNumber === "number" ? p.attemptNumber : typeof p.attempt === "number" ? p.attempt : undefined;
  return {
    ...found,
    text: short(found.text),
    ...(found.reason ? { reason: short(found.reason) } : {}),
    ...(found.detail ? { detail: short(found.detail, 4_000) } : {}),
    ...(str(p.taskId) ? { taskId: str(p.taskId) } : {}),
    ...(attempt !== undefined && Number.isInteger(attempt) ? { attempt } : {}),
    ...(typeof p.index === "number" && typeof p.total === "number" ? { step: { index: p.index, total: p.total } } : {}),
    ...(typeof p.partIndex === "number" && typeof p.partTotal === "number" ? { step: { index: p.partIndex, total: p.partTotal } } : {}),
    // Where a check's whole output is kept, so the task drawer can read it in parts.
    ...(type === "build.check_executed" && str(p.artifactId) ? { artifactId: str(p.artifactId) } : {}),
    ...(str(p.path) ? { path: str(p.path) } : {}),
    ...(str(p.model) ? { model: str(p.model) } : {}),
    ...(typeof p.elapsedMs === "number" ? { durationMs: p.elapsedMs } : {}),
    ...(typeof p.costMicroUsd === "number" ? { costMicroUsd: p.costMicroUsd } : {}),
  };
}
