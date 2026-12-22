/**
 * Sorts one message sent before this chat has a place for a project: is it a request to make or change software, or
 * only talk? Talk is answered in the same call. It needs no project, writes nothing and plans nothing.
 */
import type { ModelGateway } from "../models/model-gateway.js";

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
  'For "talk", answer it briefly in "reply". For the other labels leave "reply" empty and never write code or file contents.',
  'Answer with JSON only: {"kind":"build"|"add"|"go"|"talk","reply":"..."}',
].join("\n");

const AT_CARD =
  'The latest message was typed into the box that asks which folder to use. Use "talk" only when it is clearly a question or chat, never for what could be a folder name.';

const MAX_REPLY = 4_000;

/** M1: clear small talk needs no model, and must never open a project. The whole message has to be it. */
const GREETING = /^(?:hi|hii+|hello|hey|yo|good (?:morning|afternoon|evening)|thanks|thank you|thx)(?:\s+(?:there|all|ef))?\s*[!.,]*$/i;
const HELLO_REPLY = "Hi. Tell me what you want to build or change, or ask me a question.";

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
  } catch {
    return { kind: "unknown", failed: true };
  }
}
