import { escapeHtml } from "./escape.js";

/**
 * The "All projects" surface (fusion plan section 15.4 C, milestone M1): every EF project with its phase, workers,
 * spend and what waits on the person, read from harnessd `projects.summary`. Open makes a project the foreground
 * (`projects.setForeground`), and Pause / Resume act on that project's build by naming it (`projectId`), so they
 * never touch the project in front of the person by accident.
 */
export interface ProjectSummaryRow {
  readonly projectId: string;
  readonly title: string;
  readonly workspaceDir: string;
  readonly phase: string | null;
  readonly open: boolean;
  readonly foreground: boolean;
  readonly building: boolean;
  readonly workers: number;
  readonly needsYou: number;
  readonly needsYouReasons: readonly string[];
  readonly spentMicroUsd: number | null;
  readonly lastActivityAt: number | null;
  readonly folderMissing?: boolean;
}

export interface ProjectsRpcPort {
  postMessage(message: unknown): void;
}

const REFRESH_MS = 5_000;

export class ProjectsSurface {
  rows: readonly ProjectSummaryRow[] = [];
  loaded = false;
  error: string | null = null;
  private nextId = 900_000;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly port: ProjectsRpcPort,
    private readonly onChange: () => void,
    private readonly host: { openProject?: (projectId: string) => void } | null = null,
  ) {}

  /** Starts reading the summary now and every few seconds; `stop` ends it. */
  start(): void {
    this.request();
    if (this.timer === null) this.timer = setInterval(() => this.request(), REFRESH_MS);
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  request(): void {
    this.call("projects.summary", {});
  }

  /** Applies a `projects.summary` reply (or its error). */
  accept(body: unknown): void {
    const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    if (!Array.isArray(record.projects)) {
      this.error = typeof record.message === "string" ? record.message : "The EF backend did not return a project list.";
      this.onChange();
      return;
    }
    this.rows = record.projects.filter(isRow);
    this.loaded = true;
    this.error = null;
    this.onChange();
  }

  /** Handles a `projects:<action>:<projectId>` command; false for any other command. */
  activate(command: string): boolean {
    const match = /^projects:(open|pause|resume|refresh)(?::(.+))?$/.exec(command);
    if (!match) return false;
    const action = match[1];
    const projectId = match[2] ?? "";
    if (action === "refresh") {
      this.request();
      return true;
    }
    if (projectId.length === 0) return true;
    if (action === "open") {
      this.call("projects.setForeground", { projectId });
      this.host?.openProject?.(projectId);
    } else if (action === "pause") {
      this.call("build.pauseProject", { projectId }, `projects-pause-${projectId}-${String(Date.now())}`);
    } else {
      this.call("build.resume", { projectId });
    }
    this.request();
    return true;
  }

  render(): string {
    const head =
      `<header data-surface="projects-header"><h2>All projects</h2>` +
      `<button type="button" data-command="projects:refresh">Refresh</button></header>`;
    if (this.error !== null) return `${head}<p role="alert" data-projects-error="true">${escapeHtml(this.error)}</p>`;
    if (!this.loaded) return `${head}<p role="status">Reading projects from the EF backend…</p>`;
    if (this.rows.length === 0) return `${head}<p role="status">No EF projects yet. Describe an idea in a folder to start one.</p>`;
    const body = this.rows.map((row) => renderRow(row)).join("");
    return (
      `${head}<table data-projects-count="${String(this.rows.length)}"><thead><tr>` +
      `<th scope="col">Project</th><th scope="col">Phase</th><th scope="col">Workers</th>` +
      `<th scope="col">Needs you</th><th scope="col">Spent</th><th scope="col">Last activity</th>` +
      `<th scope="col"><span class="visually-hidden">Actions</span></th></tr></thead><tbody>${body}</tbody></table>`
    );
  }

  private call(method: string, params: Record<string, unknown>, opId?: string): void {
    this.nextId += 1;
    this.port.postMessage({
      jsonrpc: "2.0",
      id: this.nextId,
      method,
      ...(opId !== undefined ? { op_id: opId } : {}),
      params,
    });
  }
}

function renderRow(row: ProjectSummaryRow): string {
  const id = escapeHtml(row.projectId);
  const needs =
    row.needsYou > 0
      ? `<span data-needs-you="${String(row.needsYou)}" title="${escapeHtml(row.needsYouReasons.join(", "))}">${String(row.needsYou)}</span>`
      : "0";
  const action = row.building
    ? `<button type="button" data-command="projects:pause:${id}">Pause</button>`
    : row.phase === "paused"
      ? `<button type="button" data-command="projects:resume:${id}">Resume</button>`
      : "";
  return (
    `<tr data-project-row="${id}"${row.foreground ? ' aria-current="true"' : ""}>` +
    `<th scope="row"><span>${escapeHtml(row.title)}</span><small>${escapeHtml(row.workspaceDir)}</small></th>` +
    `<td data-phase="${escapeHtml(row.phase ?? "none")}">${escapeHtml(phaseLabel(row.phase))}</td>` +
    `<td>${String(row.workers)}</td><td>${needs}</td>` +
    `<td>${row.spentMicroUsd === null ? "—" : escapeHtml(formatUsd(row.spentMicroUsd))}</td>` +
    `<td>${row.lastActivityAt === null ? "—" : escapeHtml(new Date(row.lastActivityAt).toLocaleString())}</td>` +
    `<td><button type="button" data-command="projects:open:${id}"${row.foreground ? ' aria-pressed="true"' : ""}>Open</button>${action}</td>` +
    `</tr>`
  );
}

/** A phase this list does not know shows as its own word; it never throws. `stopped` is the daemon's "planning stopped". */
export function phaseLabel(phase: string | null): string {
  if (phase === null || phase === undefined) return "Not started";
  const labels: Record<string, string> = {
    discovering: "Discovery",
    spec_expansion: "Spec",
    research: "Research",
    architecture: "Architecture",
    planning: "Planning",
    plan_preview: "Plan ready",
    building: "Building",
    verifying: "Verifying",
    paused: "Paused",
    stopped: "Planning stopped",
    complete: "Complete",
  };
  if (typeof phase !== "string") return "Not started";
  return Object.prototype.hasOwnProperty.call(labels, phase) ? (labels[phase] ?? phase) : phase;
}

function formatUsd(microUsd: number): string {
  return `$${(microUsd / 1_000_000).toFixed(2)}`;
}

function isRow(value: unknown): value is ProjectSummaryRow {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return typeof row.projectId === "string" && typeof row.title === "string" && typeof row.workers === "number";
}
