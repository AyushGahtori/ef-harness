import { getSharedSecretRedactor } from "@ef-harness/shared-contracts";
import type { SwarmEvent } from "@ef-harness/shared-contracts";

/** Maps free text to its redacted form. The default is the repo's shared secret redactor. */
export type TextRedactor = (text: string) => string;

export const defaultTextRedactor: TextRedactor = (text) => getSharedSecretRedactor().redact(text);

/**
 * Returns the event with every free-text field passed through `redact`. Ids, verbs, statuses and numbers
 * are not free text and are returned unchanged. The emitter applies this before the event is persisted or
 * published, so the stored row and the live stream carry the same redacted text.
 */
export function redactSwarmEvent(event: SwarmEvent, redact: TextRedactor): SwarmEvent {
  switch (event.t) {
    case "swarm.started":
      return {
        ...event,
        goal: { title: redact(event.goal.title), summary: redact(event.goal.summary) },
      };
    case "thread.upserted":
      return {
        ...event,
        thread: { ...event.thread, title: redact(event.thread.title), description: redact(event.thread.description) },
      };
    case "worker.action":
      return { ...event, object: redact(event.object) };
    case "context.request":
      return { ...event, topic: redact(event.topic) };
    case "context.updated":
      return { ...event, items: event.items.map((item) => ({ ...item, title: redact(item.title) })) };
    case "board.post":
      return { ...event, post: { ...event.post, body: redact(event.post.body) } };
    case "task.completed":
      return { ...event, summary: redact(event.summary) };
    case "task.failed":
      return { ...event, error: redact(event.error) };
    case "waiting.on":
      return { ...event, reason: redact(event.reason) };
    case "question.pending":
      return { ...event, text: redact(event.text) };
    default:
      return event;
  }
}
