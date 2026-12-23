import type { HarnessdClient, HarnessdEvent } from "./harnessd/client.js";
import type { PluginLog } from "./log.js";
import { isOpenCard, type QuestionCard } from "./question-bridge.js";
import { PLAN_ONLY_TEXT } from "../gui/view-model.js";
import { isPlanOnlyProject } from "./discovery-notes.js";

/**
 * Needs-you (fusion plan section 15.4 C, milestone M1). When this folder's EF project needs the person while they
 * are not in the middle of a turn here (a background project raised questions, the plan is ready, a task is parked,
 * an interrupted build waits for Resume), the plugin:
 *  - posts a synthetic transcript item with `resume:false` into the project's EF sessions, so OpenCode marks the
 *    session unread without running the agent or any model, and
 *  - emits the `needsYou` RPC event, which the GUI part turns into a desktop notification whose click opens that
 *    session (`ctx.attention.notify`).
 */
export type NeedsYouReason = "question" | "plan_ready" | "task_parked" | "build_waiting" | "permission_request";

export interface NeedsYou {
  readonly key: string;
  readonly reason: NeedsYouReason;
  readonly text: string;
}

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

/** Pure mapping from a harnessd event to a needs-you notice, or null. */
export function needsYouFor(event: HarnessdEvent): NeedsYou | null {
  const payload = rec(event.payload);
  switch (event.type) {
    case "build.permission_requested": {
      // A shell command the build's agent asked to run; it is held until answered (denied after the adapter timeout).
      const requestId = typeof payload.requestId === "string" ? payload.requestId : null;
      if (requestId === null) return null;
      const detail = typeof payload.detail === "string" && payload.detail.length > 0 ? `: ${payload.detail}` : "";
      const tool = typeof payload.tool === "string" ? payload.tool : "a command";
      return { key: `permission:${requestId}`, reason: "permission_request", text: `The build wants to run ${tool}${detail}. Approve or deny it.` };
    }
    case "discovery.card": {
      const card = rec(payload.card);
      const questions = Array.isArray(card.questions) ? card.questions.length : 0;
      if (questions === 0) return null;
      const batch = typeof card.batchId === "string" ? card.batchId : String(event.seq);
      const version = typeof card.optionsVersion === "number" ? card.optionsVersion : 0;
      return {
        key: `card:${batch}:${String(version)}`,
        reason: "question",
        text: questions === 1 ? "EF needs you: 1 question is waiting." : `EF needs you: ${String(questions)} questions are waiting.`,
      };
    }
    case "pipeline.plan_preview":
      return { key: `plan:${String(payload.planId ?? event.seq)}`, reason: "plan_ready", text: "EF needs you: the plan is ready to start." };
    case "task.parked":
      return { key: `parked:${String(event.seq)}`, reason: "task_parked", text: "EF needs you: a task is parked." };
    case "recovery.build_waiting":
      return {
        key: `build_waiting:${String(event.seq)}`,
        reason: "build_waiting",
        text: "EF needs you: an interrupted build is waiting for Resume.",
      };
    default:
      return null;
  }
}

export interface NeedsYouPorts {
  /** This folder's EF project id, once known. Events of other projects are not this instance's to announce. */
  projectId(): string | null;
  projectTitle(): string;
  sessions(): readonly string[];
  /** True while a turn of this instance is running (its own card is not news). */
  busy(): boolean;
  lastTurnEndedAt(): number;
  postSynthetic(input: {
    sessionID: string;
    text: string;
    description: string;
    metadata: Record<string, string | number | boolean>;
    resume: false;
  }): Promise<unknown>;
  emit(notice: { projectId: string; title: string; reason: NeedsYouReason; text: string; sessionID: string | null }): Promise<void>;
  /**
   * Optional: when a `discovery.card` arrives outside any active turn or follow stream, open the real
   * question card in the active session so the user actually sees and can answer it instead of only
   * seeing "1 question is waiting." with no popup.
   */
  offerQuestion?(sessionID: string, text: string, card: QuestionCard): Promise<unknown>;
}

/** A card raised within this long after a turn of ours finished is that turn's own card. */
const TURN_GRACE_MS = 2_000;

export class NeedsYouWatcher {
  readonly announced: NeedsYou[] = [];
  private readonly seen = new Set<string>();
  private readonly listener = (event: HarnessdEvent): void => {
    void this.onEvent(event).catch((error: unknown) => this.log("needs_you.failed", { error: String(error) }));
  };

  constructor(
    private readonly client: HarnessdClient,
    private readonly ports: NeedsYouPorts,
    private readonly log: PluginLog,
  ) {}

  start(): void {
    this.client.on("event", this.listener);
  }

  stop(): void {
    this.client.off("event", this.listener);
  }

  private async onEvent(event: HarnessdEvent): Promise<void> {
    const projectId = this.ports.projectId();
    if (projectId === null || event.projectId !== projectId) return;
    let notice = needsYouFor(event);
    if (!notice || this.seen.has(notice.key)) return;
    if (notice.reason === "question" && (this.ports.busy() || Date.now() - this.ports.lastTurnEndedAt() < TURN_GRACE_MS)) return;
    this.seen.add(notice.key);
    // Plan only: the plan is finished and no build is waiting for them.
    if (notice.reason === "plan_ready" && (await isPlanOnlyProject(this.client))) notice = { ...notice, text: `${PLAN_ONLY_TEXT}.` };
    this.announced.push(notice);
    const sessions = this.ports.sessions();
    const latestSession = sessions.at(-1) ?? null;
    const card = event.type === "discovery.card" ? (rec(event.payload).card as QuestionCard | null | undefined) : null;
    if (notice.reason === "question" && latestSession !== null && isOpenCard(card) && this.ports.offerQuestion) {
      await this.ports
        .offerQuestion(latestSession, notice.text, card)
        .catch((error: unknown) => this.log("needs_you.question_offer_failed", { sessionID: latestSession, error: String(error) }));
    } else {
      for (const sessionID of sessions) {
        await this.ports
          .postSynthetic({
            sessionID,
            text: `[EF] ${notice.text}`,
            description: notice.text,
            metadata: { ef: true, needsYou: notice.reason, seq: event.seq },
            resume: false,
          })
          .catch((error: unknown) => this.log("needs_you.post_failed", { sessionID, error: String(error) }));
      }
    }
    await this.ports.emit({
      projectId,
      title: this.ports.projectTitle(),
      reason: notice.reason,
      text: notice.text,
      sessionID: latestSession,
    });
    this.log("needs_you.announced", { projectId, reason: notice.reason });
  }
}
