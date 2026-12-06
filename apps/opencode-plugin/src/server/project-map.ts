import path from "node:path";
import type { HarnessdClient } from "./harnessd/client.js";
import type { PluginLog } from "./log.js";

export interface ProjectRef {
  readonly projectId: string;
  readonly workspaceDir: string;
  readonly title: string;
  readonly phase: string;
}

/** Another EF project in a different folder has a build running, and harnessd has one active project (D9). */
export class ProjectConflictError extends Error {
  constructor(
    readonly running: ProjectRef,
    readonly wanted: string,
  ) {
    super(`A build is running in "${running.title}" (${running.workspaceDir}). Finish or stop it, then use EF Company here.`);
    this.name = "ProjectConflictError";
  }
}

const BUSY_PHASES = new Set(["building", "verifying"]);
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
 * One OpenCode project directory is one EF project. On the first EF turn the plugin opens the folder in
 * harnessd (`project.open`), or creates the project when the folder has none yet (`project.create`).
 * Until multi-project support lands in harnessd there is a single active project, so switching folders
 * calls `project.open` again, and is refused while a build runs in the other folder.
 */
export class ProjectMap {
  private current: ProjectRef | null = null;
  private verifiedAt = 0;
  private readonly sessions = new Set<string>();

  constructor(
    private readonly client: HarnessdClient,
    readonly directory: string,
    private readonly log: PluginLog,
  ) {}

  get project(): ProjectRef | null {
    return this.current;
  }

  /** EF sessions in this folder: the progress feed and the plan form are posted into these. */
  get sessionIDs(): readonly string[] {
    return [...this.sessions];
  }

  noteSession(sessionID: string): void {
    this.sessions.add(sessionID);
  }

  async ensureOpen(sessionID: string): Promise<ProjectRef> {
    this.noteSession(sessionID);
    const now = Date.now();
    if (this.current && now - this.verifiedAt < 3_000) return this.current;
    const snapshot = await this.client.call<{ sections?: { project?: unknown } }>("snapshot.get", {}, { timeoutMs: 30_000 });
    const active = readProject(snapshot.sections?.project);
    if (active && normalize(active.workspaceDir) === normalize(this.directory)) {
      this.current = active;
      this.verifiedAt = now;
      return active;
    }
    if (active && BUSY_PHASES.has(active.phase)) throw new ProjectConflictError(active, this.directory);
    return this.open();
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
    this.current = project;
    this.verifiedAt = Date.now();
    return project;
  }

  /** Called by the progress feed when a phase change or event tells us our cached view is stale. */
  invalidate(): void {
    this.verifiedAt = 0;
  }
}
