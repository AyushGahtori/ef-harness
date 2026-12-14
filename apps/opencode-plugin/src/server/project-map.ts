import fs from "node:fs";
import path from "node:path";
import type { HarnessdClient } from "./harnessd/client.js";
import type { PluginLog } from "./log.js";
import { hasOwnFiles, samePath } from "./project-place-flow.js";

export interface ProjectRef {
  readonly projectId: string;
  readonly workspaceDir: string;
  readonly title: string;
  readonly phase: string;
}

/** Same folder, including letter case, a trailing slash, an 8.3 short name, and a junction. */
const normalize = (dir: string): string => {
  const resolved = path.resolve(dir);
  let physical = resolved;
  try {
    if (fs.existsSync(resolved)) physical = fs.realpathSync.native(resolved);
  } catch {
    physical = resolved;
  }
  if (process.platform !== "win32") {
    return physical.length > 1 ? physical.replace(/\/+$/u, "") : physical;
  }
  const root = /^[A-Za-z]:\\$/u.test(physical);
  const folded = root ? physical : `${physical.slice(0, 2)}${physical.slice(2).replace(/\\+$/u, "")}`;
  return folded.toLowerCase();
};

function readProject(value: unknown): ProjectRef | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (typeof record.projectId !== "string" || typeof record.workspaceDir !== "string") return null;
  return {
    projectId: record.projectId,
    workspaceDir: record.workspaceDir,
    title: typeof record.title === "string" ? record.title : path.basename(record.workspaceDir),
    phase: typeof record.phase === "string" ? record.phase : "discovering",
  };
}

/**
 * One OpenCode project directory is one EF project (plan section 5 D9). Since milestone M1 harnessd keeps every
 * project's work running side by side, so this map no longer switches harnessd's single active project: it finds the
 * folder's project in `projects.summary` (or opens / creates it the first time), and from then on every
 * project-scoped call this plugin instance makes names it (`projectId`, see `HarnessdClient.projectScope`). Typing in
 * an EF session makes its project harnessd's foreground, which only changes what an unnamed call means.
 */
export class ProjectMap {
  private current: ProjectRef | null = null;
  private verifiedAt = 0;
  private readonly sessions = new Set<string>();
  private lastSession: string | undefined;
  private readonly workItems = new Map<string, string>();
  private opencodeProjectId: string | null = null;
  /** The welcome-back section from the last `project.open` this instance made (the open path, or the one-time reconcile). */
  private welcomeFromOpen: unknown = undefined;
  private welcomeChecked = false;

  constructor(
    private readonly client: HarnessdClient,
    readonly directory: string,
    private readonly log: PluginLog,
  ) {}

  get project(): ProjectRef | null {
    return this.current;
  }

  /** The EF project id calls from this folder name, once it is known. */
  get projectId(): string | null {
    return this.current?.projectId ?? null;
  }

  /** EF sessions in this folder: the progress feed and the plan form are posted into these. */
  get sessionIDs(): readonly string[] {
    return [...this.sessions];
  }

  hasSession(sessionID: string): boolean {
    return this.sessions.has(sessionID);
  }

  removeSession(sessionID: string): void {
    this.sessions.delete(sessionID);
    if (this.lastSession === sessionID) this.lastSession = undefined;
    this.workItems.delete(sessionID);
  }

  setOpenCodeProjectId(projectId: string): void {
    if (projectId.trim().length > 0) this.opencodeProjectId = projectId.trim();
  }

  setWorkItem(sessionID: string, workItemId: string): void {
    if (workItemId.trim().length > 0) this.workItems.set(sessionID, workItemId.trim());
  }

  workItemFor(sessionID: string): string | undefined {
    return this.workItems.get(sessionID);
  }

  /** The EF session that most recently named this folder: the thread a call from the window (no session in scope) is made for. */
  get recentSessionID(): string | undefined {
    return this.lastSession;
  }

  noteSession(sessionID: string, workItemId?: string): void {
    this.sessions.add(sessionID);
    this.lastSession = sessionID;
    if (workItemId && workItemId.trim().length > 0) {
      this.workItems.set(sessionID, workItemId.trim());
    }
  }

  /** The opening hook: called with each EF session that names this folder's project (idempotent on the caller's side). */
  onSessionOpened: ((sessionID: string) => void) | undefined;

  async ensureOpen(sessionID: string, workItemId?: string): Promise<ProjectRef> {
    this.noteSession(sessionID, workItemId);
    const project = await this.ensureKnown();
    // The person is typing in this folder: its project becomes harnessd's foreground, so unnamed calls (the desktop window,
    // older clients) mean it. Only this path does that; `ensureKnown` runs on reads too and must not fight other windows.
    let opened = true;
    await this.client.call("projects.setForeground", { projectId: project.projectId }).catch((error: unknown) => {
      opened = false;
      this.log("project.foreground_failed", { error: String(error) });
    });
    this.onSessionOpened?.(sessionID);
    const resolvedWorkItem = this.workItems.get(sessionID) ?? null;
    // A project that did not open got no message, so the chat is not its chat yet: a link would answer "which project is
    // this for?" for good.
    if (this.opencodeProjectId && opened) {
      await this.client
        .call("links.put", {
          opencodeProjectId: this.opencodeProjectId,
          opencodeSessionId: sessionID,
          efProjectId: project.projectId,
          workItemId: resolvedWorkItem,
          role: resolvedWorkItem ? "thread" : "primary",
        })
        .catch((error: unknown) => {
          this.log("project.link_failed", { sessionID, error: String(error) });
        });
    }
    return project;
  }

  /** Finds or opens this folder's project without tying it to a session (the GUI asking before any EF turn). */
  async ensureKnown(): Promise<ProjectRef> {
    const now = Date.now();
    if (this.current && now - this.verifiedAt < 3_000) return this.current;
    const known = await this.findInRegistry();
    const project = known ?? (await this.open());
    this.current = project;
    this.verifiedAt = Date.now();
    return project;
  }

  /**
   * Learns this folder's project from the registry, if it has one. Opens, creates and switches nothing. The status read
   * uses it: the window only names a session's project (and runs its welcome-back) once the status carries the id.
   */
  async lookup(): Promise<void> {
    if (this.current) return;
    const found = await this.findInRegistry();
    if (found) this.current ??= found;
  }

  /**
   * The cold-open reconcile for this folder, once per plugin instance: `project.open` returns the welcome-back section
   * (steering's `reconcileOnOpen`). A project found in the registry is never opened by `ensureKnown`, so this is the
   * call that brings its welcome-back. Returns null on every call after the first, and when there is nothing to show.
   */
  async welcomeBackOnce(): Promise<unknown> {
    if (this.welcomeChecked) return null;
    this.welcomeChecked = true;
    await this.ensureKnown();
    if (this.welcomeFromOpen !== undefined) {
      const section = this.welcomeFromOpen;
      this.welcomeFromOpen = undefined;
      return section;
    }
    try {
      const response = await this.client.call<{ welcomeBack?: unknown }>("project.open", { workspaceDir: this.directory }, { timeoutMs: 120_000 });
      return response.welcomeBack ?? null;
    } catch (error) {
      this.log("project.welcome_failed", { error: String(error) });
      return null;
    }
  }

  /** The folder's project as harnessd's registry lists it, without opening or switching anything. */
  private async findInRegistry(): Promise<ProjectRef | null> {
    let summary: { projects?: unknown };
    try {
      summary = await this.client.call<{ projects?: unknown }>("projects.summary", {}, { timeoutMs: 30_000 });
    } catch (error) {
      this.log("project.summary_failed", { error: String(error) });
      return null;
    }
    const rows = Array.isArray(summary.projects) ? summary.projects : [];
    for (const row of rows) {
      const record = row && typeof row === "object" ? (row as Record<string, unknown>) : {};
      if (typeof record.workspaceDir !== "string" || normalize(record.workspaceDir) !== normalize(this.directory)) continue;
      const project = readProject({ ...record, phase: record.phase ?? "discovering" });
      if (project) return project;
    }
    return null;
  }

  /**
   * Opening creates: harnessd would put a new, empty project in a subfolder of a folder that has files. A read (the
   * window, a command) must not do that before the person has said where their project goes.
   */
  private async refuseSilentCreate(): Promise<void> {
    if (!hasOwnFiles(this.directory)) return;
    const found = (await this.client.call("workspace.inspect", { path: this.directory }, { timeoutMs: 60_000 })) as { kind?: unknown };
    if (found.kind === "project") return;
    const summary = await this.client.call<{ projects?: unknown }>("projects.summary", {}, { timeoutMs: 30_000 });
    const rows = Array.isArray(summary.projects) ? (summary.projects as Record<string, unknown>[]) : [];
    // A project already in one of its subfolders is what opening returns; nothing new is made.
    if (rows.some((row) => typeof row.workspaceDir === "string" && samePath(path.dirname(row.workspaceDir), this.directory))) return;
    throw new Error("There is no EF project in this folder yet. Send a message and EF asks where it should go.");
  }

  private async open(): Promise<ProjectRef> {
    await this.refuseSilentCreate();
    const params = { workspaceDir: this.directory };
    let response: { project?: unknown; welcomeBack?: unknown };
    try {
      response = await this.client.call("project.open", params, { timeoutMs: 120_000 });
      this.log("project.opened", { directory: this.directory });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/No persisted project state/i.test(message)) throw error;
      response = await this.client.call(
        "project.create",
        { workspaceDir: this.directory, title: path.basename(path.resolve(this.directory)) || "EF project" },
        { timeoutMs: 120_000 },
      );
      this.log("project.created", { directory: this.directory });
    }
    const project = readProject(response.project);
    if (!project) throw new Error("harnessd opened the project but returned no project summary");
    this.welcomeFromOpen = response.welcomeBack ?? null;
    return project;
  }

  /** Called by the progress feed when a phase change or event tells us our cached view is stale. */
  invalidate(): void {
    this.verifiedAt = 0;
  }
}
