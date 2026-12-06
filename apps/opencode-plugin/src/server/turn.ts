import type { HarnessdClient } from "./harnessd/client.js";
import type { PluginLog } from "./log.js";
import type { ProjectMap } from "./project-map.js";
import {
  cardToQuestion,
  isOpenCard,
  buildAnswerParams,
  translateAnswers,
  type BridgeMap,
  type QuestionCard,
  type QuestionToolInput,
} from "./question-bridge.js";

export interface ResumeFromOffset {
  readonly turnId: string;
  readonly offset: number;
}

/** What the EF Brain model says for one turn: some text, and optionally a `question` tool call to end the step. */
export interface TurnOutcome {
  readonly text: string;
  readonly turnId?: string;
  readonly resumedFromOffset?: number;
  readonly question?: { readonly toolCallId: string; readonly input: QuestionToolInput };
}

export interface Storage {
  get(key: string): Promise<unknown>;
  set(key: string, value: never): Promise<void>;
}

interface DiscoveryLike {
  readonly phase?: string;
  readonly currentCard?: QuestionCard | null;
  readonly readiness?: { canStart?: { ready?: boolean; headline?: string; blockers?: readonly { label?: string }[] } };
}

interface ChatLike {
  readonly reply?: string | null;
  readonly turnId?: string | null;
  readonly resumedFromOffset?: number;
  readonly questionCard?: QuestionCard | null;
  readonly discovery?: DiscoveryLike;
  readonly messages?: readonly { role?: string; text?: string }[];
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};

function lastAssistantText(messages: ChatLike["messages"]): string {
  for (let index = (messages?.length ?? 0) - 1; index >= 0; index -= 1) {
    const message = messages?.[index];
    if (message?.role === "assistant" && typeof message.text === "string" && message.text.trim().length > 0) {
      return message.text.trim();
    }
  }
  return "";
}

/** One-line status for a discovery snapshot, used when harnessd returns no reply text. */
export function describeDiscovery(discovery: DiscoveryLike | undefined): string {
  const can = discovery?.readiness?.canStart;
  if (can?.ready) {
    return "Discovery is complete. I'm turning your decisions into specifications, architecture and a plan. I'll post progress here and ask you to start the build when the plan is ready.";
  }
  const headline = can?.headline?.trim();
  return headline && headline.length > 0 ? headline : "Noted.";
}

/**
 * The deterministic core of the EF Brain model: every turn is a call into harnessd, nothing is generated here.
 * Outcomes are cached by op id (and tool-call id) so a model call that OpenCode retries replays the same
 * outcome instead of posting a second turn or answering the same question twice.
 */
export class EfTurns {
  /** Outcomes prepared by slash commands; the next brain call for that session says them verbatim. */
  readonly scripted = new Map<string, TurnOutcome>();
  private readonly cache = new Map<string, TurnOutcome>();
  private readonly inFlight = new Map<string, Promise<TurnOutcome>>();

  constructor(
    private readonly client: HarnessdClient,
    private readonly projects: ProjectMap,
    private readonly storage: Storage,
    private readonly log: PluginLog,
  ) {}

  /** When the last turn of this plugin instance finished (ms epoch); 0 before any. */
  lastTurnEndedAt = 0;

  /** True while a turn is talking to harnessd: a question card it raises arrives as the turn's own answer. */
  get busy(): boolean {
    return this.inFlight.size > 0;
  }

  private once(key: string, run: () => Promise<TurnOutcome>): Promise<TurnOutcome> {
    const cached = this.cache.get(key);
    if (cached) return Promise.resolve(cached);
    const running = this.inFlight.get(key);
    if (running) return running;
    const started = run()
      .then((outcome) => {
        this.cache.set(key, outcome);
        return outcome;
      })
      .finally(() => {
        this.inFlight.delete(key);
        this.lastTurnEndedAt = Date.now();
      });
    this.inFlight.set(key, started);
    return started;
  }

  async notePartialStream(opId: string, turnId: string, offset: number): Promise<void> {
    await this.storage.set(`resume:${opId}`, { turnId, offset } as never);
  }

  async clearPartialStream(opId: string): Promise<void> {
    await this.storage.set(`resume:${opId}`, null as never);
  }

  userText(
    sessionID: string,
    text: string,
    opId: string,
    options?: { readonly resumeFrom?: ResumeFromOffset; readonly workItemId?: string },
  ): Promise<TurnOutcome> {
    return this.once(`chat:${opId}`, async () => {
      const workItemId = options?.workItemId ?? this.projects.workItemFor(sessionID);
      await this.projects.ensureOpen(sessionID, workItemId);
      const storedResume = options?.resumeFrom ?? ((await this.storage.get(`resume:${opId}`)) as ResumeFromOffset | null | undefined);
      const resumeFrom =
        storedResume &&
        typeof storedResume.turnId === "string" &&
        storedResume.turnId.length > 0 &&
        typeof storedResume.offset === "number" &&
        storedResume.offset >= 0
          ? storedResume
          : undefined;
      const response = (await this.client.call("chat.send", {
        text,
        op_id: opId,
        ...(workItemId ? { workItemId } : {}),
        ...(resumeFrom ? { resumeFrom } : {}),
      })) as ChatLike;
      await this.clearPartialStream(opId).catch(() => undefined);
      this.projects.invalidate();
      this.log("turn.chat", {
        opId,
        hasCard: !!response.questionCard,
        hasReply: typeof response.reply === "string",
        resumedFromOffset: response.resumedFromOffset,
      });
      return this.outcomeFromChat(response);
    });
  }

  answers(sessionID: string, toolCallId: string, resultText: string): Promise<TurnOutcome> {
    return this.once(`answers:${toolCallId}`, async () => {
      await this.projects.ensureOpen(sessionID);
      const map = (await this.storage.get(`qmap:${toolCallId}`)) as BridgeMap | undefined;
      if (!map) {
        this.log("turn.answers_unknown_call", { toolCallId });
        return { text: "That question is no longer open. Tell me what you'd like to change, or type your next message." };
      }
      const actions = translateAnswers(map, resultText);
      if (actions.length === 0) return { text: "I didn't get an answer to that question. Say it in your own words and I'll take it from there." };
      let last: Record<string, unknown> = {};
      let card: QuestionCard | null | undefined;
      for (const [index, action] of actions.entries()) {
        let params: Record<string, unknown> | null;
        let method: string = action.method;
        if (action.method === "discovery.answer") {
          params = buildAnswerParams(action.intent, card);
          if (!params) {
            this.log("turn.answer_skipped", { questionId: action.intent.entry.questionId });
            continue;
          }
        } else {
          params = action.params;
        }
        try {
          last = asRecord(await this.client.call(method, params, { opId: `${toolCallId}:${index}` }));
        } catch (error) {
          if (action.method !== "discovery.answer" || !/Stale optionsVersion/i.test(String(error))) throw error;
          // The card moved between our read and the call: read it again once and retry.
          const snapshot = asRecord(await this.client.call("snapshot.get", {}, { timeoutMs: 30_000 }));
          card = (asRecord(asRecord(snapshot.sections).discovery) as DiscoveryLike).currentCard;
          params = buildAnswerParams(action.intent, card);
          if (!params) continue;
          method = action.method;
          last = asRecord(await this.client.call(method, params, { opId: `${toolCallId}:${index}:retry` }));
        }
        card = (last.discovery as DiscoveryLike | undefined)?.currentCard ?? card;
        this.log("turn.answer", { method, index });
      }
      this.projects.invalidate();
      const discovery = last.discovery as DiscoveryLike | undefined;
      const nextCard = discovery?.currentCard;
      const text = lastAssistantText(last.messages as ChatLike["messages"]) || describeDiscovery(discovery);
      return this.withQuestion(text, isOpenCard(nextCard) ? nextCard : null);
    });
  }

  /** Say a harnessd result in the transcript, optionally with the card that follows it. */
  fromResult(result: unknown, fallback: string): Promise<TurnOutcome> {
    const record = asRecord(result);
    const discovery = record.discovery as DiscoveryLike | undefined;
    const card = discovery?.currentCard;
    return this.withQuestion(describeDiscovery(discovery) || fallback, isOpenCard(card) ? card : null);
  }

  private async outcomeFromChat(response: ChatLike): Promise<TurnOutcome> {
    const text =
      typeof response.resumedFromOffset === "number" && typeof response.reply === "string"
        ? response.reply
        : (typeof response.reply === "string" ? response.reply.trim() : "") ||
          lastAssistantText(response.messages) ||
          describeDiscovery(response.discovery);
    const card = response.questionCard ?? response.discovery?.currentCard;
    const base = await this.withQuestion(text, isOpenCard(card) ? card : null);
    return {
      ...base,
      ...(typeof response.turnId === "string" ? { turnId: response.turnId } : {}),
      ...(typeof response.resumedFromOffset === "number" ? { resumedFromOffset: response.resumedFromOffset } : {}),
    };
  }

  private async withQuestion(text: string, card: QuestionCard | null): Promise<TurnOutcome> {
    if (!card) return { text };
    const toolCallId = `ef-q-${card.batchId}-${Date.now().toString(36)}`;
    const { input, map } = cardToQuestion(card);
    await this.storage.set(`qmap:${toolCallId}`, map as never);
    return { text, question: { toolCallId, input } };
  }
}
