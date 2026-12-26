/**
 * B7: what a message typed during or after a build asks for. A cheap model call decides; keywords are used only when no
 * model answers, and then an unrecognised message is "unclear" (EF asks), never dropped.
 */
import { quotedSentence } from "@ef-harness/planner";
import { router as steeringRouter } from "@ef-harness/steering";
import type { ModelGateway } from "../models/model-gateway.js";

export type MessageKind = "change" | "add" | "undo" | "control" | "question" | "answer" | "talk" | "unclear";

export interface Classification {
  readonly kind: MessageKind;
  /** Tasks the model says the message is about; empty when it named none. */
  readonly targets: readonly string[];
  /** True when no model answered and the keywords sorted it. */
  readonly byWords?: boolean;
  /** For "change" and "add": one small, clear edit, which needs no interview and no plan (B14). */
  readonly small?: boolean;
  /** For "unclear": the one question to ask. */
  readonly question?: string;
  /** For a change that asks for the opposite of something the person said before: that sentence of theirs. */
  readonly against?: string;
}

export interface ClassifyInput {
  readonly text: string;
  readonly tasks: readonly { readonly taskId: string; readonly featureId: string; readonly title: string }[];
  /** Questions EF has asked and not had answered. */
  readonly openQuestions?: readonly string[];
  /** The message before this one, when EF had to ask what it meant. */
  readonly previous?: string;
  /** What the person said before, while the plan can still change. */
  readonly said?: readonly string[];
}

export const DEFAULT_QUESTION =
  "Do you want me to change something in the app, add something new, or only answer a question?";

const KINDS: ReadonlySet<string> = new Set(["change", "add", "undo", "control", "question", "answer", "talk", "unclear"]);

const PROMPT = [
  "You sort one message that a person typed to EF Harness while it plans or builds their app, after it built it, or about an app that is already in their folder.",
  '"change": they want something that exists or is planned to be different, including a report that something is broken or missing from a screen.',
  '"add": they want a new feature or a new thing that no listed task covers.',
  '"undo": they want a feature or an earlier request taken back.',
  '"control": the whole message is an order to pause or stop EF itself. "Add a pause button" is not one.',
  '"question": they ask about the project, the progress or the cost, and want nothing changed.',
  '"answer": it answers one of the open questions listed below.',
  '"talk": thanks, a greeting or agreement, with nothing to do.',
  '"unclear": you cannot tell which of these it is. Put one short question to the person in "question", in the language of their message.',
  'For "change" and "add", "small" is true when it is one small, clear edit to an app that exists, such as a text, a colour, or one button that does not work. It is false when it needs planning.',
  'In "targets" put the ids of the listed tasks the message is about, and nothing when none fits.',
  'Answer with JSON only: {"kind":"change"|"add"|"undo"|"control"|"question"|"answer"|"talk"|"unclear","targets":["id"],"small":false,"question":""}',
].join("\n");

const AGAINST = 'When the message asks for the opposite of something listed under "Said before", add "against": that one sentence, copied exactly. Only a real opposite: something new, a new name or more detail is not one.';

export async function classifyMessage(
  gateway: Pick<ModelGateway, "adapterForRole">,
  input: ClassifyInput,
): Promise<Classification> {
  const text = input.text.trim();
  // The exact halt phrases need no model and must never wait for one.
  if (steeringRouter.isGlobalControl(text)) return { kind: "control", targets: [] };
  try {
    const context = [
      `Tasks:\n${input.tasks.slice(0, 200).map((t) => `${t.taskId}: ${t.title} (feature ${t.featureId})`).join("\n") || "(none yet)"}`,
      ...(input.openQuestions?.length ? [`Open questions:\n${input.openQuestions.join("\n")}`] : []),
      ...(input.previous ? [`Their message before this one, which was unclear:\n${input.previous}`] : []),
      ...(input.said?.length ? [AGAINST, `Said before:\n${input.said.join("\n").slice(0, 3_000)}`] : []),
    ];
    const { parsed } = await gateway.adapterForRole("planner").completeJson({
      systemPrompt: [PROMPT, ...context].join("\n\n"),
      messages: [{ role: "user", text }],
      feature: "steering",
      stage: "chat",
      activityLabel: "Reading your message",
      taskProfile: { kind: "chat" },
      maxOutputTokens: 600,
      reasoningEffort: "off",
    });
    const kind = String(parsed.kind);
    if (KINDS.has(kind)) {
      // A halt is only ever the whole message (checked above): a model may not pause a build on its own reading.
      if (kind === "control") return { kind: "unclear", targets: [], question: "Do you want me to pause the build?" };
      const known = new Set(input.tasks.map((t) => t.taskId));
      const targets = (Array.isArray(parsed.targets) ? parsed.targets : []).filter((id): id is string => typeof id === "string" && known.has(id));
      const asked = typeof parsed.question === "string" ? parsed.question.trim().slice(0, 300) : "";
      const small = parsed.small === true && (kind === "change" || kind === "add");
      // Only words the person really wrote are quoted back to them.
      const against = typeof parsed.against === "string" && (kind === "change" || kind === "undo" || kind === "add") ? quotedSentence(parsed.against.slice(0, 300), input.said ?? []) : undefined;
      return { kind: kind as MessageKind, targets, ...(against ? { against } : {}), ...(small ? { small } : {}), ...(kind === "unclear" ? { question: asked.endsWith("?") ? asked : DEFAULT_QUESTION } : {}) };
    }
  } catch {
    // No model answered: sorted by the words below.
  }
  return classifyByWords(text, (input.openQuestions?.length ?? 0) > 0);
}

const POLITE = /^(?:(?:please|ok|okay|also|and|now|so|hey|then|actually|sorry)\b[\s,]*)*(?:(?:can|could|would|will) (?:you|we)\s+(?:please\s+)?|i(?:'d| would)? (?:want|need|like) (?:you )?to\s+|let's\s+)?/i;
const TALK = /^(?:hi|hello|hey|thanks|thank you|thx|ok|okay|great|nice|cool|good|perfect|awesome|looks good|that looks good)\b[\s\w,']{0,40}[!.]*$/i;
const ASKS_ABOUT = /^(?:how|what|why|where|when|which|who|is|are|does|do|did|will|would|should|status|progress|spend|cost|show me the (?:status|progress|cost))\b/i;
const UNDO = /\b(?:undo|revert|roll ?back|never ?mind|forget about)\b|\b(?:remove|delete|drop|cancel|take out)\b.*\bfeature\b/i;
const ADD = /^(?:add|introduce|include|also build|build (?:a|an) new|create (?:a|an) new|i (?:also )?want (?:a|an) new)\b|\bnew feature\b/i;
const CHANGE =
  /^(?:fix|change|make|update|modify|edit|rename|switch|replace|remove|delete|move|set|adjust|implement|create|build|support|use|show|hide|let|export|improve|correct|redo|resize|stop|pause|turn|put|increase|decrease|enable|disable|sort|allow|swap|center|align)\b/i;
const WANTED = /\b(?:should|must|needs? to|has to|instead|i want|it would be better)\b/i;
const BROKEN =
  /\b(?:doesn'?t|does not|isn'?t|is not|won'?t|can'?t|cannot|not)\b.{0,20}\b(?:work|working|save|saving|load|loading|open|opening|show|showing|click|respond)|\b(?:broken|does nothing|nothing happens|stopped working|crash(?:es|ed)?|bug|error|wrong|missing|too (?:small|big|slow|dark|light))\b/i;

export function classifyByWords(text: string, questionOpen: boolean): Classification {
  const as = (kind: MessageKind): Classification => ({ kind, targets: [], byWords: true, ...(kind === "unclear" ? { question: DEFAULT_QUESTION } : {}) });
  const message = text.trim();
  if (steeringRouter.isGlobalControl(message)) return as("control");
  if (questionOpen && /^(?:answer\s+)?#?\d+\s*[:.)-]?\s+\S/i.test(message)) return as("answer");
  const order = message.replace(POLITE, "");
  // "use Postgres" after EF asked which database is the answer, not a change.
  if (questionOpen && /^(?:use|yes|no)\b/i.test(order)) return as("answer");
  if (TALK.test(message) && !CHANGE.test(order) && !ADD.test(order)) return as("talk");
  const politeRequest = order !== message && (CHANGE.test(order) || ADD.test(order) || UNDO.test(order));
  if (!politeRequest && (ASKS_ABOUT.test(order) || (message.endsWith("?") && !CHANGE.test(order) && !ADD.test(order)))) return as("question");
  if (UNDO.test(order)) return as("undo");
  if (ADD.test(order)) return as("add");
  if (CHANGE.test(order) || WANTED.test(order) || BROKEN.test(order)) return as("change");
  if (message.endsWith("?")) return as("question");
  return as(questionOpen ? "answer" : "unclear");
}
