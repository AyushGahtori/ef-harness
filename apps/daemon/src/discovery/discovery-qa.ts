import type { CatalogQuestion } from "@ef-harness/discovery";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";
import { buildCatalogPack, readProjectLocalQuestions } from "./discovery-catalog.js";
import { takenFromText } from "./discovery-controller-text.js";

/**
 * Read-only: every discovery question this project has asked, with the answer it settled on. It is the read side of
 * the EF Context panel. Answering again goes through `discovery.answer` with the criterion id as the question id, the
 * path the Chosen-for-you override already uses, so this module changes nothing.
 */

export interface DiscoveryQaPort {
  ensureProject(): Promise<ActiveProjectRuntime>;
}

export interface DiscoveryQaEntry {
  /** The criterion the question settles. Stable across a change of answer; pass it back to `discovery.answer`. */
  readonly criterionId: string;
  readonly question: string;
  /** The chosen option's label, or the free-text value. Empty while the question waits. */
  readonly answer: string;
  /** The criterion status: settled, deferred, asked, partial, conflict, and so on. */
  readonly status: string;
  /** How the value was settled: explicit (the person), delegated or defaulted (chosen for you), and so on. */
  readonly basis: string | null;
  /** The chosen option is the recommended one. */
  readonly recommended: boolean;
  /** Chosen for you: Autopilot, delegation or a default settled it without the person's word. */
  readonly chosenForYou: boolean;
  readonly mustAsk: boolean;
  /**
   * Where the answer came from. "asked": the person answered this question. "message": it was read out of something the
   * person wrote (their opening message), so no catalog question was put to them and the question text is the topic.
   */
  readonly source: "asked" | "message";
  /** "Taken from your text": the file or "your message" it was read from. */
  readonly fromText?: string;
}

export interface DiscoveryQaSection {
  readonly entries: readonly DiscoveryQaEntry[];
}

const VALUE_MAX_CHARS = 300;

/** A decision value as the panel shows it: text as is, other values as short JSON. */
function valueText(value: unknown): string {
  if (typeof value === "string") return value.slice(0, VALUE_MAX_CHARS);
  if (value === null || value === undefined) return "";
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return (JSON.stringify(value) ?? "").slice(0, VALUE_MAX_CHARS);
  } catch {
    return "";
  }
}

/** `constraints.deadline_budget` becomes `Constraints: deadline budget`: the topic of a criterion nobody was asked about. */
export function criterionTopic(criterion: string): string {
  const [head = criterion, ...rest] = criterion.split(".");
  const words = (text: string): string => text.replace(/[_-]+/g, " ").trim();
  const topic = rest.length > 0 ? `${words(head)}: ${words(rest.join(" "))}` : words(head);
  return topic.length > 0 ? topic.charAt(0).toUpperCase() + topic.slice(1) : criterion;
}

/**
 * A decision whose value was read out of the person's own message. Rubric evidence says the value came from text; no
 * selected option says no catalog question was answered. A question id alone does not decide it: an opening-review
 * credit can keep the question id of a question that was asked and then settled from the message.
 */
function readFromMessage(fields: {
  readonly question_id?: string;
  readonly selectedOptionId?: string;
  readonly evidence?: readonly { readonly rubricId?: string }[];
}): boolean {
  const fromRubric = (fields.evidence ?? []).some((span) => typeof span.rubricId === "string" && span.rubricId.length > 0);
  return fromRubric && fields.selectedOptionId === undefined;
}

export async function readDiscoveryQa(port: DiscoveryQaPort): Promise<DiscoveryQaSection> {
  const runtime = await port.ensureProject();
  const decisions = runtime.discovery.repo.listDecisions();
  const catalog = buildCatalogPack(decisions, readProjectLocalQuestions(runtime.stateDb));
  const questionById = new Map<string, CatalogQuestion>();
  for (const question of catalog.questions) questionById.set(question.id, question);
  const questionByCriterion = new Map<string, CatalogQuestion>();
  for (const question of catalog.questions) {
    for (const criterion of question.targetCriteria) {
      if (!questionByCriterion.has(criterion)) questionByCriterion.set(criterion, question);
    }
  }

  const fromTexts = new Map(takenFromText(runtime, catalog).map((item) => [item.decisionId, item.from]));
  const entries: DiscoveryQaEntry[] = [];
  for (const decision of decisions) {
    const fields = decision.fields;
    // A criterion nobody has been asked about yet is open with no answer: it is not a question asked.
    if (fields.status === "open") continue;
    const criterionId = fields.criterionId ?? fields.criterion;
    const fromMessage = readFromMessage(fields);
    // The question this decision was actually asked as (by its question id). Only when it records none is the first
    // catalog question for the criterion used: that one may be about something else the criterion also covers.
    const askedQuestion = fields.question_id !== undefined ? questionById.get(fields.question_id) : undefined;
    const question = fromMessage ? undefined : (askedQuestion ?? questionByCriterion.get(fields.criterion));
    const option =
      fields.selectedOptionId !== undefined
        ? question?.options.find((candidate) => candidate.id === fields.selectedOptionId)
        : undefined;
    const recommended =
      option?.recommended === true ||
      (fields.selectedOptionId !== undefined &&
        fields.selectedOptionId === fields.recommended_option_id);
    entries.push({
      criterionId,
      question: question?.text ?? (fromMessage ? criterionTopic(fields.criterion) : decision.title),
      answer: option !== undefined ? option.label : valueText(fields.value),
      status: fields.status,
      basis: fields.basis ?? null,
      recommended,
      chosenForYou: fields.basis === "delegated" || fields.basis === "defaulted",
      mustAsk: question?.mustAsk === true,
      source: fromMessage || fromTexts.has(decision.id) ? "message" : "asked",
      ...(fromTexts.has(decision.id) ? { fromText: fromTexts.get(decision.id)! } : {}),
    });
  }
  return { entries };
}
