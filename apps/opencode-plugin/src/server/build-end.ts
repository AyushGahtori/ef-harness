/**
 * The words a chat ends a build with when there is no finished report: the build's own reason, and the command that
 * takes it further from that state.
 */
const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

const NAMES_A_COMMAND = /(?:^|\s)\/[a-z]+\b/;

export function buildEndText(payload: unknown): string {
  const body = rec(payload);
  const message = typeof body.message === "string" && body.message.trim() !== "" ? body.message.trim() : "The build stopped.";
  if (body.status === "completed" || NAMES_A_COMMAND.test(message)) return message;
  if (body.status === "stopped" || body.status === "paused") return `${message} Finished work is kept. Say /resume to go on.`;
  return `${message} Finished work is kept. Say /build to try again.`;
}

/** The end of a build as harnessd kept it (`build.takeEnd`). */
export interface TakenEnd {
  readonly id?: string;
  readonly type: string;
  readonly payload: Record<string, unknown>;
  readonly failures: Record<string, string>;
}

export interface BuildEndHost {
  /** Claims the kept end: null when there is none, or somebody is saying it. */
  take(): Promise<TakenEnd | null>;
  /** The finished report, when the build left something to put in the folder. */
  report(payload: unknown, failures: Record<string, string>): Promise<string | undefined>;
  /** Posts a line into the chat without asking any model; `shown` is called once the chat holds it. */
  say(sessionID: string, text: string, shown: () => void): Promise<void>;
  /** The line is in the chat: the backend stops offering this end. */
  posted(id: string): Promise<unknown>;
  sessions(): readonly string[];
  /** A chat turn is running. */
  busy(): boolean;
  schedule(run: () => void, delayMs: number): void;
  log(event: string, data: Record<string, unknown>): void;
}

const ENDS = new Set(["build.completed", "build.failed", "recovery.unexpected_end"]);
/** Long enough for the live turn of the build, if there is one, to take the end first. */
const AFTER_MS = 2_000;
const BUSY_TRIES = 150;

export class BuildEndAnnouncer {
  constructor(private readonly host: BuildEndHost) {}

  /** The words of the end nobody has said yet, else null. `shown` says they are in the chat. */
  async words(): Promise<{ readonly text: string; readonly shown: () => void } | null> {
    const end = await this.host.take();
    if (end === null) return null;
    const text =
      end.type === "recovery.unexpected_end"
        ? buildEndText({ ...end.payload, status: "paused" })
        : ((await this.host.report(end.payload, end.failures).catch(() => undefined)) ?? buildEndText(end.payload));
    const shown = (): void => {
      if (end.id === undefined) return;
      void Promise.resolve(this.host.posted(end.id)).catch((error: unknown) => this.host.log("build_end.posted_failed", { error: String(error) }));
    };
    return { text, shown };
  }

  /** A chat of this folder was opened. */
  async opened(sessionID: string): Promise<void> {
    try {
      const words = await this.words();
      if (words !== null) await this.host.say(sessionID, words.text, words.shown);
    } catch (error) {
      this.host.log("build_end.say_failed", { error: String(error) });
    }
  }

  onEvent(event: { readonly seq: number; readonly type: string; readonly payload: unknown }, replayed: boolean): void {
    if (replayed || !ENDS.has(event.type)) return;
    this.later(0);
  }

  private later(tries: number): void {
    this.host.schedule(() => {
      const session = this.host.sessions().at(-1);
      // No chat yet: the end stays kept, and the next one to open gets it.
      if (session === undefined) return;
      if (this.host.busy()) {
        if (tries < BUSY_TRIES) this.later(tries + 1);
        return;
      }
      void this.opened(session);
    }, AFTER_MS);
  }
}
