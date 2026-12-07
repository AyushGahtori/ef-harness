/**
 * Per-project contexts (fusion plan section 15.4 A, milestone M1).
 *
 * Before M1 the daemon held one `DiscoveryController`, `PipelineOrchestrator`, `BuildCoordinator` and
 * `SteeringHandler`, all reading "the active project". Now each open project gets its own set, built over a view of
 * the shared `ProjectRuntimeManager` that is pinned to that project (see `scopedTo` in project-scope.ts). A discovery
 * turn in one project therefore keeps writing to its own `state.db` while the person switches to another.
 *
 * Shared across projects (owned by the daemon, not here): the model gateway, the vault, telemetry and the broker.
 * Contexts are created on first use. Idle eviction is milestone M2 work.
 */
export interface ProjectContextParts {
  close(): Promise<void>;
}

/** The key of the context used while no project is open at all (daemon-wide probes, the very first call). */
export const NO_PROJECT_CONTEXT = "";

export interface ProjectContextRegistryOptions<C extends ProjectContextParts> {
  readonly isActive?: (context: C, projectId: string) => boolean;
  readonly now?: () => number;
}

export class ProjectContextRegistry<C extends ProjectContextParts> {
  private readonly contexts = new Map<string, C>();
  private readonly lastAccess = new Map<string, number>();
  private readonly now: () => number;
  private closed = false;

  constructor(
    private readonly create: (projectId: string) => C,
    private readonly options: ProjectContextRegistryOptions<C> = {},
  ) {
    this.now = options.now ?? (() => Date.now());
  }

  /** The context of a project, created on first use. */
  get(projectId: string): C {
    if (this.closed) throw new Error("ProjectContextRegistry is closed.");
    let context = this.contexts.get(projectId);
    if (!context) {
      context = this.create(projectId);
      this.contexts.set(projectId, context);
    }
    this.lastAccess.set(projectId, this.now());
    return context;
  }

  /** Records an access timestamp for an existing context without creating one. */
  touch(projectId: string): void {
    if (this.contexts.has(projectId)) {
      this.lastAccess.set(projectId, this.now());
    }
  }

  /** Last recorded access timestamp for a project context, if present. */
  lastAccessAt(projectId: string): number | undefined {
    return this.lastAccess.get(projectId);
  }

  /** The context of a project if one exists, without creating it. */
  peek(projectId: string): C | undefined {
    return this.contexts.get(projectId);
  }

  /** Closes and removes a single project context immediately (e.g. on project.archive). */
  async closeProject(projectId: string): Promise<boolean> {
    const context = this.contexts.get(projectId);
    if (!context) return false;
    this.contexts.delete(projectId);
    this.lastAccess.delete(projectId);
    await context.close();
    return true;
  }

  /** Closes and removes project contexts that have been idle for at least `idleMs` and are not active. */
  async evictIdle(idleMs: number, now = this.now()): Promise<readonly string[]> {
    const evicted: string[] = [];
    const toClose: Array<{ readonly projectId: string; readonly context: C }> = [];
    for (const [projectId, context] of this.contexts.entries()) {
      if (projectId === NO_PROJECT_CONTEXT) continue;
      if (this.options.isActive?.(context, projectId)) continue;
      const last = this.lastAccess.get(projectId) ?? 0;
      if (now - last >= idleMs) {
        this.contexts.delete(projectId);
        this.lastAccess.delete(projectId);
        toClose.push({ projectId, context });
      }
    }
    for (const entry of toClose) {
      await entry.context.close();
      evicted.push(entry.projectId);
    }
    return evicted;
  }

  /** Every project context (the no-project context excluded). */
  entries(): readonly (readonly [string, C])[] {
    return [...this.contexts.entries()].filter(([id]) => id !== NO_PROJECT_CONTEXT);
  }

  /** Every context, the no-project one included. */
  all(): readonly C[] {
    return [...this.contexts.values()];
  }

  async closeAll(): Promise<void> {
    this.closed = true;
    const contexts = [...this.contexts.values()];
    this.contexts.clear();
    this.lastAccess.clear();
    await Promise.allSettled(contexts.map((context) => context.close()));
  }
}
