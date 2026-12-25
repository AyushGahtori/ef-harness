/**
 * How the last build ended, kept in the project until a chat has said it. The live turn may not be there to say it: the
 * window was closed, no chat was watching, or the build stopped before it wrote a line of code. Whoever takes it first
 * says it; nobody gets it a second time. No model is asked: the words come from these facts.
 */
const END = "build_end";
const RUNNING = "build_running";
const FAILURES = "build_failures";

export interface MetaDb {
  getMeta?(key: string): string | null | undefined;
  setMeta?(key: string, value: string): void;
}

export interface BuildEnd {
  readonly type: "build.completed" | "build.failed" | "recovery.unexpected_end";
  readonly payload: Record<string, unknown>;
  /** Why each failed task failed, as the task reported it. */
  readonly failures: Record<string, string>;
}

function read<T>(db: MetaDb, key: string, fallback: T): T {
  try {
    const raw = db.getMeta?.(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

const write = (db: MetaDb, key: string, value: unknown): void => db.setMeta?.(key, JSON.stringify(value));

export function noteBuildEvent(db: MetaDb, event: { readonly type: string; readonly payload: Record<string, unknown> }): void {
  const { type, payload } = event;
  if (type === "pipeline.stage" && payload.stage === "coding" && payload.status === "started") {
    write(db, RUNNING, true);
    write(db, FAILURES, {});
    write(db, END, null);
    return;
  }
  if (type === "build.task_failed" && typeof payload.taskId === "string") {
    const reason = typeof payload.reason === "string" ? payload.reason : typeof payload.stage === "string" ? payload.stage : "";
    write(db, FAILURES, { ...read<Record<string, string>>(db, FAILURES, {}), [payload.taskId]: reason });
    return;
  }
  if (type !== "build.completed" && type !== "build.failed" && type !== "recovery.unexpected_end") return;
  // A backend that died while nothing was being built ended no build.
  if (type === "recovery.unexpected_end" && !read(db, RUNNING, false)) return;
  write(db, END, { type, payload, failures: read<Record<string, string>>(db, FAILURES, {}) } satisfies BuildEnd);
  write(db, RUNNING, false);
  write(db, FAILURES, {});
}

/** The end nobody has said yet, taken: the next caller gets null. */
export function takeBuildEnd(db: MetaDb): BuildEnd | null {
  const end = read<BuildEnd | null>(db, END, null);
  if (end !== null) write(db, END, null);
  return end;
}
