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

export class ProjectContextRegistry<C extends ProjectContextParts> {
  private readonly contexts = new Map<string, C>();
  private closed = false;

  constructor(private readonly create: (projectId: string) => C) {}

  /** The context of a project, created on first use. */
  get(projectId: string): C {
    if (this.closed) throw new Error("ProjectContextRegistry is closed.");
    let context = this.contexts.get(projectId);
    if (!context) {
      context = this.create(projectId);
      this.contexts.set(projectId, context);
    }
    return context;
  }

  /** The context of a project if one exists, without creating it. */
  peek(projectId: string): C | undefined {
    return this.contexts.get(projectId);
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
    await Promise.allSettled(contexts.map((context) => context.close()));
  }
}
