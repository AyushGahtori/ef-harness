import type { BackendState, BudgetStatus, DiscoveryState, EfStatus, LaunchFailureCode, ModelAccess, NeedsYouNotice, PanelId, StoppedRun } from "../rpc.js";
import { stageChipLabel } from "./stage-picker.js";

/**
 * What the GUI and TUI parts show, as plain functions of the EF status, so the wording and the state machine are
 * tested without a window (fusion plan section 5 D2: "EF · kitchen-app · Build · 4 workers · $1.82 · Inbox 2").
 */

/** The side panels, one per renderer `CENTER_TABS` surface (plan D8), in the renderer's tab order. */
export const PANEL_TITLES: Readonly<Record<PanelId, string>> = {
  center: "EF Center",
  office: "Office",
  board: "Board",
  canvas: "Canvas",
  "spec-plan": "Spec / Plan",
  preview: "Preview",
  ship: "Ship",
  diagnostics: "Diagnostics",
  projects: "All projects",
  xray: "X-Ray",
  combination: "Combination",
  swarm: "Reef",
  connections: "Connections",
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

/** What a project the owner asked to only plan says once the plan is finished, and what its start button says. */
export const PLAN_ONLY_TEXT = "Plan finished. No code will be written";
export const BUILD_LATER = "Build this plan";

const PHASE_LABELS: Readonly<Record<string, string>> = {
  plan_only: PLAN_ONLY_TEXT,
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
  planning_stopped: "Planning stopped · Retry",
  build_stopped: "Build stopped",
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

/** Dollars already in USD, as "$10.00". */
export function formatUsd(usd: number): string {
  return `$${usd.toFixed(2)}`;
}

/** Local wall-clock HH:MM for a cache stamp. Two-digit fields, so 09:05 never reads as 9:5. */
export function formatClock(epochMs: number): string {
  const at = new Date(epochMs);
  return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
}

/** The `session.header` slot and TUI status line. Undefined status means the plugin has not answered yet. */
export function statusLine(status: EfStatus | undefined): string {
  if (!status) return "EF · starting backend…";
  if (!status.connected) return "EF · reconnecting to the backend…";
  if (status.projectId === null) return "EF · ready";
  const parts = ["EF", status.title ?? "project"];
  const phase = phaseLabel(status.phase);
  if (phase) parts.push(phase);
  // The project stage shows only once harnessd has answered for discovery, so the line is unchanged until then.
  if (status.discovery) parts.push(status.discovery.stageLabel);
  if (status.workers > 0) parts.push(`${status.workers} ${status.workers === 1 ? "worker" : "workers"}`);
  const spend = formatSpend(status.spentMicroUsd);
  if (spend) parts.push(spend);
  if (status.needsYou > 0) parts.push(`Inbox ${status.needsYou}`);
  if (status.m1Degraded) parts.push("m1 offline");
  return parts.join(" · ");
}

export type HeaderKind = "starting" | "restored" | "ready" | "reconnecting" | "failed" | "busy";

/** The header while harnessd is up but did not answer a status read lately: working, not starting (B8). */
export const BUSY_TEXT = "EF backend busy…";

export interface HeaderView {
  readonly kind: HeaderKind;
  readonly text: string;
  /** True while the backend is starting: the slot shows a subtle spinner. */
  readonly busy?: boolean;
}

/** The one calm launch state, shown while the backend starts (including automatic retries). No attempt counter. */
export const STARTING_TEXT = "Starting EF Harness…";

/**
 * The header slot: exactly one of starting, restored, ready, reconnecting, retrying or failed. Never empty.
 * `restored` is the last live status of this folder, read from the paint cache, shown until the first live answer.
 */
export function headerView(input: {
  readonly live: EfStatus | undefined;
  readonly restored: { readonly status: EfStatus; readonly savedAt: number } | undefined;
}): HeaderView {
  const { live, restored } = input;
  // Harnessd answered the status but its reads are timing out: it is busy, so do not say it is starting (B8).
  if (live?.busy === true) return { kind: "busy", text: BUSY_TEXT, busy: true };
  if (live?.connected) return { kind: "ready", text: statusLine(live) };
  if (!live && restored) return restoredView(restored.status, restored.savedAt, "reconnecting");
  if (live && restored) {
    return restoredView(restored.status, restored.savedAt, live.backend.state === "failed" ? "backend failed" : "reconnecting");
  }
  const backend = live?.backend;
  // Before the first answer, and while the backend starts or retries after a failed attempt: one calm state.
  if (!live) return { kind: "starting", text: STARTING_TEXT, busy: true };
  if (backend?.state === "failed") return { kind: "failed", text: "EF · backend failed to start" };
  if (backend?.state === "retrying" || backend?.state === "starting" || backend?.state === "idle") {
    return { kind: "starting", text: backend.step ?? STARTING_TEXT, busy: true };
  }
  return { kind: "reconnecting", text: statusLine(live) };
}

function restoredView(status: EfStatus, savedAt: number, suffix: string): HeaderView {
  const head = status.title ? `EF · ${status.title}` : "EF";
  return { kind: "restored", text: `${head} · Restored from ${formatClock(savedAt)} · ${suffix}` };
}

export type PillTone = "success" | "warning" | "danger";

export interface PillView {
  readonly label: string;
  readonly tone?: PillTone;
}

/** The composer pill: the model team, the spend against the limit, and a park notice; coloured by what the project needs. */
export function pillView(status: EfStatus | undefined, roles: Readonly<Record<string, string>>): PillView {
  const team = roles.discoveryPrimary ?? roles.planner ?? "default";
  const workers = roles.worker ?? "default";
  const base = `Team: ${team} · Workers: ${workers}`;
  if (status?.budget.parked) {
    return { label: `Parked: budget · ${budgetText(status.budget)} · ${base}`, tone: "danger" };
  }
  const label = status && status.connected && status.budget.usdLimit !== null ? `${base} · ${budgetText(status.budget)}` : base;
  if (!status || !status.connected) return { label, tone: "danger" };
  if (status.needsYou > 0) return { label, tone: "warning" };
  if (status.building) return { label, tone: "success" };
  return { label };
}

/** The stage chip's label: the stage's name, or the default stage marked as one until harnessd reports (never "loading"). */
export function stagePillLabel(discovery: DiscoveryState | null | undefined): string {
  return stageChipLabel(discovery);
}

/** The Autopilot pill: on is success-toned, a halt at a must-ask is a warning, off has no tone. */
export function autopilotPillView(discovery: DiscoveryState | null | undefined): PillView {
  if (!discovery) return { label: "Autopilot: loading" };
  if (discovery.autopilot.halted) {
    return { label: "Autopilot paused at a must-ask question", tone: "warning" };
  }
  return discovery.autopilot.enabled ? { label: "Autopilot on", tone: "success" } : { label: "Autopilot off" };
}

/** The accept-all pill: how many recommended answers are open, and that must-ask questions stay open. */
export function acceptPillView(discovery: DiscoveryState | null | undefined): PillView {
  if (!discovery || discovery.recommendedOpen === 0) return { label: "Accept recommended" };
  const count = `Accept ${discovery.recommendedOpen} recommended`;
  return { label: discovery.mustAskOpen > 0 ? `${count} · ${discovery.mustAskOpen} must-ask open` : count };
}

/** The project badge line: phase, workers running, and the count that needs the person. Live from `projects.summary`. */
export function projectBadgeLine(input: { readonly phase: string | null; readonly workers: number; readonly needsYou: number }): string {
  const parts = [phaseLabel(input.phase) ?? "Project"];
  parts.push(`${input.workers} ${input.workers === 1 ? "worker" : "workers"} running`);
  parts.push(`${input.needsYou} needs you`);
  return parts.join(" · ");
}

/** "$1.82 of $10.00" when a limit is set; the spend alone when there is no limit. */
export function budgetText(budget: BudgetStatus): string {
  return budget.usdLimit === null ? formatUsd(budget.usdSpent) : `${formatUsd(budget.usdSpent)} of ${formatUsd(budget.usdLimit)}`;
}

/** The desktop notification for a project that needs the person (plan section 15 C). */
export function notification(notice: NeedsYouNotice): { title: string; message: string } {
  return { title: `${notice.title} needs you`, message: notice.text };
}

export type GateState = "loading" | "gate" | "ready";

/**
 * "Connect a model to start": `gate` only when every source is known and empty (no role models, no connections, no
 * host models). Until the first answer from each source the state is `loading`, so the gate never flickers.
 */
export function modelGate(input: { readonly status: EfStatus | undefined; readonly hostModels: number | undefined }): GateState {
  const { status, hostModels } = input;
  if (!status || !status.models.known || hostModels === undefined) return "loading";
  if (status.models.roleModels > 0 || status.models.connections > 0 || hostModels > 0) return "ready";
  return "gate";
}

export interface BannerItem {
  readonly id: "backend" | "gate" | "budget" | "stopped";
  readonly tone: "danger" | "warning" | "info";
  readonly title: string;
  readonly detail: string;
  /** "none" for a status line that offers no button. */
  readonly action: "retry" | "retry_run" | "show_plan" | "focus_plan" | "connect" | "budget" | "none";
  /** True while something is starting: the line shows a subtle spinner. */
  readonly busy?: boolean;
}

const LAUNCH_HINT: Readonly<Record<LaunchFailureCode, string>> = {
  missing_node: "Install Node.js, then press Retry.",
  missing_entry: "Reinstall EF Harness, then press Retry.",
  port_busy: "Press Retry once the other program is closed.",
  timeout: "Press Retry. If it fails again, read the backend log.",
  spawn_failed: "Press Retry.",
  profile_mismatch: "Run ef stop in a terminal, then ef.",
  newer_data: "After updating, press Retry.",
  unknown: "Press Retry.",
};

/**
 * The red startup banner: only for a real failure, the `failed` state (automatic retries exhausted, or a hard error such as
 * a missing Node.js). It names the reason and offers Retry. While the backend is starting or retrying, there is no red
 * banner: see `launchingBanner`.
 */
export function backendBanner(backend: BackendState): BannerItem | undefined {
  if (backend.state !== "failed") return undefined;
  const code = backend.code ?? "unknown";
  return {
    id: "backend",
    tone: "danger",
    title: "EF could not start its backend",
    detail: `${backend.reason ?? "Unknown reason."} ${LAUNCH_HINT[code]}`,
    action: "retry",
  };
}

/** The calm window-level state while the backend starts or retries: one info line with a spinner, no button, no counter. */
export function launchingBanner(backend: BackendState): BannerItem | undefined {
  if (backend.state !== "starting" && backend.state !== "retrying" && backend.state !== "idle") return undefined;
  return { id: "backend", tone: "info", title: STARTING_TEXT.replace(/…$/, ""), detail: backend.step ?? "", action: "none", busy: true };
}

/** How bad a backend state is, for picking the one banner to show when several folders report one. */
const BACKEND_RANK: Readonly<Record<BackendState["state"], number>> = { idle: 0, ready: 0, starting: 1, retrying: 2, failed: 3 };

/** The backend state to show at window level: the worst across every folder that has reported one. */
export function worstBackend(backends: readonly BackendState[]): BackendState | undefined {
  let worst: BackendState | undefined;
  for (const backend of backends) {
    if (worst === undefined || BACKEND_RANK[backend.state] > BACKEND_RANK[worst.state]) worst = backend;
  }
  return worst;
}

export interface BannerLayout {
  /** Shown at window level, whether or not an EF session is open. */
  readonly window: readonly BannerItem[];
  /** Shown only while the current session's project needs them. */
  readonly session: readonly BannerItem[];
}

/**
 * Where each banner renders (P0.3.3). The backend banner is window-level: a failed or retrying launch shows even with no
 * EF session open. The model gate and the budget park belong to one project, so they show only for the current session.
 */
export function layoutBanners(input: {
  readonly backends: readonly BackendState[];
  readonly session:
    | { readonly gate: boolean; readonly budget: BudgetStatus | undefined; readonly stopped?: StoppedRun | null; readonly planShown?: boolean; readonly planOnly?: boolean }
    | undefined;
  readonly now: number;
}): BannerLayout {
  const backend = worstBackend(input.backends);
  const window = backend ? [backendBanner(backend) ?? launchingBanner(backend)].filter((item): item is BannerItem => item !== undefined) : [];
  const session: BannerItem[] = [];
  if (input.session?.gate) session.push(gateBanner());
  const budget = input.session?.budget ? budgetBanner(input.session.budget) : undefined;
  if (budget) session.push(budget);
  if (input.session?.stopped) session.push(stoppedBanner(input.session.stopped, input.session.planShown === true, input.session.planOnly === true));
  return { window, session };
}

/**
 * A planning run that stopped, with the Retry that continues it. It stays until the run moves on. A saved plan whose form
 * is already in this chat says so: "Plan shown in chat", and its button points there instead of posting another (B8).
 */
export function stoppedBanner(stopped: StoppedRun, planShown = false, planOnly = false): BannerItem {
  const stage = stopped.stage.replaceAll("_", " ");
  const saved = stopped.error === null && stopped.stage === "plan_preview";
  if (saved && planShown) {
    return {
      id: "stopped",
      tone: "info",
      title: "Plan shown in chat ↑",
      detail: planOnly ? `${PLAN_ONLY_TEXT}. The plan form is in this chat, above.` : "The plan form is in this chat, above. Press Start build there to begin the build.",
      action: "focus_plan",
    };
  }
  return {
    id: "stopped",
    tone: stopped.error === null ? "info" : "danger",
    title: saved ? "Your plan is saved" : `Planning stopped at ${stage}`,
    detail: saved ? (planOnly ? `${PLAN_ONLY_TEXT}. Press Resume to see it.` : "Press Resume to see it and start the build.") : `${stopped.error ? `${stopped.error.slice(0, 200)} ` : ""}Retry continues from there; finished work is kept.`,
    action: saved ? "show_plan" : "retry_run",
  };
}

export function gateBanner(): BannerItem {
  return {
    id: "gate",
    tone: "info",
    title: "Connect a model to start",
    detail: "Add an API key or connect a provider. EF can then plan and build this project.",
    action: "connect",
  };
}

/** The budget banner while the project is parked for budget. Null while builds are not parked. */
export function budgetBanner(budget: BudgetStatus): BannerItem | undefined {
  if (!budget.parked) return undefined;
  const cause = budget.parkedReason === "daily_spend" ? "The daily spend cap is reached and resets at midnight UTC." : `${budgetText(budget)} spent.`;
  return {
    id: "budget",
    tone: "danger",
    title: "Parked: the budget is used up",
    detail: `${cause} Add budget, switch model, or wait for reset. The limits are in EF Center, under Models & Budget.`,
    action: "budget",
  };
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
    backend: readBackend(record.backend),
    models: readModels(record.models),
    budget: readBudget(record.budget),
    stopped: readStopped(record.stopped),
    ...(typeof record.m1Degraded === "string" && record.m1Degraded.length > 0 ? { m1Degraded: record.m1Degraded } : {}),
  };
}

function readStopped(value: unknown): StoppedRun | null {
  const record = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  if (typeof record.stage !== "string") return null;
  return { stage: record.stage, error: typeof record.error === "string" ? record.error : null };
}

const LAUNCH_CODES: ReadonlyArray<LaunchFailureCode> = ["missing_node", "missing_entry", "port_busy", "timeout", "spawn_failed", "profile_mismatch", "newer_data", "unknown"];

function readBackend(value: unknown): BackendState {
  const record = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const states = ["idle", "starting", "retrying", "ready", "failed"] as const;
  const state = states.find((name) => name === record.state) ?? "idle";
  const number = (key: string, fallback: number): number => {
    const item = record[key];
    return typeof item === "number" && Number.isFinite(item) ? item : fallback;
  };
  const code = LAUNCH_CODES.find((name) => name === record.code) ?? null;
  return {
    state,
    attempt: number("attempt", 0),
    maxAutoAttempts: number("maxAutoAttempts", 4),
    reason: typeof record.reason === "string" ? record.reason : null,
    code,
    nextRetryAt: typeof record.nextRetryAt === "number" && Number.isFinite(record.nextRetryAt) ? record.nextRetryAt : null,
    autoRetry: record.autoRetry !== false,
    ...(typeof record.step === "string" && record.step.length > 0 ? { step: record.step } : {}),
  };
}

function readModels(value: unknown): ModelAccess {
  const record = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const count = (key: string): number => {
    const item = record[key];
    return typeof item === "number" && Number.isFinite(item) && item > 0 ? item : 0;
  };
  return { known: record.known === true, roleModels: count("roleModels"), connections: count("connections") };
}

function readBudget(value: unknown): BudgetStatus {
  const record = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const usdSpent = typeof record.usdSpent === "number" && Number.isFinite(record.usdSpent) && record.usdSpent > 0 ? record.usdSpent : 0;
  // Null and zero both mean no limit: a zero limit is never read as "exceeded".
  const usdLimit = typeof record.usdLimit === "number" && Number.isFinite(record.usdLimit) && record.usdLimit > 0 ? record.usdLimit : null;
  const allowancePct =
    typeof record.allowancePct === "number" && Number.isFinite(record.allowancePct)
      ? Math.min(100, Math.max(0, record.allowancePct))
      : null;
  const parkedReason = record.parkedReason === "project_budget" || record.parkedReason === "daily_spend" ? record.parkedReason : null;
  return { usdSpent, usdLimit, allowancePct, parked: record.parked === true, parkedReason };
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

/**
 * The `openPanel` RPC event: a panel to show in this folder's session. `sessionID` names the session that asked (`/reef`),
 * so only the window showing that session opens it; it is null for the broadcast panels (`/office`, `/board`).
 */
export function readOpenPanel(
  value: unknown,
  panels: readonly string[],
): { panel: PanelId; directory: string | null; sessionID: string | null } | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.panel !== "string" || !panels.includes(record.panel)) return undefined;
  return {
    panel: record.panel as PanelId,
    directory: typeof record.directory === "string" ? record.directory : null,
    sessionID: typeof record.sessionID === "string" ? record.sessionID : null,
  };
}

/**
 * Planning repair (plan section 3). Agent C emits `planning.repair.pass`, `planning.gap`, and `planning.files_changed`.
 * The header block and the chat lines are both this function of those events.
 */

/** Daemon method the Retry button sends. Already implemented (`plan.retry`). */
export const PLAN_RETRY_ACTION = "plan.retry";
/** Daemon method Accept with warnings sends. No handler yet: the UI forwards it and does not treat a miss as success. */
export const PLAN_ACCEPT_WARNINGS_ACTION = "plan.acceptWarnings";
export const REPAIR_RETRY_LABEL = "Retry";
export const ACCEPT_WARNINGS_LABEL = "Accept with warnings";

export type RepairGapState = "found" | "fixing" | "fixed" | "left";
export type RepairGapRung = "auto" | "task" | "feature" | "architect";

export interface RepairGapView {
  readonly gapId: string;
  readonly rule: string;
  readonly state: RepairGapState;
  readonly line: string;
}

export interface RepairStopCard {
  readonly text: string;
  readonly retry: { readonly actionId: typeof PLAN_RETRY_ACTION; readonly label: typeof REPAIR_RETRY_LABEL; readonly enabled: true };
  readonly accept: {
    readonly actionId: typeof PLAN_ACCEPT_WARNINGS_ACTION;
    readonly label: typeof ACCEPT_WARNINGS_LABEL;
    readonly enabled: boolean;
  };
}

/** The compact block under the header. `stopped` is the Retry / Accept with warnings card. */
export interface PlanningRepairBlock {
  readonly passLine: string | null;
  readonly gapsSummary: string | null;
  readonly gaps: readonly RepairGapView[];
  readonly filesLine: string | null;
  readonly stopped: RepairStopCard | null;
}

const EMPTY_REPAIR: PlanningRepairBlock = { passLine: null, gapsSummary: null, gaps: [], filesLine: null, stopped: null };

const GAP_STATES = new Set<RepairGapState>(["found", "fixing", "fixed", "left"]);
const GAP_RUNGS = new Set<RepairGapRung>(["auto", "task", "feature", "architect"]);

interface RepairGap {
  readonly gapId: string;
  readonly rule: string;
  readonly featureId: string;
  readonly label: string;
  readonly state: RepairGapState;
  readonly rung: RepairGapRung;
}

interface RepairMemory {
  pass: number | null;
  max: number | null;
  gapsBefore: number | null;
  gapsAfter: number | null;
  readonly gaps: Map<string, RepairGap>;
  readonly files: string[];
  filesCapped: boolean;
  terminal: boolean;
}

const recOf = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

const finite = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

/** USD from the project ledger total (`spentMicroUsd` on the status the header already shows). Null when unknown. Zero stays zero. */
export function progressSpendUsd(status: { readonly spentMicroUsd?: number | null } | null | undefined): number | null {
  const micro = status?.spentMicroUsd;
  if (typeof micro !== "number" || !Number.isFinite(micro)) return null;
  return micro / 1_000_000;
}

function displayLabel(label: string): string {
  return label.replace(/^the\s+/i, "");
}

/** One gap line. State picks the mark; rung picks the words in the parentheses. */
export function repairGapLine(gap: RepairGap): string {
  const label = displayLabel(gap.label);
  const mark = gap.state === "fixed" ? "✓" : gap.state === "fixing" ? "⟳" : gap.state === "left" ? "✗" : "·";
  if (gap.state === "fixing") return `${mark} ${label} (fixing)`;
  if (gap.state === "found") return `${mark} ${label} (found)`;
  if (gap.state === "fixed" && gap.rung === "auto") return `${mark} ${label}: route file added (auto)`;
  const rung = gap.rung === "auto" ? "auto" : gap.rung === "task" ? "task repair" : gap.rung === "feature" ? "feature repair" : "asking architect";
  return `${mark} ${label} (${rung})`;
}

function readGap(payload: Record<string, unknown>): RepairGap | null {
  const gapId = typeof payload.gapId === "string" ? payload.gapId : "";
  const rule = typeof payload.rule === "string" ? payload.rule : "";
  const state = payload.state;
  const rung = payload.rung;
  if (gapId.length === 0 || rule.length === 0) return null;
  if (typeof state !== "string" || !GAP_STATES.has(state as RepairGapState)) return null;
  if (typeof rung !== "string" || !GAP_RUNGS.has(rung as RepairGapRung)) return null;
  return {
    gapId,
    rule,
    featureId: typeof payload.featureId === "string" ? payload.featureId : "",
    label: typeof payload.label === "string" && payload.label.length > 0 ? payload.label : gapId,
    state: state as RepairGapState,
    rung: rung as RepairGapRung,
  };
}

function isTerminalRepair(type: string, payload: Record<string, unknown>): boolean {
  if (type === "pipeline.failed") return true;
  return type === "pipeline.stage" && (payload.status === "stopped" || payload.status === "failed");
}

function emptyMemory(): RepairMemory {
  return { pass: null, max: null, gapsBefore: null, gapsAfter: null, gaps: new Map(), files: [], filesCapped: false, terminal: false };
}

function remainingGaps(memory: RepairMemory): RepairGap[] {
  return [...memory.gaps.values()].filter((gap) => gap.state !== "fixed");
}

function blockFrom(memory: RepairMemory): PlanningRepairBlock {
  const passLine = memory.pass !== null && memory.max !== null ? `Checking plan · pass ${memory.pass} of ${memory.max}` : null;
  const gaps = [...memory.gaps.values()].map((gap) => ({
    gapId: gap.gapId,
    rule: gap.rule,
    state: gap.state,
    line: repairGapLine(gap),
  }));
  const open = remainingGaps(memory);
  const left = memory.gaps.size > 0 ? open.length : memory.gapsAfter;
  const gapsSummary = memory.gapsBefore !== null && left !== null ? `Gaps: ${memory.gapsBefore} found → ${left} left` : null;
  const filesLine = memory.files.length === 0 ? null : `Files changed: ${memory.files.join(", ")}${memory.filesCapped ? " …" : ""}`;
  const budgetUsed = memory.pass !== null && memory.max !== null && memory.pass >= memory.max && (memory.gapsAfter ?? 0) > 0;
  const leftCount = left ?? 0;
  const stopping = (memory.terminal || budgetUsed) && memory.pass !== null && leftCount > 0;
  const stopped: RepairStopCard | null = stopping
    ? {
        text: `Planning stopped after ${memory.pass} ${memory.pass === 1 ? "pass" : "passes"} · ${leftCount} ${leftCount === 1 ? "gap" : "gaps"} left`,
        retry: { actionId: PLAN_RETRY_ACTION, label: REPAIR_RETRY_LABEL, enabled: true },
        accept: {
          actionId: PLAN_ACCEPT_WARNINGS_ACTION,
          label: ACCEPT_WARNINGS_LABEL,
          enabled: open.length > 0 && open.every((gap) => gap.rule === "G4" || gap.rule === "G5"),
        },
      }
    : null;
  return { passLine, gapsSummary, gaps, filesLine, stopped };
}

function noteRepair(memory: RepairMemory, event: { readonly type: string; readonly payload?: unknown }): void {
  const payload = recOf(event.payload);
  if (event.type === "planning.repair.pass") {
    const pass = finite(payload.pass);
    const max = finite(payload.max);
    const gapsBefore = finite(payload.gapsBefore);
    const gapsAfter = finite(payload.gapsAfter);
    if (pass !== null) memory.pass = pass;
    if (max !== null) memory.max = max;
    if (gapsBefore !== null) memory.gapsBefore = gapsBefore;
    if (gapsAfter !== null) memory.gapsAfter = gapsAfter;
    return;
  }
  if (event.type === "planning.gap") {
    const gap = readGap(payload);
    if (gap) memory.gaps.set(gap.gapId, gap);
    return;
  }
  if (event.type === "planning.files_changed" && Array.isArray(payload.files)) {
    for (const file of payload.files) {
      if (typeof file !== "string" || file.length === 0 || memory.files.includes(file)) continue;
      if (memory.files.length >= 20) {
        memory.filesCapped = true;
        break;
      }
      memory.files.push(file);
    }
    return;
  }
  if (isTerminalRepair(event.type, payload)) memory.terminal = true;
}

function chatLinesFor(event: { readonly type: string; readonly payload?: unknown }, memory: RepairMemory): string[] {
  const payload = recOf(event.payload);
  if (event.type === "planning.repair.pass") {
    const pass = memory.pass;
    const max = memory.max;
    const before = finite(payload.gapsBefore);
    const after = finite(payload.gapsAfter);
    if (pass === null || max === null || before === null) return [];
    const lines = [`Plan check found ${before} gaps. Fixing them: pass ${pass} of ${max}`];
    if (after !== null) lines.push(`Pass ${pass} of ${max} done. Gaps: ${before} found → ${after} left`);
    return lines;
  }
  if (event.type === "planning.gap") {
    const gap = memory.gaps.get(typeof payload.gapId === "string" ? payload.gapId : "");
    return gap ? [repairGapLine(gap)] : [];
  }
  return [];
}

/** Fold the repair events into the header block. Later gap events replace the same `gapId`. */
export function reducePlanningRepair(events: readonly { readonly type: string; readonly payload?: unknown }[]): PlanningRepairBlock {
  const memory = emptyMemory();
  for (const event of events) noteRepair(memory, event);
  const block = blockFrom(memory);
  return block.passLine === null && block.gaps.length === 0 && block.filesLine === null && block.stopped === null ? EMPTY_REPAIR : block;
}

export interface PlanningRepairModel {
  apply(event: { readonly type: string; readonly payload?: unknown }): readonly string[];
  readonly block: PlanningRepairBlock;
}

/** Live fold: chat lines for one event, and the block the header shows after it. */
export function createPlanningRepairModel(): PlanningRepairModel {
  const memory = emptyMemory();
  let block: PlanningRepairBlock = EMPTY_REPAIR;
  return {
    get block() {
      return block;
    },
    apply(event) {
      const wasStopped = block.stopped !== null;
      noteRepair(memory, event);
      block = blockFrom(memory);
      const lines = chatLinesFor(event, memory);
      if (!wasStopped && block.stopped) lines.push(block.stopped.text);
      return lines;
    },
  };
}

function readStop(value: unknown): RepairStopCard | null {
  const record = recOf(value);
  if (typeof record.text !== "string" || record.text.length === 0) return null;
  const accept = recOf(record.accept);
  return {
    text: record.text,
    retry: { actionId: PLAN_RETRY_ACTION, label: REPAIR_RETRY_LABEL, enabled: true },
    accept: {
      actionId: PLAN_ACCEPT_WARNINGS_ACTION,
      label: ACCEPT_WARNINGS_LABEL,
      enabled: accept.enabled === true,
    },
  };
}

/** The `planningRepair` GUI event, or null when it has nothing to draw. */
export function readPlanningRepair(value: unknown): PlanningRepairBlock | null {
  const record = recOf(value);
  const gaps = Array.isArray(record.gaps)
    ? record.gaps.flatMap((item) => {
        const gap = recOf(item);
        const state = gap.state;
        if (typeof gap.gapId !== "string" || typeof gap.line !== "string") return [];
        if (typeof state !== "string" || !GAP_STATES.has(state as RepairGapState)) return [];
        return [{ gapId: gap.gapId, rule: typeof gap.rule === "string" ? gap.rule : "", state: state as RepairGapState, line: gap.line }];
      })
    : [];
  const block: PlanningRepairBlock = {
    passLine: typeof record.passLine === "string" ? record.passLine : null,
    gapsSummary: typeof record.gapsSummary === "string" ? record.gapsSummary : null,
    gaps,
    filesLine: typeof record.filesLine === "string" ? record.filesLine : null,
    stopped: readStop(record.stopped),
  };
  if (block.passLine === null && block.gaps.length === 0 && block.filesLine === null && block.stopped === null) return null;
  return block;
}

/** The Build section of the settings page: what `crew.get` answers. */
export interface CrewView {
  readonly maxAgents?: number;
  readonly levels: Readonly<Record<string, { readonly model?: string; readonly effort?: string }>>;
}

export const CREW_LEVELS = [
  { level: "L1", label: "Simple tasks (L1)" },
  { level: "L2", label: "Standard tasks (L2)" },
  { level: "L3", label: "Hard tasks (L3)" },
] as const;

export const CREW_EFFORTS = [
  { value: "", label: "Default thinking" },
  { value: "off", label: "Thinking off" },
  { value: "low", label: "Low thinking" },
  { value: "high", label: "High thinking" },
  { value: "max", label: "Max thinking" },
] as const;

export const CREW_AGENTS = [
  { value: "", label: "Auto (by free memory)" },
  ...["1", "2", "3", "4", "5", "6", "7", "8"].map((value) => ({ value, label: value })),
];

export function readCrew(answer: unknown): CrewView {
  const crew = (answer as { crew?: { maxAgents?: unknown; levels?: unknown } } | null)?.crew;
  const levels = typeof crew?.levels === "object" && crew.levels !== null ? (crew.levels as CrewView["levels"]) : {};
  return { ...(typeof crew?.maxAgents === "number" ? { maxAgents: crew.maxAgents } : {}), levels };
}

/** The crew with one level's model or thinking changed; "" goes back to the default. */
export function withLevel(crew: CrewView, level: string, field: "model" | "effort", value: string): CrewView {
  const choice: Record<string, string> = { ...crew.levels[level] };
  if (value) choice[field] = value;
  else delete choice[field];
  const levels: Record<string, { model?: string; effort?: string }> = { ...crew.levels, [level]: choice };
  if (Object.keys(choice).length === 0) delete levels[level];
  return { ...crew, levels };
}
