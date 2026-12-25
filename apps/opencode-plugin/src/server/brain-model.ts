import { messageFiles, type MessageFile } from "./message-files.js";
import crypto from "node:crypto";
import type { HarnessdClient, HarnessdEvent } from "./harnessd/client.js";
import type { PluginLog } from "./log.js";
import { toolResultText } from "./question-bridge.js";
import { StructuredOutputGate } from "./thought-gate.js";
import { LiveProgress } from "./live-progress.js";
import { failureKeyOf } from "./retry-dedupe.js";
import { DraftTicker, isLiveProgressType, statusHeader, ThinkingStream, thoughtDelta } from "./thinking.js";
import type { EfTurns, TurnOutcome } from "./turn.js";
import { plainFailure } from "./reason-text.js";

export const BRAIN_PACKAGE = "@ef-harness/brain";

interface PromptPart {
  readonly type?: string;
  readonly text?: string;
  readonly toolCallId?: string;
  readonly toolName?: string;
  readonly output?: unknown;
  readonly result?: unknown;
  readonly data?: unknown;
  readonly url?: unknown;
  readonly mediaType?: unknown;
  readonly filename?: unknown;
}
interface PromptMessage {
  readonly role: string;
  readonly content?: unknown;
}
interface StreamOptions {
  readonly prompt: readonly PromptMessage[];
  readonly headers?: Record<string, string | undefined>;
  readonly abortSignal?: AbortSignal;
}

/**
 * The token usage of a turn. The backend does not report per-turn tokens on `chat.send`, so every count is undefined:
 * OpenCode shows n/a, not a false 0 (BUG-041).
 */
const NO_USAGE = {
  inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: undefined, text: undefined, reasoning: undefined },
};

const parts = (message: PromptMessage): PromptPart[] => (Array.isArray(message.content) ? (message.content as PromptPart[]) : []);

function headerOf(headers: StreamOptions["headers"], name: string): string | undefined {
  for (const [key, value] of Object.entries(headers ?? {})) if (key.toLowerCase() === name && value) return value;
  return undefined;
}

/** Latest turn of the prompt: the user's words, or the answers to the question the brain last asked. */
export type BrainInput =
  | { readonly kind: "text"; readonly text: string; readonly messageCount: number; readonly files?: readonly MessageFile[] }
  | { readonly kind: "answers"; readonly toolCallId: string; readonly resultText: string }
  | { readonly kind: "empty" };

/** `own`: the latest message is a line EF posted, which the context hook saw from the message's metadata. */
export function latestInput(prompt: readonly PromptMessage[], own = false): BrainInput {
  for (let index = prompt.length - 1; index >= 0; index -= 1) {
    const message = prompt[index];
    if (!message || message.role === "system") continue;
    if (message.role === "tool") {
      const result = parts(message).find((part) => part.type === "tool-result" && part.toolName === "question") ??
        parts(message).find((part) => part.type === "tool-result");
      if (!result?.toolCallId) return { kind: "empty" };
      return { kind: "answers", toolCallId: result.toolCallId, resultText: toolResultText(result.output ?? result.result) };
    }
    if (message.role === "user") {
      const text = parts(message)
        .filter((part) => part.type === "text")
        .map((part) => part.text ?? "")
        .join("\n")
        .trim();
      const { files, skipped } = messageFiles(parts(message));
      const said = [text, ...skipped].filter(Boolean).join("\n") || (files.length > 0 ? "I attached these files." : "");
      // A turn the host runs again after a restart can end in a line EF posted itself: nobody said it, so nothing is asked.
      if (said.length === 0 || (files.length === 0 && own)) return { kind: "empty" };
      return { kind: "text", text: said, messageCount: index + 1, ...(files.length > 0 ? { files } : {}) };
    }
    return { kind: "empty" };
  }
  return { kind: "empty" };
}

/**
 * Notes whether the message a turn answers is one EF posted. Only the host's context hook gets the stored metadata (it
 * is not sent to the model), and a person may paste a line of EF's to ask about it, so the words do not tell.
 */
export function noteOwnLine(own: Set<string>, sessionID: string, messages: readonly unknown[]): void {
  const last = (messages as readonly { readonly role?: string; readonly metadata?: { readonly ef?: unknown } }[]).filter((message) => message.role !== "system").at(-1);
  if (last?.role === "user" && last.metadata?.ef) own.add(sessionID);
  else own.delete(sessionID);
}

/** Stable across OpenCode's retries of the same model call, different for a repeated sentence later on. */
export function opIdFor(sessionID: string, input: Extract<BrainInput, { kind: "text" }>): string {
  return `oc-${crypto.createHash("sha256").update(`${sessionID}\n${input.messageCount}\n${input.text}`).digest("hex").slice(0, 32)}`;
}

/** The events that start a pipeline run's live lines inside a chat turn: a non-discovery stage, an activity line, or the architecture. */
function startsRunLines(event: HarnessdEvent): boolean {
  if (event.type === "pipeline.stage") {
    const stage = (event.payload as Record<string, unknown> | undefined)?.stage;
    return typeof stage === "string" && stage !== "discovery";
  }
  return event.type === "pipeline.activity" || event.type === "canvas.architecture.published";
}

/** Events a run's LiveProgress prints once it has started: its pipeline and canvas events, and the model calls. */
function isRunLineEvent(event: HarnessdEvent): boolean {
  return isLiveProgressType(event.type) || event.type === "model.thinking.started" || event.type === "model.thinking.completed";
}

/**
 * EF Brain: an AI SDK `LanguageModelV3` whose "model" is harnessd. It never calls an LLM; `doStream` turns the
 * latest user turn (or the question's answers) into a harnessd call, streams harnessd's activity as reasoning,
 * the reply as text, and a pending question card as a `question` tool call.
 */
export class HarnessdBrainModel {
  readonly specificationVersion = "v3";
  readonly provider = "ef-harness";
  readonly supportedUrls = {};

  constructor(
    readonly modelId: string,
    private readonly client: HarnessdClient,
    private readonly turns: EfTurns,
    private readonly log: PluginLog,
    /** Whether a harnessd event belongs to this folder's project; the model's thoughts of other projects are left out. */
    private readonly accepts: (event: HarnessdEvent) => boolean = () => true,
    /** Spend so far, for the cost in a planning run's live lines. Null when unknown. */
    private readonly costUsd: () => number | null = () => null,
  ) {}

  doGenerate(): never {
    throw new Error("EF Brain only streams");
  }

  async doStream(options: StreamOptions): Promise<{ stream: ReadableStream<unknown> }> {
    const sessionID = headerOf(options.headers, "x-opencode-session-id") ?? "unknown-session";
    const resumeTurnId = headerOf(options.headers, "x-ef-resume-turn-id");
    const resumeOffsetRaw = headerOf(options.headers, "x-ef-resume-offset");
    const resumeOffset = resumeOffsetRaw !== undefined ? Number(resumeOffsetRaw) : NaN;
    const resumeFrom =
      resumeTurnId && Number.isInteger(resumeOffset) && resumeOffset >= 0
        ? { turnId: resumeTurnId, offset: resumeOffset }
        : undefined;
    const workItemId = headerOf(options.headers, "x-ef-work-item-id");
    const input = latestInput(options.prompt, this.turns.ownLast?.has(sessionID) === true);
    const turns = this.turns;
    const client = this.client;
    const log = this.log;
    const accepts = this.accepts;
    const costUsd = this.costUsd;
    let seq = 0;
    const id = (): string => `brain-${Date.now().toString(36)}-${(seq += 1)}`;

    // Fires when the person stops this turn, whether the host aborts the call or drops the stream.
    const interrupted = new AbortController();
    if (options.abortSignal?.aborted) interrupted.abort();
    else options.abortSignal?.addEventListener("abort", () => interrupted.abort(), { once: true });

    // A cancelled reply (the window closed) stops listening and writes nothing more (L7).
    let cancelled = false;
    let detach = (): void => undefined;
    const stream = new ReadableStream({
      cancel() {
        cancelled = true;
        detach();
        interrupted.abort();
      },
      async start(controller) {
        const send = (part: Parameters<typeof controller.enqueue>[0]): void => {
          if (!cancelled) controller.enqueue(part);
        };
        // The turn is open until its closing card is attached: a failure in it may show the retry card (B4.3).
        turns.streamOpened();
        // The count is released however the turn ends, so a throw here cannot keep native retry forms suppressed (B5.1).
        try {
        const reasoningId = id();
        let reasoningOpen = false;
        // The reasoning block: a one-line status header, then the model's own streamed thoughts (see thinking.ts).
        const thoughts = new ThinkingStream((delta) => {
          if (!reasoningOpen) {
            send({ type: "reasoning-start", id: reasoningId });
            reasoningOpen = true;
          }
          send({ type: "reasoning-delta", id: reasoningId, delta });
        });
        // Raw JSON from a structured call never streams: only reasoning and plain-text drafts (see thought-gate.ts).
        const gate = new StructuredOutputGate();
        const drafts = new DraftTicker();
        // A follow turn (a planning run's live Updates) is printed by the follow's own LiveProgress (planning-follow.ts).
        // A chat turn that starts a pipeline run gets its own LiveProgress here. Either way each event is printed once.
        const scripted = turns.scripted.get(sessionID);
        const following = scripted?.follow !== undefined;
        let runLines: LiveProgress | null = null;
        // The failure of a planning run this turn started, if it ended in one (B3.1). Held in an object: a closure
        // assignment to a plain `let` would read back as null here.
        const runFailure: { text: string | null; key: string } = { text: null, key: "project:" };
        // Same reason as runFailure: a `let` written inside onEvent is still null after the await.
        const runRepair: { stopped: { readonly text: string; readonly accept: { readonly enabled: boolean } } | null } = { stopped: null };
        const onEvent = (event: HarnessdEvent): void => {
          if (!accepts(event)) return;
          const now = Date.now();
          drafts.observe(event, now);
          let printedByRunLines = false;
          if (following) {
            printedByRunLines = isLiveProgressType(event.type);
          } else {
            runLines ??= startsRunLines(event) ? new LiveProgress({ costUsd }) : null;
            if (runLines !== null && isRunLineEvent(event)) {
              printedByRunLines = true;
              for (const line of runLines.ingest(event, now)) thoughts.line(line);
              if (runLines.result?.kind === "failed") {
                runFailure.text = runLines.result.text;
                runFailure.key = failureKeyOf(event);
                runRepair.stopped = runLines.repairBlock.stopped;
              }
            }
          }
          const header = printedByRunLines ? null : statusHeader(event);
          if (header) thoughts.status(header);
          const delta = thoughtDelta(event);
          if (!delta) return;
          if (gate.allows(delta, event)) {
            thoughts.thought(delta);
          } else {
            // Hidden structured draft or JSON reasoning: a throttled "drafting" line instead of the JSON.
            const tick = drafts.blocked(delta.callId ?? "", delta.text.length, now);
            if (tick) thoughts.line(tick);
          }
        };
        client.on("event", onEvent);
        detach = () => client.off("event", onEvent);
        send({ type: "stream-start", warnings: [] });
        let outcome: TurnOutcome;
        try {
          if (scripted) {
            turns.scripted.delete(sessionID);
            outcome = scripted.follow
              ? await scripted.follow.run((line) => thoughts.line(line), interrupted.signal).then((closing) =>
                  ({ text: closing.text, ...(closing.question ? { question: closing.question } : {}), ...(closing.posted ? { posted: closing.posted } : {}) }),
                )
              : scripted;
          } else if (input.kind === "text") {
            if (input.files) turns.holdFiles(sessionID, input.files);
            outcome = await turns.userText(sessionID, input.text, opIdFor(sessionID, input), {
              ...(resumeFrom ? { resumeFrom } : {}),
              ...(workItemId ? { workItemId } : {}),
              // The person's own message: it carries the Canvas or Preview target they pointed at, if any (P1.3).
              selectTarget: turns.chatTarget?.current() ?? null,
            });
          } else if (input.kind === "answers") {
            outcome = await turns.answers(sessionID, input.toolCallId, input.resultText);
          } else if (options.prompt.at(-1)?.role === "user") {
            outcome = { text: "" };
          } else {
            outcome = { text: "I didn't catch that. Tell me about the product you want to build." };
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          log("brain.turn_failed", { sessionID, error: message });
          outcome = { text: `EF Harness could not complete that step: ${plainFailure(error)}` };
        } finally {
          client.off("event", onEvent);
        }
        // A chat turn that started a planning run which ended in failure closes with the retry card (B3.1).
        if (!outcome.question && runFailure.text !== null) {
          const stopped = runRepair.stopped;
          const offered = stopped
            ? await turns.repairStopOffer(stopped.text, runFailure.key, stopped.accept.enabled).catch(() => null)
            : await turns.retryOffer(runFailure.text, runFailure.key).catch(() => null);
          if (offered?.question) outcome = { ...outcome, question: offered.question };
        }
        if (reasoningOpen) send({ type: "reasoning-end", id: reasoningId });
        if (outcome.text.length > 0) {
          const textId = id();
          send({ type: "text-start", id: textId });
          send({ type: "text-delta", id: textId, delta: outcome.text });
          send({ type: "text-end", id: textId });
        }
        if (outcome.question) {
          send({
            type: "tool-call",
            toolCallId: outcome.question.toolCallId,
            toolName: "question",
            input: JSON.stringify(outcome.question.input),
          });
          send({ type: "finish", finishReason: { unified: "tool-calls", raw: "tool_use" }, usage: NO_USAGE });
        } else {
          send({ type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: NO_USAGE });
        }
        if (!cancelled) {
          controller.close();
          outcome.posted?.();
        }
        } finally {
          turns.streamClosed();
        }
      },
    });
    return { stream };
  }
}
