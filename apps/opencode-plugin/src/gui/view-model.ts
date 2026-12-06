import type { EfStatus, NeedsYouNotice, PanelId } from "../rpc.js";

/**
 * What the GUI and TUI parts show, as plain functions of the EF status, so the wording is tested without a window
 * (fusion plan section 5 D2: "EF · kitchen-app · Build · 4 workers · $1.82 · Inbox 2").
 */

/** The side panels, one per renderer `CENTER_TABS` surface (plan D8), in the renderer's tab order. */
export const PANEL_TITLES: Readonly<Record<PanelId, string>> = {
  office: "Office",
  board: "Board",
  canvas: "Canvas",
  "spec-plan": "Spec / Plan",
  preview: "Preview",
  ship: "Ship",
  diagnostics: "Diagnostics",
  projects: "All projects",
};

/** harnessd roles the EF settings page assigns a model to (apps/daemon `GATEWAY_ROLES`), with their labels. */
export const ROLE_LABELS: ReadonlyArray<{ readonly role: string; readonly label: string; readonly hint: string }> = [
  { role: "discoveryPrimary", label: "Discovery", hint: "Asks the questions and writes the spec." },
  { role: "discoveryStrongerReviewer", label: "Reviewer", hint: "Checks discovery answers before planning." },
  { role: "planner", label: "Planner", hint: "Turns the spec into the build plan." },
  { role: "architect", label: "Architect", hint: "Writes the architecture pack." },
  { role: "featurePlanner", label: "Feature planner", hint: "Splits features into work items." },
  { role: "taskAuthor", label: "Task author", hint: "Writes each task for the workers." },
  { role: "narrativeWriter", label: "Narrative writer", hint: "Writes the plan narrative." },
  { role: "worker", label: "Workers", hint: "Builds the tasks." },
];

const PHASE_LABELS: Readonly<Record<string, string>> = {
  idle: "Idle",
  discovery: "Discovery",
  questions: "Discovery",
  planning: "Planning",
  plan_ready: "Plan ready",
  plan_preview: "Plan ready",
  building: "Build",
  build: "Build",
  paused: "Paused",
  completed: "Done",
  failed: "Failed",
};

export function phaseLabel(phase: string | null): string | null {
  if (phase === null || phase.length === 0) return null;
  const known = PHASE_LABELS[phase];
  if (known) return known;
  const words = phase.replace(/[._-]+/g, " ").trim();
  return words.length > 0 ? words.charAt(0).toUpperCase() + words.slice(1) : null;
}

/** Dollars from harnessd's micro-USD counters, as "$1.82". */
export function formatSpend(microUsd: number | null): string | null {
  if (microUsd === null || !Number.isFinite(microUsd) || microUsd <= 0) return null;
  return `$${(microUsd / 1_000_000).toFixed(2)}`;
}

/** The `session.header` slot and TUI status line. Undefined status means the plugin has not answered yet. */
export function statusLine(status: EfStatus | undefined): string {
  if (!status) return "EF · starting backend…";
  if (!status.connected) return "EF · reconnecting to the backend…";
  if (status.projectId === null) return "EF · ready";
  const parts = ["EF", status.title ?? "project"];
  const phase = phaseLabel(status.phase);
  if (phase) parts.push(phase);
  if (status.workers > 0) parts.push(`${status.workers} ${status.workers === 1 ? "worker" : "workers"}`);
  const spend = formatSpend(status.spentMicroUsd);
  if (spend) parts.push(spend);
  if (status.needsYou > 0) parts.push(`Inbox ${status.needsYou}`);
  return parts.join(" · ");
}

export type PillTone = "success" | "warning" | "danger";

export interface PillView {
  readonly label: string;
  readonly tone?: PillTone;
}

/** The composer pill: the model team, coloured by what the project needs (plan D5). */
export function pillView(status: EfStatus | undefined, roles: Readonly<Record<string, string>>): PillView {
  const team = roles.discoveryPrimary ?? roles.planner ?? "default";
  const workers = roles.worker ?? "default";
  const label = `Team: ${team} · Workers: ${workers}`;
  if (!status || !status.connected) return { label, tone: "danger" };
  if (status.needsYou > 0) return { label, tone: "warning" };
  if (status.building) return { label, tone: "success" };
  return { label };
}

/** The desktop notification for a project that needs the person (plan section 15 C). */
export function notification(notice: NeedsYouNotice): { title: string; message: string } {
  return { title: `${notice.title} needs you`, message: notice.text };
}

/** Reads an EF status from an RPC answer or event; anything malformed reads as undefined. */
export function readStatus(value: unknown): EfStatus | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.connected !== "boolean" || typeof record.directory !== "string") return undefined;
  const text = (key: string): string | null => {
    const item = record[key];
    return typeof item === "string" ? item : null;
  };
  const count = (key: string): number => {
    const item = record[key];
    return typeof item === "number" && Number.isFinite(item) ? item : 0;
  };
  return {
    connected: record.connected,
    directory: record.directory,
    projectId: text("projectId"),
    title: text("title"),
    phase: text("phase"),
    workers: count("workers"),
    needsYou: count("needsYou"),
    spentMicroUsd: typeof record.spentMicroUsd === "number" ? record.spentMicroUsd : null,
    building: record.building === true,
    sequence: count("sequence"),
  };
}

export function readNotice(value: unknown): NeedsYouNotice | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.projectId !== "string" || typeof record.text !== "string") return undefined;
  return {
    projectId: record.projectId,
    title: typeof record.title === "string" ? record.title : "An EF project",
    reason: typeof record.reason === "string" ? record.reason : "question",
    text: record.text,
    sessionID: typeof record.sessionID === "string" ? record.sessionID : null,
  };
}

/** `models.roles.get` → `{ role: model }`, dropping anything that is not text. */
export function readRoles(value: unknown): Record<string, string> {
  const roles = value && typeof value === "object" ? (value as Record<string, unknown>).roles : undefined;
  const out: Record<string, string> = {};
  if (!roles || typeof roles !== "object") return out;
  for (const [role, model] of Object.entries(roles as Record<string, unknown>)) {
    if (typeof model === "string" && model.length > 0) out[role] = model;
  }
  return out;
}

/** The `openPanel` RPC event: a panel to show in this folder's session. */
export function readOpenPanel(value: unknown, panels: readonly string[]): { panel: PanelId; directory: string | null } | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.panel !== "string" || !panels.includes(record.panel)) return undefined;
  return { panel: record.panel as PanelId, directory: typeof record.directory === "string" ? record.directory : null };
}
