import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Which EF project the work on this async path belongs to (fusion plan section 15.4 A, milestone M1).
 *
 * harnessd keeps one foreground project (the one the person looks at), but discovery turns, pipeline stages and
 * builds of other projects keep running. Every project-scoped RPC, and every bit of background work it starts, runs
 * inside `runInProject(projectId, ...)`, so `ProjectRuntimeManager` reads and writes that project's `state.db` even
 * when the foreground changes mid-turn. Code outside any scope keeps today's meaning: the foreground project.
 */
const projectScope = new AsyncLocalStorage<string>();

export function runInProject<T>(projectId: string, fn: () => T): T {
  return projectScope.run(projectId, fn);
}

/** The project of the current async path, or null outside any project scope. */
export function scopedProjectId(): string | null {
  return projectScope.getStore() ?? null;
}

/**
 * Wraps an object so every method call runs inside the project's scope. Used for the per-project controllers'
 * view of the shared `ProjectRuntimeManager`: even a callback that was registered outside any scope (a timer, a
 * child-process listener) then reads and writes its own project.
 */
export function scopedTo<T extends object>(target: T, projectId: string): T {
  return new Proxy(target, {
    get(object, property, receiver) {
      const value: unknown = Reflect.get(object, property, receiver);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) =>
        runInProject(projectId, () => (value as (...a: unknown[]) => unknown).apply(object, args));
    },
  });
}
