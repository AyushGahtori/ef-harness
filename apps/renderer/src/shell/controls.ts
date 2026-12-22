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
}

const said = (ok: unknown, yes: string, reply: ControlReply, no: string): Outcome =>
  ok
    ? { ok: true, message: yes }
    : { ok: false, message: typeof reply.reason === "string" ? reply.reason : typeof reply.message === "string" ? reply.message : no };

const read = (name: string): Control => ({ working: "Loading…", keep: name, result: () => ({ ok: true, message: "" }) });

export const CONTROL_METHODS = [
  "inbox.resolve",
  "models.roles.get",
  "models.roles.set",
  "planning.effort.get",
  "planning.effort.set",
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
] as const;

export type ControlMethod = (typeof CONTROL_METHODS)[number];

export const CONTROLS: Readonly<Record<ControlMethod, Control>> = {
  "inbox.resolve": { working: "Sending…", result: (r) => said(r.resolved, "Answer sent.", r, "The answer was not accepted.") },
  "models.roles.get": read("models.roles.get"),
  "models.roles.set": { working: "Saving…", keep: "models.roles.get", then: ["models.roles.get"], result: () => ({ ok: true, message: "Saved. Used from the next model call." }) },
  "planning.effort.get": read("planning.effort.get"),
  "planning.effort.set": { working: "Saving…", keep: "planning.effort.get", result: () => ({ ok: true, message: "Saved. Used from the next model call." }) },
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
  "undo.execute": { working: "Undoing…", then: ["undo.list"], result: (r) => said(r.undone ?? r.ok, "Undone.", r, "Nothing was undone.") },
  "ship.readiness": read("ship.readiness"),
  "landing.status": read("landing.status"),
  "landing.preflight": read("landing.preflight"),
  "landing.execute": { working: "Merging…", then: ["landing.status"], result: (r) => said(r.ok, `Put into ${String(r.targetBranch)}.`, r, "Nothing was merged.") },
  "landing.undo": { working: "Undoing…", then: ["landing.status"], result: (r) => said(r.ok, `${String(r.targetBranch)} is back to how it was.`, r, "Nothing was undone.") },
  "combination.wave.start": { working: "Saving…", result: (r) => said(r.ok, "Marked as in progress.", r, "No fix could be marked.") },
  "combination.wave.pause": { working: "Pausing…", result: (r) => said(r.ok, "Paused.", r, "Not paused.") },
  "combination.blocker.resolve": { working: "Saving…", result: (r) => said(r.ok, "Marked as solved.", r, "Not saved.") },
  "project.openFolder": { working: "Opening…", result: (r) => said(r.opened, "Folder opened.", r, "The folder could not be opened.") },
  "project.archive": { working: "Archiving…", then: ["projects:refresh"], result: (r) => said(r.archived === true, "Archived.", r, "Not archived.") },
  "project.unarchive": { working: "Restoring…", then: ["projects:refresh"], result: (r) => said(r.archived === false, "Restored.", r, "Not restored.") },
  "project.delete": { working: "Removing…", then: ["projects:refresh"], result: (r) => said(r.deleted, "Removed from EF. Your project folder was not touched.", r, "Not removed.") },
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
