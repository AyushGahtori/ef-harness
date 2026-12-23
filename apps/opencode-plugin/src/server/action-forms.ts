import type { PluginLog } from "./log.js";
import { plainFailure } from "./reason-text.js";

/**
 * Native forms the plugin opens for one decision each (the welcome-back, the project starter, the X-Ray retry, `/undo`).
 * Each form owns its handler. The handler runs once: the reply is consumed before it runs, so a double click on a
 * button cannot run the action twice. A reply for a form this router did not open is left to the other routers.
 */

export interface FormApi {
  create(input: Record<string, unknown>): Promise<unknown>;
}

export interface FormReply {
  readonly formID: string;
  readonly decision: string;
  readonly answer: Readonly<Record<string, unknown>>;
}

export type FormHandler = (reply: FormReply) => Promise<void>;

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

/** Finds the first value stored under `key` inside a small event body (OpenCode nests the reply differently by version). */
export function findInEvent(value: unknown, key: string, depth = 0): unknown {
  if (depth > 5 || !value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (key in record) return record[key];
  for (const child of Object.values(record)) {
    const found = findInEvent(child, key, depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * Reads a `form.replied` event, or null for any other event. OpenCode sends
 * `{ id: <event id>, type, data: { id: <form id>, sessionID, answer } }`: the form's id is `data.id`, never the outer one.
 */
export function readFormReply(event: unknown): { readonly formID: string; readonly answer: Readonly<Record<string, unknown>> } | null {
  const body = rec(event);
  if (body.type !== "form.replied") return null;
  const formID = String(findInEvent(body, "formID") ?? rec(body.data).id ?? "");
  return { formID, answer: rec(findInEvent(body, "answer") ?? findInEvent(body, "values")) };
}

export interface FormOptionSpec {
  readonly value: string;
  readonly label: string;
  readonly description?: string;
}

export interface FormFieldSpec {
  readonly key: string;
  readonly type: "string";
  readonly title: string;
  readonly description?: string;
  readonly required?: boolean;
  readonly default?: string;
  readonly placeholder?: string;
  readonly options?: readonly FormOptionSpec[];
  readonly custom?: boolean;
}

export interface OpenFormInput {
  readonly sessionID: string;
  readonly title: string;
  readonly metadata: Record<string, unknown>;
  readonly fields: readonly FormFieldSpec[];
}

export class ActionForms {
  private readonly handlers = new Map<string, { readonly sessionID: string; readonly handle: FormHandler }>();

  constructor(
    private readonly forms: FormApi,
    private readonly log: PluginLog,
    /** Reports a handler failure into the session, in words the person can act on. */
    private readonly onFailure: (sessionID: string, message: string) => Promise<void>,
  ) {}

  /** Creates the native form and routes its reply to `handle`. Returns the form id, or undefined when OpenCode gave none. */
  async open(input: OpenFormInput, handle: FormHandler): Promise<string | undefined> {
    const form = rec(await this.forms.create({ ...input }));
    const formID = typeof form.id === "string" ? form.id : undefined;
    if (formID) this.handlers.set(formID, { sessionID: input.sessionID, handle });
    this.log("form.opened", { formID, kind: input.metadata.kind ?? null });
    return formID;
  }

  /** Forms still waiting for a reply (for tests and for the header). */
  get pendingCount(): number {
    return this.handlers.size;
  }

  /** Routes `form.replied`. Returns true when one of this router's forms was answered. */
  async onOpenCodeEvent(event: unknown): Promise<boolean> {
    const reply = readFormReply(event);
    if (!reply) return false;
    const { formID, answer } = reply;
    const entry = this.handlers.get(formID);
    if (!entry) return false;
    this.handlers.delete(formID);
    const decision = typeof answer.decision === "string" ? answer.decision : "";
    try {
      await entry.handle({ formID, decision, answer });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.log("form.handler_failed", { formID, error: message });
      await this.onFailure(entry.sessionID, `That did not go through: ${plainFailure(error)}`).catch(() => undefined);
    }
    return true;
  }
}
