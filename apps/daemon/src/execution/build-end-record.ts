import { randomUUID } from "node:crypto";

/**
 * How the last build ended, kept in the project until a chat has said it. The live turn may not be there to say it: the
 * window was closed, no chat was watching, or the build stopped before it wrote a line of code. Whoever claims it says
 * it, and only the posted line settles it: a window closed in between leaves it for the next one. No model is asked: the words come from these facts.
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
  write(db, END, { id: randomUUID(), type, payload, failures: read<Record<string, string>>(db, FAILURES, {}) } satisfies BuildEnd & { id: string });
  write(db, RUNNING, false);
  write(db, FAILURES, {});
}

/** How long a claim holds: the line of a chat that is busy that long is offered again. */
const CLAIM_MS = 60_000;

/** The window that claimed: `dead` once its connection is gone. */
export interface ClaimHolder {
  readonly dead: boolean;
}

const claims = new WeakMap<MetaDb, { readonly id: string; readonly holder: ClaimHolder; readonly at: number }>();

/** The end nobody has said yet, for this window to say; null while another claim holds. */
export function claimBuildEnd(db: MetaDb, holder: ClaimHolder, nowMs: number): (BuildEnd & { readonly id: string }) | null {
  const end = read<(BuildEnd & { readonly id: string }) | null>(db, END, null);
  if (end === null) return null;
  const claim = claims.get(db);
  if (claim && claim.id === end.id && !claim.holder.dead && nowMs - claim.at < CLAIM_MS) return null;
  claims.set(db, { id: end.id, holder, at: nowMs });
  return end;
}

/** The window that claimed is still getting its line into the chat: nobody else may say it meanwhile. */
export function holdBuildEnd(db: MetaDb, holder: ClaimHolder, id: string, nowMs: number): void {
  const claim = claims.get(db);
  if (claim && claim.id === id && claim.holder === holder) claims.set(db, { id, holder, at: nowMs });
}

/** The line was posted: the end is not offered again. A newer end than the posted one stays. */
export function settleBuildEnd(db: MetaDb, id: string): void {
  if (read<{ id?: string } | null>(db, END, null)?.id === id) write(db, END, null);
}
