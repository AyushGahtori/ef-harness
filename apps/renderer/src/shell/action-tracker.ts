/**
 * What the person pressed and how it went. A button shows "working" from the press until the backend answers (matched
 * by request id), then "done" or "failed". Nothing here reports success without a reply or event from the backend.
 */
export type ActionStatus = "working" | "done" | "failed";

export interface ActionState {
  readonly command: string;
  readonly status: ActionStatus;
  readonly message: string;
  readonly atMs: number;
}

export type ActionStates = Readonly<Record<string, ActionState>>;

/** Turns a successful reply body into what the person is told. `ok: false` is a refusal the backend explained. */
export type ReplyReader = (body: unknown) => { readonly ok: boolean; readonly message: string };

interface PendingAction {
  readonly command: string;
  readonly read: ReplyReader;
}

export class ActionTracker {
  private readonly pending = new Map<number, PendingAction>();
  private current: ActionStates = {};

  constructor(
    private readonly now: () => number,
    private readonly onChange: (states: ActionStates) => void,
  ) {}

  states(): ActionStates {
    return this.current;
  }

  /** True while this command is waiting for the backend; the caller must not send it again. */
  isWorking(command: string): boolean {
    return this.current[command]?.status === "working";
  }

  begin(command: string, requestId: number, workingText: string, read: ReplyReader): void {
    this.forget(command);
    this.pending.set(requestId, { command, read });
    this.put(command, "working", workingText);
  }

  /** Applies the reply for `requestId`; false when the id belongs to nothing tracked here (or was already settled). */
  settle(requestId: number, body: unknown): boolean {
    const action = this.pending.get(requestId);
    if (!action) return false;
    this.pending.delete(requestId);
    const failure = rpcFailureMessage(body);
    if (failure !== null) {
      this.put(action.command, "failed", failure);
      return true;
    }
    const outcome = action.read(body);
    this.put(action.command, outcome.ok ? "done" : "failed", outcome.message);
    return true;
  }

  /** Marks a command done because a live event proves it happened (a resume whose reply arrives after the build). */
  confirm(command: string, message: string): void {
    if (!this.isWorking(command)) return;
    this.forget(command);
    this.put(command, "done", message);
  }

  fail(command: string, message: string): void {
    this.forget(command);
    this.put(command, "failed", message);
  }

  /** Fails everything still waiting, for a lost connection. Nothing is ever resent. */
  failAll(message: string): void {
    const waiting = [...this.pending.values()];
    this.pending.clear();
    for (const action of waiting) this.put(action.command, "failed", message);
  }

  dismiss(command: string): void {
    if (!(command in this.current) || this.isWorking(command)) return;
    const next = { ...this.current };
    delete next[command];
    this.current = next;
    this.onChange(next);
  }

  private forget(command: string): void {
    for (const [id, action] of this.pending) {
      if (action.command === command) this.pending.delete(id);
    }
  }

  private put(command: string, status: ActionStatus, message: string): void {
    this.current = { ...this.current, [command]: { command, status, message, atMs: this.now() } };
    this.onChange(this.current);
  }
}

/** The backend's own words when a reply is an error, else null. */
export function rpcFailureMessage(body: unknown): string | null {
  if (body === null || body === undefined) return "The EF backend did not answer.";
  if (typeof body !== "object" || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  if (typeof record.code !== "number" || typeof record.message !== "string") return null;
  return record.message.length > 0 ? record.message : "The EF backend refused the request.";
}
