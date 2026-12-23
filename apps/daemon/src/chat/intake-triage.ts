/**
 * Sorts one message sent before this chat has a place for a project: is it a request to make or change software, or
 * only talk? Talk is answered in the same call. It needs no project, writes nothing and plans nothing.
 */
import type { ModelGateway } from "../models/model-gateway.js";
import { failureKind } from "../pipeline/failure-kind.js";

export interface TriageInput {
  readonly text: string;
  /** The build request already waiting for a folder, oldest first. */
  readonly pending: readonly string[];
  /** Earlier talk in this chat, so a follow-up question can be answered. */
  readonly history: readonly { readonly role: "user" | "assistant"; readonly text: string }[];
  /** Typed into the box of the card that asks where the project should go. */
  readonly atCard?: boolean;
}

export type Triage =
  | { readonly kind: "talk"; readonly reply: string }
  | { readonly kind: "build" | "add" | "go" }
  /** No model could say. `failed`: one was asked and gave no usable answer, so the caller asks the person (M1a). */
  | { readonly kind: "unknown"; readonly failed?: true };

const PROMPT = [
  "You are the chat of EF Harness, opened in a folder. You have not read any files in it, and nothing has been planned or built for the latest message.",
  "Label the latest message:",
  '"build": it asks you to make, change or fix software or files, and is a new request.',
  '"add": it adds a detail to the pending build request.',
  '"go": it asks you to carry on with the pending build request and adds nothing.',
  '"talk": anything else, such as a question, small talk or an explanation. No files are needed.',
  'For "talk", answer it briefly in "reply", in the language of the message. For the other labels leave "reply" empty and never write code or file contents.',
  'Answer with JSON only: {"kind":"build"|"add"|"go"|"talk","reply":"..."}',
].join("\n");

const AT_CARD =
  'The latest message was typed into the box that asks which folder to use. Use "talk" only when it is clearly a question or chat, never for what could be a folder name.';

const MAX_REPLY = 4_000;

/** M1: clear small talk needs no model, and must never open a project. The whole message has to be it. */
export const GREETING = /^(?:hi|hii+|hello|hey|yo|good (?:morning|afternoon|evening)|thanks|thank you|thx)(?:\s+(?:there|all|ef))?\s*[!.,]*$/i;
const HELLO_REPLY = "Hi. Tell me what you want to build or change, or ask me a question.";

/** A greeting inside a project: the real state and the next step, without a model. */
export function greetingReply(phase: string, openQuestion: string | null, planOnly = false): string {
  if (openQuestion !== null) return `Hi. I am waiting for your answer: ${openQuestion}`;
  if (phase === "plan_preview" && planOnly) return "Hi. Your plan is finished, and no code has been written. Type what you want changed, or press 'Build this plan' when you want the app.";
  if (phase === "plan_preview") return "Hi. The plan is ready. Press Start build, or type what you want changed.";
  if (phase === "building" || phase === "verifying") return "Hi. The build is running. Ask me how it is going at any time.";
  if (phase === "paused" || phase === "stopped") return "Hi. The work is paused and nothing is lost. Say /resume to go on.";
  if (phase === "complete") return "Hi. The build is finished. Tell me what you want changed.";
  if (phase === "discovering") return HELLO_REPLY;
  return "Hi. I am still planning. The progress shows here.";
}

/**
 * Why the sorting call failed, when the cause is the connection or the account: the person is told that and what to do,
 * not that EF could not understand them. Null for anything else, such as a reply that made no sense.
 */
function connectionProblem(error: unknown): string | null {
  if (!(error instanceof Error)) return null;
  const again = "Then send your message again. Nothing was started.";
  if (error.name === "BudgetExceededError" || error.name === "ModelUnavailableError") return `${error.message} Nothing was started.`;
  if (error.name === "SavedProviderKeyUnavailableError") return `EF cannot read your saved AI key. Add it again in Connections. ${again}`;
  const said = `${error.message} ${error.cause instanceof Error ? error.cause.message : ""}`;
  if (/\b429\b|rate.?limit/i.test(said)) return `Your AI provider says there are too many requests. Wait a minute. ${again}`;
  const kind = failureKind(said);
  if (kind === "account") return `Your AI provider refused the request: the key is wrong or has no credit left. Check it in Connections. ${again}`;
  if (kind === "transient") return `EF could not reach your AI connection. Check your internet and the connection. ${again}`;
  return null;
}

export async function triageMessage(gateway: ModelGateway, input: TriageInput): Promise<Triage> {
  if (GREETING.test(input.text.trim())) return { kind: "talk", reply: HELLO_REPLY };
  if (!gateway.routingSummary().configured) return { kind: "unknown" };
  const pending =
    input.pending.length > 0 ? `Pending build request:\n${input.pending.join("\n")}` : "No build request is pending.";
  try {
    const { parsed } = await gateway.adapterForRole("planner").completeJson({
      systemPrompt: [PROMPT, pending, ...(input.atCard ? [AT_CARD] : [])].join("\n\n"),
      messages: [...input.history, { role: "user" as const, text: input.text }],
      feature: "intake",
      stage: "chat",
      activityLabel: "Chat",
      taskProfile: { kind: "chat" },
      maxOutputTokens: 1_500,
      reasoningEffort: "off",
    });
    const reply = typeof parsed.reply === "string" ? parsed.reply.trim().slice(0, MAX_REPLY) : "";
    if (parsed.kind === "talk") return reply.length > 0 ? { kind: "talk", reply } : { kind: "unknown", failed: true };
    if (parsed.kind === "build" || parsed.kind === "add" || parsed.kind === "go") return { kind: parsed.kind };
    return { kind: "unknown", failed: true };
  } catch (error) {
    const reply = connectionProblem(error);
    return reply === null ? { kind: "unknown", failed: true } : { kind: "talk", reply };
  }
}
