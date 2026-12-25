import type { DaemonView } from "./types.js";

export type ControlReply = Record<string, unknown>;

interface Outcome {
  readonly ok: boolean;
  readonly message: string;
}

interface Control {
  readonly working: string;
  /** What the button says afterwards. Without one the backend's answer was enough to call it done. */
  readonly result?: (reply: ControlReply) => Outcome;
  /** Keep the reply for the screen, under this name. */
  readonly keep?: string;
  /** Reads to run again once a change went through. */
  readonly then?: readonly (ControlMethod | "budget:refresh" | "projects:refresh")[];
  /** Run `then` after a refusal too. */
  readonly always?: boolean;
}

const said = (ok: unknown, yes: string, reply: ControlReply, no: string): Outcome =>
  ok
    ? { ok: true, message: yes }
    : { ok: false, message: typeof reply.reason === "string" ? reply.reason : typeof reply.message === "string" ? reply.message : no };

/** Why the build did not start, when the backend gave a reason. */
const why = (reply: ControlReply): string => (typeof reply.message === "string" ? ` ${reply.message}` : "");

const replanned = (r: ControlReply): Outcome =>
  said(r.triggered, typeof r.model === "string" ? `Planning started again with ${r.model}.` : "Planning started again.", r, "Planning did not restart.");

const firstLine = (reply: unknown): string => (typeof reply === "string" ? reply.split("\n")[0]! : "That did not work.");

const read = (name: string): Control => ({ working: "Loading…", keep: name, result: () => ({ ok: true, message: "" }) });

export const CONTROL_METHODS = [
  "discovery.answer",
  "inbox.resolve",
  "build.waiting",
  "build.retryTask",
  "build.leaveOutTask",
  "budget.raiseAndResume",
  "quick.state",
  "quick.answer",
  "quick.undo",
  "models.roles.get",
  "models.roles.set",
  "planning.effort.get",
  "planning.effort.set",
  "planning.web.set",
  "crew.get",
  "crew.set",
  "budget.setCap",
  "budget.setDailyCap",
  "resume.status",
  "resume.run",
  "plan.acceptWarnings",
  "undo.list",
  "undo.preview",
  "undo.execute",
  "ship.readiness",
  "landing.status",
  "landing.preflight",
  "landing.execute",
  "landing.undo",
  "combination.wave.start",
  "combination.wave.pause",
  "combination.blocker.resolve",
  "project.archive",
  "project.unarchive",
  "project.delete",
  "project.openFolder",
  "preview.start",
  "plan.leaveOutFeature",
  "plan.changeModel",
  "pipeline.stop",
  "backups.list",
  "backups.restore",
  "backups.newer",
  "backups.restoreNewer",
  "project.writeState",
  "project.useHere",
] as const;

export type ControlMethod = (typeof CONTROL_METHODS)[number];

export const CONTROLS: Readonly<Record<ControlMethod, Control>> = {
  "discovery.answer": { working: "Saving…", result: (r) => said(r.accepted, "Saved.", r, "Not saved.") },
  "inbox.resolve": { working: "Sending…", result: (r) => said(r.resolved, "Answer sent.", r, "The answer was not accepted.") },
  "build.waiting": read("build.waiting"),
  "build.retryTask": {
    working: "Starting…",
    keep: "build.retryTask",
    then: ["build.waiting"],
    result: (r) => {
      const later = `when the build is resumed.${why(r)}`;
      const words = typeof r.note === "string" ? `${r.note}${r.resumed ? "" : ` It starts ${later}`}` : r.resumed ? `Trying again with ${String(r.model)}.` : `It will use ${String(r.model)} ${later}`;
      return said(r.applied, words, r, "Nothing was changed.");
    },
  },
  "build.leaveOutTask": {
    working: "Checking…",
    keep: "build.leaveOutTask",
    then: ["build.waiting"],
    result: (r) => ({ ok: true, message: r.applied ? `Left out.${why(r)}` : "" }),
  },
  "budget.raiseAndResume": {
    working: "Saving…",
    then: ["build.waiting", "budget:refresh"],
    // The cap is saved even when the build does not start.
    always: true,
    result: (r) => said(r.resumed, "Cap raised. The build is going again.", r, "The cap is saved, but the build did not start."),
  },
  "quick.state": read("quick.state"),
  "quick.answer": {
    working: "Working…",
    then: ["quick.state", "undo.list"],
    result: (r) => said(r.ok, firstLine(r.reply), r, firstLine(r.reply)),
  },
  "quick.undo": { working: "Undoing…", then: ["quick.state"], result: (r) => said(r.ok, firstLine(r.reply), r, firstLine(r.reply)) },
  "models.roles.get": read("models.roles.get"),
  "models.roles.set": { working: "Saving…", keep: "models.roles.get", then: ["models.roles.get"], result: () => ({ ok: true, message: "Saved. Used from the next model call." }) },
  "planning.effort.get": read("planning.effort.get"),
  "planning.effort.set": { working: "Saving…", keep: "planning.effort.get", result: () => ({ ok: true, message: "Saved. Used from the next model call." }) },
  "planning.web.set": { working: "Saving…", keep: "planning.effort.get", result: () => ({ ok: true, message: "Saved." }) },
  "crew.get": read("crew.get"),
  "crew.set": { working: "Saving…", keep: "crew.get", result: () => ({ ok: true, message: "Saved. Used by the next build step." }) },
  "budget.setCap": { working: "Saving…", then: ["budget:refresh"], result: () => ({ ok: true, message: "Project limit saved." }) },
  "budget.setDailyCap": { working: "Saving…", then: ["budget:refresh"], result: () => ({ ok: true, message: "Daily limit saved." }) },
  "resume.status": read("resume.status"),
  "resume.run": {
    working: "Starting…",
    then: ["resume.status"],
    result: (r) => said(r.resumed, typeof r.message === "string" ? r.message : "Started.", r, "Nothing was restarted."),
  },
  "plan.acceptWarnings": { working: "Accepting…", result: () => ({ ok: true, message: "Warnings accepted." }) },
  "undo.list": read("undo.list"),
  "undo.preview": read("undo.preview"),
  "undo.execute": { working: "Undoing…", then: ["undo.list"], result: (r) => said(r.undone ?? r.ok, "Undone. Your folder changes when you put the build in it, on the Ship tab.", r, "Nothing was undone.") },
  "ship.readiness": read("ship.readiness"),
  "landing.status": read("landing.status"),
  "landing.preflight": read("landing.preflight"),
  "landing.execute": { working: "Merging…", then: ["ship.readiness", "landing.status"], result: (r) => said(r.ok, `Put into ${String(r.targetBranch)}.`, r, "Nothing was merged.") },
  "landing.undo": { working: "Undoing…", then: ["ship.readiness", "landing.status"], result: (r) => said(r.ok, `${String(r.targetBranch)} is back to how it was.`, r, "Nothing was undone.") },
  "combination.wave.start": { working: "Saving…", result: (r) => said(r.ok, "Marked as in progress.", r, "No fix could be marked.") },
  "combination.wave.pause": { working: "Pausing…", result: (r) => said(r.ok, "Paused.", r, "Not paused.") },
  "combination.blocker.resolve": { working: "Saving…", result: (r) => said(r.ok, "Marked as solved.", r, "Not saved.") },
  "project.openFolder": { working: "Opening…", result: (r) => said(r.opened, "Folder opened.", r, "The folder could not be opened.") },
  "project.archive": { working: "Archiving…", then: ["projects:refresh"], result: (r) => said(r.archived === true, "Archived.", r, "Not archived.") },
  "project.unarchive": { working: "Restoring…", then: ["projects:refresh"], result: (r) => said(r.archived === false, "Restored.", r, "Not restored.") },
  "project.delete": { working: "Removing…", then: ["projects:refresh"], result: (r) => said(r.deleted, "Removed from EF. Your project folder was not touched.", r, "Not removed.") },
  "plan.leaveOutFeature": { working: "Starting…", result: replanned },
  "plan.changeModel": { working: "Starting…", result: replanned },
  "pipeline.stop": { working: "Stopping…", result: (r) => said(r.stopped, "Planning stopped.", r, "Nothing was running.") },
  "backups.list": read("backups.list"),
  "backups.restore": { working: "Restoring…", then: ["backups.list"], result: (r) => said(r.restored, typeof r.note === "string" ? `Restored. ${r.note}` : "Restored.", r, "Nothing was restored.") },
  "backups.newer": read("backups.newer"),
  "backups.restoreNewer": { working: "Restoring…", then: ["backups.newer"], result: (r) => said(r.restored, `Restored. The newer data was kept in the backups folder.${typeof r.note === "string" ? ` ${r.note}` : ""}`, r, "Nothing was restored.") },
  "project.writeState": read("project.writeState"),
  "project.useHere": {
    working: "Taking over…",
    keep: "project.useHere",
    result: (r) => said(r.writable, "This window has the project now.", r, "The other window still has the project. Close it first."),
  },
  "preview.start": {
    working: "Starting the preview…",
    keep: "preview.start",
    result: (r) => said(r.url, `Preview running at ${String(r.url)}`, r, "No preview could be started."),
  },
};

/** A button's command for one backend call. The parameters are part of the name, so two rows never share a result. */
export function control(method: ControlMethod, params: ControlReply = {}): `control:${string}` {
  return `control:${method} ${JSON.stringify(params)}`;
}

export function parseControl(command: string): { method: ControlMethod; params: ControlReply } | null {
  if (!command.startsWith("control:")) return null;
  const space = command.indexOf(" ");
  if (space < 0) return null;
  const method = command.slice("control:".length, space) as ControlMethod;
  if (!(CONTROL_METHODS as readonly string[]).includes(method)) return null;
  return { method, params: JSON.parse(command.slice(space + 1)) as ControlReply };
}

/** A reply read earlier for the project on screen, or null. Another project's answer is never shown. */
export function replyOf(view: DaemonView, name: ControlMethod): ControlReply | null {
  const kept = view.replies?.[name];
  return kept && kept.projectId === (view.projectInfo?.projectId ?? "") ? kept.body : null;
}
