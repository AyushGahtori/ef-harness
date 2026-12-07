import path from "node:path";
import type { HarnessdClient } from "./harnessd/client.js";
import type { PluginLog } from "./log.js";

export interface ProjectRef {
  readonly projectId: string;
  readonly workspaceDir: string;
  readonly title: string;
  readonly phase: string;
}

const normalize = (dir: string): string => {
  const resolved = path.resolve(dir);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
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
  private readonly workItems = new Map<string, string>();
  private opencodeProjectId: string | null = null;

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

  noteSession(sessionID: string, workItemId?: string): void {
    this.sessions.add(sessionID);
    if (workItemId && workItemId.trim().length > 0) {
      this.workItems.set(sessionID, workItemId.trim());
    }
  }

  async ensureOpen(sessionID: string, workItemId?: string): Promise<ProjectRef> {
    this.noteSession(sessionID, workItemId);
    const project = await this.ensureKnown();
    const resolvedWorkItem = this.workItems.get(sessionID) ?? null;
    if (this.opencodeProjectId) {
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
    // The person is working here now: unnamed calls (the desktop window, older clients) mean this project.
    await this.client.call("projects.setForeground", { projectId: project.projectId }).catch((error: unknown) => {
      this.log("project.foreground_failed", { error: String(error) });
    });
    return project;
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

  private async open(): Promise<ProjectRef> {
    const params = { workspaceDir: this.directory };
    let response: { project?: unknown };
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
    return project;
  }

  /** Called by the progress feed when a phase change or event tells us our cached view is stale. */
  invalidate(): void {
    this.verifiedAt = 0;
  }
}
