import type { MessageFile } from "./message-files.js";
import type { SelectTarget } from "../chat-target.js";
import type { HarnessdClient } from "./harnessd/client.js";
import type { PluginLog } from "./log.js";
import type { ProjectMap } from "./project-map.js";
import { CHANGE_MODEL_LABEL, leaveOutLabel, namedFeatures, runPlanChoice } from "./plan-choices.js";
import { retryPlanning } from "./plan-flow.js";
import { ACCEPT_WARNINGS_LABEL, PLAN_ACCEPT_WARNINGS_ACTION, REPAIR_RETRY_LABEL } from "../gui/view-model.js";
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
/** The two answers of the retry card a failed planning run ends with (B3.1). */
export const RETRY_LABEL = "Retry from where it stopped";
export const NOT_NOW_LABEL = "Not now";
/** The recovered run's card (B10): "Continue" runs the same `plan.retry` as "Retry from where it stopped". */
export const CONTINUE_LABEL = "Continue";
/** The repair-stop card (plan section 3). Same words as the header buttons. */
export { ACCEPT_WARNINGS_LABEL, REPAIR_RETRY_LABEL };

export interface TurnOutcome {
  readonly text: string;
  /**
   * The turn could not be completed for a reason that a plain resend fixes (the backend was unreachable, the build check
   * did not run). It is not cached by op id, so OpenCode's retry of the same message really sends it again.
   */
  readonly transient?: true;
  readonly turnId?: string;
  readonly resumedFromOffset?: number;
  readonly question?: { readonly toolCallId: string; readonly input: QuestionToolInput };
  /**
   * A turn that stays open to show a run that is already going (planning started outside a chat turn): `run` appends lines
   * to the Updates block as they happen and resolves with the closing text when the run ends.
   */
  /** Called once the chat holds this text. */
  readonly posted?: () => void;
  readonly follow?: {
    readonly run: (write: (line: string) => void, interrupted?: AbortSignal) => Promise<{ readonly text: string; readonly question?: TurnOutcome["question"]; readonly posted?: () => void }>;
  };
}

export interface Storage {
  get(key: string): Promise<unknown>;
  set(key: string, value: never): Promise<void>;
}

interface DiscoveryLike {
  readonly phase?: string;
  readonly currentCard?: QuestionCard | null;
  readonly planOnly?: boolean;
  readonly readiness?: { canStart?: { ready?: boolean; headline?: string; blockers?: readonly { label?: string }[] } };
}

interface ChatLike {
  readonly reply?: string | null;
  readonly turnId?: string | null;
  readonly resumedFromOffset?: number;
  readonly questionCard?: QuestionCard | null;
  readonly discovery?: DiscoveryLike;
  readonly messages?: readonly { role?: string; text?: string }[];
  readonly phase?: string;
  readonly planningStopped?: boolean;
  readonly restarted?: boolean;
}

/** Errors that mean the daemon did not take a send (the connection dropped, or harnessd is starting again): retried (B8). */
const SEND_RETRYABLE = /connection closed|ConnectionClosed|did not answer|starting again|not running/i;

/**
 * The exact label of a retry or recovery card, as its answer arrives from the question dock (B11). Only the exact label
 * counts: a longer message that happens to contain it is the person's own words, and goes to the chat.
 */
export function isRetryCardAnswer(text: string): boolean {
  const trimmed = text.trim();
  return trimmed === RETRY_LABEL || trimmed === CONTINUE_LABEL || trimmed === CHANGE_MODEL_LABEL;
}

/** Extracts the answer string from OpenCode's `"User has answered your questions: \"...\"=\"<answer>\""` wrapper. */
export function extractCardAnswer(resultText: string): string {
  const trimmed = resultText.trim();
  const wrapped = /="([^"]*)"\s*\.?$/.exec(trimmed);
  if (wrapped?.[1] !== undefined) return wrapped[1].trim();
  return trimmed;
}

const PLAIN_RETRY_PHRASE =
  /^(?:please\s+)?(?:\/?retry|continue|resume|try\s+again|go\s+on|keep\s+going|carry\s+on)(?:\s+(?:planning|from\s+where\s+it\s+stopped))?(?:\s+(?:please|pls))?[.!]*$/i;

function isPlainRetryPhrase(answer: string): boolean {
  return PLAIN_RETRY_PHRASE.test(answer.trim());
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
    if (discovery?.planOnly) return "I have what I need. I'm turning your decisions into a plan and will post progress here. No code will be written.";
    return "Discovery is complete. I'm turning your decisions into specifications, architecture and a plan. I'll post progress here and ask you to start the build when the plan is ready.";
  }
  const headline = can?.headline?.trim();
  return headline && headline.length > 0 ? headline : "Noted.";
}

/** What the person reads when a message could not be sent: what happened, and how to retry. */
export function unsentText(reason: string): string {
  const short = reason.replace(/\s+/g, " ").trim().slice(0, 160);
  // Retrying cannot help here: there is no model to reply with until a key is added.
  if (/add a provider key|no enabled (provider|api) key/i.test(short)) return "There is no model key yet. Add a provider key in Settings under EF Harness, then send your message again.";
  return `EF Harness could not send that message to the backend, so it was not applied. Send it again in a moment to retry.${short.length > 0 ? ` (${short})` : ""}`;
}

/**
 * The deterministic core of the EF Brain model: every turn is a call into harnessd, nothing is generated here.
 * Outcomes are cached by op id (and tool-call id) so a model call that OpenCode retries replays the same
 * outcome instead of posting a second turn or answering the same question twice.
 */
export class EfTurns {
  /** Outcomes prepared by slash commands; the next brain call for that session says them verbatim. */
  readonly scripted = new Map<string, TurnOutcome>();
  /** Sessions whose latest message is a line EF posted itself. */
  readonly ownLast = new Set<string>();
  private openStreams = 0;
  private readonly streamWaiters: Array<() => void> = [];
  private readonly cardKeys = new Set<string>();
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

  /**
   * Startup-readiness guardrail called before `projectGate`, `ensureOpen`, and `chat.send`.
   * Ensures an early user message sent while EF Harness is still booting waits for the backend
   * to start instead of failing or skipping `projectGate`.
   */
  waitForBackendReady: (() => Promise<void>) | null = null;

  /**
   * Asked before a user message reaches the build. It returns the outcome to post instead (a steering card is waiting for
   * Apply or Cancel), or null to send the message now.
   */
  steeringGate: ((sessionID: string, text: string) => Promise<TurnOutcome | null>) | null = null;

  /**
   * Asked before a user message ties its chat to this folder's project. It returns the outcome to post instead (the chat
   * is being asked whether this is a new project), or null to send the message here.
   */
  projectGate: ((sessionID: string, text: string) => Promise<TurnOutcome | null>) | null = null;
  /** A line to open this chat's next reply with (where its project was just put), taken once. */
  takeArrivalNote: ((sessionID: string) => Promise<string | undefined>) | null = null;

  /** A chat message started in this session (B10): the live planning view may attach to it. */
  onSend: ((sessionID: string) => void) | null = null;

  /** No chat turn is in flight any more (B10): deferred attaches of the live planning view run now. */
  onIdle: (() => void) | null = null;

  /**
   * The Canvas or Preview target the person pointed at (P1.3). The brain model reads it for each user message, so the
   * message's `chat.send` carries it as `selectTarget`.
   */
  chatTarget: { current(): SelectTarget | null } | null = null;

  /** Files of a message not yet sent, by session: a card may hold the message back first. */
  private readonly heldFiles = new Map<string, readonly MessageFile[]>();

  holdFiles(sessionID: string, files: readonly MessageFile[]): void {
    this.heldFiles.set(sessionID, files);
  }

  /** Targets of messages the steering gate held, by session; Apply sends the held text with the target it had. */
  private readonly heldTargets = new Map<string, SelectTarget>();

  /** The target a held message carried, taken once (Apply or Cancel). */
  takeHeldTarget(sessionID: string): SelectTarget | null {
    const held = this.heldTargets.get(sessionID) ?? null;
    this.heldTargets.delete(sessionID);
    return held;
  }

  /** True while a turn is talking to harnessd: a question card it raises arrives as the turn's own answer. */
  get busy(): boolean {
    return this.inFlight.size > 0;
  }

  /** How long a chat send the daemon did not take is retried, with the same op id, before the person is told (B8). */
  sendRetryWindowMs = 60_000;
  sendRetryDelayMs = 1_000;
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  now: () => number = () => Date.now();

  /** Retries `projects.ensureOpen` when the backend momentarily drops or restarts between gate and open. */
  private async ensureProjectOpen(sessionID: string, workItemId?: string): Promise<void> {
    const started = this.now();
    for (let attempt = 1; ; attempt += 1) {
      try {
        await this.projects.ensureOpen(sessionID, workItemId);
        return;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!SEND_RETRYABLE.test(message) || this.now() - started >= this.sendRetryWindowMs) throw error;
        this.log("turn.open_retry", { sessionID, attempt, error: message });
        await this.sleep(this.sendRetryDelayMs);
      }
    }
  }

  /**
   * `chat.send`, queued while the backend is busy or restarting (B8): a send that the connection dropped on, or that
   * harnessd did not take because it is starting again, is sent again with the SAME op id for up to `sendRetryWindowMs`.
   * Other errors are not retried: they say what went wrong.
   */
  private async sendChat(params: Record<string, unknown>): Promise<unknown> {
    const started = this.now();
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.client.call("chat.send", params);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!SEND_RETRYABLE.test(message) || this.now() - started >= this.sendRetryWindowMs) throw error;
        this.log("turn.send_retry", { opId: params.op_id, attempt, error: message });
        await this.sleep(this.sendRetryDelayMs);
      }
    }
  }

  private once(key: string, run: () => Promise<TurnOutcome>): Promise<TurnOutcome> {
    const cached = this.cache.get(key);
    if (cached) return Promise.resolve(cached);
    const running = this.inFlight.get(key);
    if (running) return running;
    const started = run()
      .then((outcome) => {
        // A transient outcome is not remembered: the same op id, sent again, must really run (BUG-032).
        if (outcome.transient !== true) this.cache.set(key, outcome);
        return outcome;
      })
      .finally(() => {
        this.inFlight.delete(key);
        this.lastTurnEndedAt = Date.now();
        if (this.inFlight.size === 0) this.onIdle?.();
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

  async userText(
    sessionID: string,
    text: string,
    opId: string,
    options?: Parameters<EfTurns["sendUserText"]>[3],
  ): Promise<TurnOutcome> {
    const outcome = await this.sendUserText(sessionID, text, opId, options);
    const note = await this.takeArrivalNote?.(sessionID);
    return note ? { ...outcome, text: outcome.text ? `${note}\n\n${outcome.text}` : note } : outcome;
  }

  private sendUserText(
    sessionID: string,
    text: string,
    opId: string,
    options?: {
      readonly resumeFrom?: ResumeFromOffset;
      readonly workItemId?: string;
      readonly skipSteeringGate?: boolean;
      readonly skipProjectGate?: boolean;
      /** The Canvas or Preview target this message is about; sent as `chat.send`'s `selectTarget` when set. */
      readonly selectTarget?: SelectTarget | null;
    },
  ): Promise<TurnOutcome> {
    // A retry card's label, typed or picked in the question dock, is planning's answer: plan.retry runs once, with no
    // chat-model turn (B11). Anything else is the chat's own message.
    if (isRetryCardAnswer(text)) return this.once(`card:${opId}`, () => this.retryAnswer(sessionID, text, undefined, opId));
    this.onSend?.(sessionID);
    return this.once(`chat:${opId}`, async () => {
      // Read once, now: a selection made while this message is in flight is for the next message.
      const pointed = options?.selectTarget ?? null;
      try {
        // Wait for EF Harness to finish starting (or recover) BEFORE projectGate/ensureOpen so an early message
        // sent during startup never skips the project card or fails with a transient backend-not-ready error.
        if (this.waitForBackendReady) await this.waitForBackendReady();
        // The folder's project is opened before the gate, so the gate's preview and chat.send both name this folder's project (BUG-033b).
        const workItemId = options?.workItemId ?? this.projects.workItemFor(sessionID);
        if (options?.skipProjectGate !== true && this.projectGate) {
          // Before ensureOpen, which links this chat to the folder's project.
          const asked = await this.projectGate(sessionID, text);
          if (asked) return asked;
        }
        await this.ensureProjectOpen(sessionID, workItemId);
        if (options?.skipSteeringGate !== true && this.steeringGate) {
          const held = await this.steeringGate(sessionID, text);
          if (held) {
            if (pointed) this.heldTargets.set(sessionID, pointed);
            return held;
          }
        }
        const storedResume = options?.resumeFrom ?? ((await this.storage.get(`resume:${opId}`)) as ResumeFromOffset | null | undefined);
        const resumeFrom =
          storedResume &&
          typeof storedResume.turnId === "string" &&
          storedResume.turnId.length > 0 &&
          typeof storedResume.offset === "number" &&
          storedResume.offset >= 0
            ? storedResume
            : undefined;
        const response = (await this.sendChat({
          text,
          op_id: opId,
          // The chat thread (OpenCode session) the message came from (agent E: scopes the discovery transcript).
          threadId: sessionID,
          ...(workItemId ? { workItemId } : {}),
          ...(resumeFrom ? { resumeFrom } : {}),
          ...(pointed ? { selectTarget: pointed } : {}),
          ...(this.heldFiles.has(sessionID) ? { attachments: this.heldFiles.get(sessionID) } : {}),
        })) as ChatLike;
        this.heldFiles.delete(sessionID);
        await this.clearPartialStream(opId).catch(() => undefined);
        this.projects.invalidate();
        this.log("turn.chat", {
          opId,
          hasCard: !!response.questionCard,
          hasReply: typeof response.reply === "string",
          resumedFromOffset: response.resumedFromOffset,
        });
        return this.outcomeFromChat(response);
      } catch (error) {
        // The message did not reach the build. Say so in words that tell the person to send it again; never cache it (BUG-031, BUG-032).
        const message = error instanceof Error ? error.message : String(error);
        this.log("turn.send_failed", { sessionID, opId, error: message });
        return { text: unsentText(message), transient: true };
      }
    });
  }

  /** Streams (chat turns and follow turns) that are open now. A failure during one may end with a retry card. */
  streamOpened(): void {
    this.openStreams += 1;
  }

  streamClosed(): void {
    this.openStreams = Math.max(0, this.openStreams - 1);
    if (this.openStreams > 0) return;
    for (const waiter of this.streamWaiters.splice(0)) waiter();
  }

  /** Runs `callback` once no stream is open: at once when none is, else when the last one closes. */
  afterStreams(callback: () => void): void {
    if (this.openStreams === 0) callback();
    else this.streamWaiters.push(callback);
  }

  /** True when a retry card for this failure was shown (B4.3: then no native retry form for it). */
  cardShownFor(failureKey: string): boolean {
    return this.cardKeys.has(failureKey);
  }

  /**
   * The card a failed planning run ends with (B3.1): "Retry from where it stopped" runs the same `plan.retry` as /retry,
   * and "Not now" does nothing. The answer is routed by `retrymap:` storage in `answers`.
   */
  async retryOffer(failure: string, failureKey = "project:"): Promise<TurnOutcome> {
    this.cardKeys.add(failureKey);
    const toolCallId = `ef-r-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const features = await namedFeatures(this.client, failure);
    const leaveOut = Object.fromEntries(features.map((feature) => [leaveOutLabel(feature.title), feature.id]));
    await this.storage.set(`retrymap:${toolCallId}`, { kind: "retry", leaveOut } as never);
    const input: QuestionToolInput = {
      questions: [
        {
          header: "Planning stopped",
          question: "Run planning again from where it stopped?",
          options: [
            { label: RETRY_LABEL, description: "Picks the run up where it failed. Progress shows here." },
            { label: CHANGE_MODEL_LABEL, description: "Runs planning again on another connection you set up." },
            ...features.map((feature) => ({ label: leaveOutLabel(feature.title), description: "Plans the app without this feature." })),
            { label: NOT_NOW_LABEL, description: "Leaves the plan stopped. /retry works whenever you are ready." },
          ],
        },
      ],
    };
    return { text: failure, question: { toolCallId, input } };
  }

  /**
   * The card a run that was resumed after a restart offers (B10): Continue and Retry from where it stopped. Both run the
   * same `plan.retry`; the card is keyed so one recovery posts one card.
   */
  async recoveryOffer(failure: string, failureKey: string): Promise<TurnOutcome> {
    this.cardKeys.add(failureKey);
    const toolCallId = `ef-r-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    await this.storage.set(`retrymap:${toolCallId}`, { kind: "retry" } as never);
    const input: QuestionToolInput = {
      questions: [
        {
          header: "Planning was interrupted",
          question: "Continue planning from where it stopped?",
          options: [
            { label: CONTINUE_LABEL, description: "Picks the run up where it stopped. Progress shows here." },
            { label: RETRY_LABEL, description: "Runs planning again from where it stopped. Finished work is kept." },
          ],
        },
      ],
    };
    return { text: failure, question: { toolCallId, input } };
  }

  /**
   * The card when a repair pass stops with gaps left. Retry is `plan.retry`. Accept with warnings is
   * `plan.acceptWarnings` and is only sent when every remaining gap is G4 or G5. A missing daemon handler
   * is reported; it is not treated as success.
   */
  async repairStopOffer(failure: string, failureKey: string, acceptEnabled: boolean): Promise<TurnOutcome> {
    this.cardKeys.add(failureKey);
    const toolCallId = `ef-r-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    await this.storage.set(`retrymap:${toolCallId}`, { kind: "repair-stop", acceptEnabled } as never);
    const input: QuestionToolInput = {
      questions: [
        {
          header: "Planning stopped",
          question: "Retry planning, or accept the remaining warnings?",
          options: [
            { label: REPAIR_RETRY_LABEL, description: "Runs planning again from where it stopped. Finished work is kept." },
            {
              label: ACCEPT_WARNINGS_LABEL,
              description: acceptEnabled
                ? "Keeps the plan. Only G4 and G5 gaps are still open."
                : "Unavailable while a gap other than G4 or G5 remains.",
            },
          ],
        },
      ],
    };
    return { text: failure, question: { toolCallId, input } };
  }

  /**
   * Handles answers to the retry card: picking Retry/Continue (or typing a plain retry phrase) calls `plan.retry`;
   * picking "Not now" leaves planning stopped; typing any other text (a question or a "continue, but change ..."
   * instruction) is sent to chat so the person is never forced to use buttons only.
   */
  private async retryAnswer(sessionID: string, resultText: string, mapped?: unknown, opId?: string): Promise<TurnOutcome> {
    if (asRecord(mapped).kind === "repair-stop") {
      return this.repairStopAnswer(sessionID, resultText, asRecord(mapped).acceptEnabled === true, opId);
    }
    const answer = extractCardAnswer(resultText);
    if (answer === NOT_NOW_LABEL || resultText.trim() === NOT_NOW_LABEL) {
      return { text: "Planning stays stopped. Say /retry when you want to run it again from where it stopped." };
    }
    const leaveOut = Object.entries(asRecord(asRecord(mapped).leaveOut)).find(([label]) => answer === label || resultText.includes(label));
    if (leaveOut) return { text: await runPlanChoice(this.client, { method: "plan.leaveOutFeature", featureId: String(leaveOut[1]) }) };
    if (answer === CHANGE_MODEL_LABEL || resultText.includes(CHANGE_MODEL_LABEL)) {
      return { text: await runPlanChoice(this.client, { method: "plan.changeModel" }) };
    }
    const wantsRetry =
      answer === RETRY_LABEL ||
      answer === CONTINUE_LABEL ||
      resultText.includes(RETRY_LABEL) ||
      resultText.includes(CONTINUE_LABEL) ||
      isPlainRetryPhrase(answer);
    if (!wantsRetry) {
      if (answer.length > 0) {
        return this.sendUserText(sessionID, answer, `retry-text:${opId ?? Date.now().toString(36)}`, { skipProjectGate: true });
      }
      return { text: "Planning stays stopped. Say /retry when you want to run it again from where it stopped." };
    }
    try {
      const result = await retryPlanning(this.client);
      if (!result.triggered && !/already running/i.test(result.message)) {
        return this.retryOffer(`${result.message} /retry works too.`, `retry-not-started:${opId ?? Date.now().toString(36)}`);
      }
      return { text: `${result.message} /retry works too.` };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.log("turn.retry_failed", { error: message });
      return this.retryOffer(
        `Planning could not be restarted: ${message}. Say /retry to try again.`,
        `retry-failed:${opId ?? Date.now().toString(36)}`,
      );
    }
  }

  /** Accept is refused while a non-G4/G5 gap remains. A daemon that has no handler does not count as accepted. */
  private async repairStopAnswer(sessionID: string, resultText: string, acceptEnabled: boolean, opId?: string): Promise<TurnOutcome> {
    const answer = extractCardAnswer(resultText);
    if (resultText.includes(ACCEPT_WARNINGS_LABEL)) {
      if (!acceptEnabled) {
        return { text: "Accept with warnings stays off while a gap other than G4 or G5 remains. Retry is still available." };
      }
      try {
        const result = asRecord(await this.client.call(PLAN_ACCEPT_WARNINGS_ACTION, { wait: false }, { timeoutMs: 120_000 }));
        if (result.accepted === true || result.triggered === true) {
          return { text: typeof result.message === "string" ? result.message : "Accepted with warnings." };
        }
        return { text: "Accept with warnings was not applied. The backend has no handler for it yet." };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.log("turn.accept_warnings_failed", { error: message });
        return { text: `Accept with warnings was not applied: ${message}` };
      }
    }
    if (
      resultText.includes(REPAIR_RETRY_LABEL) ||
      resultText.includes(RETRY_LABEL) ||
      resultText.includes(CONTINUE_LABEL) ||
      isPlainRetryPhrase(answer)
    ) {
      return this.retryAnswer(sessionID, RETRY_LABEL, undefined, opId);
    }
    if (answer.length > 0 && answer !== NOT_NOW_LABEL) {
      return this.sendUserText(sessionID, answer, `repair-text:${opId ?? Date.now().toString(36)}`, { skipProjectGate: true });
    }
    return { text: "Planning stays stopped. Say /retry when you want to run it again from where it stopped." };
  }

  answers(sessionID: string, toolCallId: string, resultText: string): Promise<TurnOutcome> {
    return this.once(`answers:${toolCallId}`, async () => {
      await this.projects.ensureOpen(sessionID);
      const retryMapped = await this.storage.get(`retrymap:${toolCallId}`);
      if (retryMapped) return this.retryAnswer(sessionID, resultText, retryMapped, toolCallId);
      const map = (await this.storage.get(`qmap:${toolCallId}`)) as BridgeMap | undefined;
      if (!map) {
        // A retry or recovery card whose id is not in the map (a restart, a copy of the card): its label still runs planning (B11).
        if (resultText.includes(RETRY_LABEL) || resultText.includes(CONTINUE_LABEL)) return this.retryAnswer(sessionID, resultText, undefined, toolCallId);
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
          last = asRecord(await this.client.call(method, { ...params, threadId: sessionID }, { opId: `${toolCallId}:${index}` }));
        } catch (error) {
          if (action.method !== "discovery.answer" || !/Stale optionsVersion/i.test(String(error))) throw error;
          // The card moved between our read and the call: read it again once and retry.
          const snapshot = asRecord(await this.client.call("snapshot.get", {}, { timeoutMs: 30_000 }));
          card = (asRecord(asRecord(snapshot.sections).discovery) as DiscoveryLike).currentCard;
          params = buildAnswerParams(action.intent, card);
          if (!params) continue;
          method = action.method;
          last = asRecord(await this.client.call(method, { ...params, threadId: sessionID }, { opId: `${toolCallId}:${index}:retry` }));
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
    const stillStopped = !isOpenCard(card) && response.restarted !== true && (response.planningStopped === true || response.phase === "stopped");
    const base = stillStopped
      ? await this.retryOffer(text, `stopped-chat:${response.turnId ?? Date.now().toString(36)}`)
      : await this.withQuestion(text, isOpenCard(card) ? card : null);
    return {
      ...base,
      ...(typeof response.turnId === "string" ? { turnId: response.turnId } : {}),
      ...(typeof response.resumedFromOffset === "number" ? { resumedFromOffset: response.resumedFromOffset } : {}),
    };
  }

  /** Offer an open discovery question card (e.g. when architecture/spec reopens discovery) via the native question tool. */
  questionOffer(text: string, card: QuestionCard): Promise<TurnOutcome> {
    return this.withQuestion(text, isOpenCard(card) ? card : null);
  }

  private async withQuestion(text: string, card: QuestionCard | null): Promise<TurnOutcome> {
    if (!card) return { text };
    const toolCallId = `ef-q-${card.batchId}-${Date.now().toString(36)}`;
    const { input, map } = cardToQuestion(card);
    await this.storage.set(`qmap:${toolCallId}`, map as never);
    return { text, question: { toolCallId, input } };
  }
}
