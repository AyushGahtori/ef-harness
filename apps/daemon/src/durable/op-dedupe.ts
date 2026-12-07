import crypto from "node:crypto";

/**
 * Renderer request ids are per-launch counters (`chat-9001`, `plan-9002`, `discovery-answer-9003`,
 * `ptf-9004`) that restart on every launch, so they can collide across launches. They are never deduped.
 * Real ids (an OpenCode message id, a tool-call id, a UUID) are.
 */
const COUNTER_STYLE_OP_ID = /^(chat|plan|ptf|discovery-[a-z]+)-\d{4,}$/;

export function isCounterStyleOpId(opId: string): boolean {
  return COUNTER_STYLE_OP_ID.test(opId);
}

/** The op id of a request, or null when it has none or only a per-launch counter id. */
export function dedupableOpId(record: Record<string, unknown>): string | null {
  const raw = record.op_id;
  if (typeof raw !== "string") return null;
  const opId = raw.trim();
  if (opId.length === 0 || isCounterStyleOpId(opId)) return null;
  return opId;
}

export function requestHash(method: string, params: Record<string, unknown>): string {
  const keys = Object.keys(params)
    .filter((key) => key !== "op_id" && key !== "resumeFrom")
    .sort();
  const body = keys.map((key) => `${key}:${JSON.stringify(params[key])}`).join("|");
  return crypto.createHash("sha256").update(`${method}\0${body}`).digest("hex");
}

export interface OperationLog {
  read(opId: string): { readonly hash: string; readonly result: unknown } | null;
  write(opId: string, method: string, hash: string, result: unknown): void;
}

interface InFlight {
  readonly method: string;
  /** null for work that recovery started: it adopts whatever request retries it. */
  readonly hash: string | null;
  readonly promise: Promise<unknown>;
}

export interface DedupeOptions<T> {
  /** Answer from durable rows when the work already finished (used by chat.send, whose truth is the turn rows). */
  readonly replay?: () => T | null | Promise<T | null>;
  /** Skip the operations table (the result is rebuilt from `replay` instead of stored). */
  readonly persist?: boolean;
}

/**
 * Makes a mutating call safe to retry. A retry with the same op id either joins the call that is still running
 * (including a call that recovery restarted after a crash) or returns what the first call returned. The same op id
 * with different parameters is a conflict, never a silent no-op.
 */
export class OpDeduper {
  private readonly inFlight = new Map<string, InFlight>();

  constructor(
    private readonly log: OperationLog,
    private readonly conflict: () => Error,
  ) {}

  has(opId: string): boolean {
    return this.inFlight.has(opId);
  }

  /** Lets recovery put the work it restarted in the same map, so a retry cannot start a second run. */
  adopt(opId: string, method: string, promise: Promise<unknown>): void {
    this.inFlight.set(opId, { method, hash: null, promise });
    const clear = (): void => {
      if (this.inFlight.get(opId)?.promise === promise) this.inFlight.delete(opId);
    };
    promise.then(clear, clear);
  }

  async run<T>(
    method: string,
    record: Record<string, unknown>,
    work: () => Promise<T>,
    options: DedupeOptions<T> = {},
  ): Promise<T> {
    const opId = dedupableOpId(record);
    if (opId === null) return work();
    const hash = requestHash(method, record);

    const running = this.inFlight.get(opId);
    if (running) {
      if (running.method !== method || (running.hash !== null && running.hash !== hash)) throw this.conflict();
      return running.promise as Promise<T>;
    }
    const stored = this.log.read(opId);
    if (stored) {
      if (stored.hash !== hash) throw this.conflict();
      return stored.result as T;
    }

    const promise = (async (): Promise<T> => {
      const replayed = (await options.replay?.()) ?? null;
      if (replayed !== null) return replayed;
      const result = await work();
      if (options.persist !== false) {
        try {
          this.log.write(opId, method, hash, result);
        } catch {
          // A concurrent writer already recorded this op; the first result stands.
        }
      }
      return result;
    })();
    const entry: InFlight = { method, hash, promise };
    this.inFlight.set(opId, entry);
    const clear = (): void => {
      if (this.inFlight.get(opId) === entry) this.inFlight.delete(opId);
    };
    promise.then(clear, clear);
    return promise;
  }
}
