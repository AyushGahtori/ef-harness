import type { ActionForms, FormReply } from "./action-forms.js";
import type { HarnessdClient } from "./harnessd/client.js";
import { withinMs } from "./harnessd/bounded.js";
import type { TurnOutcome } from "./turn.js";

/**
 * Mid-build steering card (MUST 4). Before a chat message reaches the build, the daemon's dry-run (`chat.preview`) says which
 * tasks the change would hold, which keep running, and whether it pauses or stops the build. When the change would touch the
 * build, the person sees that in a card with Apply and Cancel; nothing reaches the build until Apply, and Apply sends the
 * same text through the real steering path (`chat.send`).
 */

export const APPLY_STEERING = "Apply the change";
export const CANCEL_STEERING = "Cancel";
export const CANNOT_CHECK_TEXT =
  "I couldn't check what that change would do to the build, so nothing was applied. Send it again in a moment.";

export interface SteeringPreviewView {
  readonly affectedTasks: readonly { readonly taskId: string; readonly featureId: string }[];
  readonly unaffectedTasks: readonly string[];
  readonly control: "pause" | "stop" | null;
  /** The message takes something out, so what has not started is not built. */
  readonly removes: boolean;
}

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

/** The daemon's preview, read defensively: anything that is not a well-formed preview reads as null. */
export function readSteeringPreview(value: unknown): SteeringPreviewView | null {
  const body = rec(value);
  if (!Array.isArray(body.affectedTasks) || !Array.isArray(body.unaffectedTasks)) return null;
  const affectedTasks = body.affectedTasks
    .map((task) => rec(task))
    .filter((task) => typeof task.taskId === "string")
    .map((task) => ({ taskId: String(task.taskId), featureId: typeof task.featureId === "string" ? task.featureId : "" }));
  const unaffectedTasks = body.unaffectedTasks.filter((id): id is string => typeof id === "string");
  const control = body.control === "pause" || body.control === "stop" ? body.control : null;
  const removes = Array.isArray(body.intents) && body.intents.some((entry) => rec(entry).intent === "remove");
  return { affectedTasks, unaffectedTasks, control, removes };
}

/** The card's words: what changes, what keeps running, and whether the whole build pauses or stops. */
export function describeSteeringPreview(preview: SteeringPreviewView): string {
  const lines: string[] = [];
  if (preview.control === "pause") lines.push("Pauses the whole build: running workers park at a safe point.");
  if (preview.control === "stop") lines.push("Stops the whole build: running workers end, and work in progress is kept.");
  if (preview.affectedTasks.length > 0) {
    const held = preview.affectedTasks
      .map((task) => (task.featureId.length > 0 ? `${task.taskId} (feature ${task.featureId})` : task.taskId))
      .join(", ");
    lines.push(
      preview.removes
        ? `Takes out: ${held}. Tasks not started yet are not built. Tasks already running keep running and get a follow-up task.`
        : `Changes: ${held}. Tasks not started yet get the change. Tasks already running keep running and get a follow-up task.`,
    );
  }
  if (preview.control === null && preview.unaffectedTasks.length > 0) {
    lines.push(`Not affected: ${preview.unaffectedTasks.join(", ")}.`);
  }
  return lines.join(" ");
}

export interface SteeringPreviewHost {
  readonly client: HarnessdClient;
  readonly forms: ActionForms;
  /** Posts an outcome into the session, including any question card it carries. */
  readonly post: (sessionID: string, outcome: TurnOutcome) => Promise<void>;
  /** Sends the message to the build through the real steering path. Must not consult this gate again. */
  readonly apply: (sessionID: string, text: string) => Promise<TurnOutcome>;
  readonly log: (event: string, fields: Record<string, unknown>) => void;
}

export class SteeringPreviewFlow {
  constructor(private readonly host: SteeringPreviewHost) {}

  /**
   * Called before a user message reaches the build. Returns the outcome to post instead of sending (a card is waiting for
   * Apply or Cancel), or null to send the message now (a question, an addition, or no build running).
   */
  async gate(sessionID: string, text: string): Promise<TurnOutcome | null> {
    const trimmed = text.trim();
    if (trimmed.length === 0) return null;
    // The gate protects a running build only (BUG-031). With no build running, or the status unreadable within 3 s, there is
    // nothing to protect: the message goes on to chat.send, which reports a connection problem in its own words.
    const status = rec(
      await withinMs(this.host.client.call<Record<string, unknown>>("daemon.status", {}, { timeoutMs: 3_000 }), 3_000, "build status timed out").catch(
        () => null,
      ),
    );
    if (status.buildRunning !== true) return null;
    let preview: SteeringPreviewView | null = null;
    try {
      preview = readSteeringPreview(await this.host.client.call("chat.preview", { text: trimmed }, { timeoutMs: 15_000 }));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.host.log("steering.preview_failed", { message });
    }
    // Fail closed while a build runs: when the preview cannot say what the change would do (an error, or a reply that is not
    // a preview), nothing is sent to the build. Transient: the same message sent again gets a fresh check (BUG-032).
    if (!preview) return { text: CANNOT_CHECK_TEXT, transient: true };
    if (preview.affectedTasks.length === 0 && preview.control === null) return null;
    await this.host.forms.open(
      {
        sessionID,
        title: "Review this change to the build",
        metadata: { kind: "ef.steering_preview" },
        fields: [
          {
            key: "decision",
            type: "string",
            title: "Apply this change to the build?",
            description: describeSteeringPreview(preview),
            required: true,
            default: CANCEL_STEERING,
            custom: false,
            options: [
              { value: APPLY_STEERING, label: APPLY_STEERING, description: "Send the change to the build now" },
              { value: CANCEL_STEERING, label: CANCEL_STEERING, description: "Nothing changes in the build" },
            ],
          },
        ],
      },
      (reply: FormReply) => this.answer(sessionID, trimmed, reply),
    );
    return { text: "Waiting for your Apply or Cancel on that change. Nothing has changed in the build yet." };
  }

  /** Apply sends the same text through the real steering path; Cancel leaves the build as it was. */
  async answer(sessionID: string, text: string, reply: FormReply): Promise<void> {
    if (reply.decision !== APPLY_STEERING) {
      await this.host.post(sessionID, { text: "Steering change cancelled. Nothing was applied to the build." });
      return;
    }
    const outcome = await this.host.apply(sessionID, text);
    if (outcome.text.length > 0 || outcome.question) await this.host.post(sessionID, outcome);
  }
}
