import crypto from "node:crypto";
import type { HarnessdClient, HarnessdEvent } from "./harnessd/client.js";
import type { PluginLog } from "./log.js";
import { toolResultText } from "./question-bridge.js";
import type { EfTurns, TurnOutcome } from "./turn.js";

export const BRAIN_PACKAGE = "@ef-harness/brain";

interface PromptPart {
  readonly type?: string;
  readonly text?: string;
  readonly toolCallId?: string;
  readonly toolName?: string;
  readonly output?: unknown;
  readonly result?: unknown;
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

const USAGE = {
  inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 0, text: 0, reasoning: 0 },
};

const parts = (message: PromptMessage): PromptPart[] => (Array.isArray(message.content) ? (message.content as PromptPart[]) : []);

function headerOf(headers: StreamOptions["headers"], name: string): string | undefined {
  for (const [key, value] of Object.entries(headers ?? {})) if (key.toLowerCase() === name && value) return value;
  return undefined;
}

/** Latest turn of the prompt: the user's words, or the answers to the question the brain last asked. */
export type BrainInput =
  | { readonly kind: "text"; readonly text: string; readonly messageCount: number }
  | { readonly kind: "answers"; readonly toolCallId: string; readonly resultText: string }
  | { readonly kind: "empty" };

export function latestInput(prompt: readonly PromptMessage[]): BrainInput {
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
      return text.length > 0 ? { kind: "text", text, messageCount: index + 1 } : { kind: "empty" };
    }
    return { kind: "empty" };
  }
  return { kind: "empty" };
}

/** Stable across OpenCode's retries of the same model call, different for a repeated sentence later on. */
export function opIdFor(sessionID: string, input: Extract<BrainInput, { kind: "text" }>): string {
  return `oc-${crypto.createHash("sha256").update(`${sessionID}\n${input.messageCount}\n${input.text}`).digest("hex").slice(0, 32)}`;
}

function activityLabel(event: HarnessdEvent): string | null {
  const payload = event.payload;
  if (event.type === "discovery.activity" && payload.active === true && typeof payload.label === "string" && payload.label.length > 0) {
    return payload.label;
  }
  if (event.type === "pipeline.stage" && payload.status === "started" && typeof payload.stage === "string") {
    return `Thinking — starting ${payload.stage.replaceAll("_", " ")}...`;
  }
  return null;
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
    const input = latestInput(options.prompt);
    const turns = this.turns;
    const client = this.client;
    const log = this.log;
    let seq = 0;
    const id = (): string => `brain-${Date.now().toString(36)}-${(seq += 1)}`;

    const stream = new ReadableStream({
      async start(controller) {
        const reasoningId = id();
        let reasoningOpen = false;
        const seen = new Set<string>();
        const think = (label: string): void => {
          if (seen.has(label)) return;
          seen.add(label);
          if (!reasoningOpen) {
            controller.enqueue({ type: "reasoning-start", id: reasoningId });
            reasoningOpen = true;
          }
          controller.enqueue({ type: "reasoning-delta", id: reasoningId, delta: `${label}\n` });
        };
        const onEvent = (event: HarnessdEvent): void => {
          const label = activityLabel(event);
          if (label) think(label);
        };
        client.on("event", onEvent);
        controller.enqueue({ type: "stream-start", warnings: [] });
        let outcome: TurnOutcome;
        try {
          const scripted = turns.scripted.get(sessionID);
          if (scripted) {
            turns.scripted.delete(sessionID);
            outcome = scripted;
          } else if (input.kind === "text") {
            outcome = await turns.userText(sessionID, input.text, opIdFor(sessionID, input), {
              ...(resumeFrom ? { resumeFrom } : {}),
              ...(workItemId ? { workItemId } : {}),
            });
          } else if (input.kind === "answers") {
            outcome = await turns.answers(sessionID, input.toolCallId, input.resultText);
          } else {
            outcome = { text: "I didn't catch that. Tell me about the product you want to build." };
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          log("brain.turn_failed", { sessionID, error: message });
          outcome = { text: `EF Harness could not complete that step: ${message}` };
        } finally {
          client.off("event", onEvent);
        }
        if (reasoningOpen) controller.enqueue({ type: "reasoning-end", id: reasoningId });
        if (outcome.text.length > 0) {
          const textId = id();
          controller.enqueue({ type: "text-start", id: textId });
          controller.enqueue({ type: "text-delta", id: textId, delta: outcome.text });
          controller.enqueue({ type: "text-end", id: textId });
        }
        if (outcome.question) {
          controller.enqueue({
            type: "tool-call",
            toolCallId: outcome.question.toolCallId,
            toolName: "question",
            input: JSON.stringify(outcome.question.input),
          });
          controller.enqueue({ type: "finish", finishReason: { unified: "tool-calls", raw: "tool_use" }, usage: USAGE });
        } else {
          controller.enqueue({ type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: USAGE });
        }
        controller.close();
      },
    });
    return { stream };
  }
}
