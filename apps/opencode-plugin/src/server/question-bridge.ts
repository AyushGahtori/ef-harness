/**
 * Discovery question card <-> OpenCode `question` tool (plan section 5, D3).
 *
 * `cardToQuestion` turns harnessd's typed card into the tool input OpenCode renders as a native form.
 * `translateAnswers` turns the tool result OpenCode hands back into the exact harnessd RPCs
 * (questionId and optionsVersion, never free text where an id is expected).
 */

export interface CardOption {
  readonly id: string;
  readonly label: string;
  readonly recommended: boolean;
}

export interface CardQuestion {
  readonly questionId: string;
  readonly criterionId?: string;
  readonly text: string;
  readonly whyAsking?: string | null;
  readonly options: readonly CardOption[];
  readonly optionsVersion: number;
  readonly offerDefaultOrDefer?: boolean;
  readonly mustAsk?: boolean;
}

export interface QuestionCard {
  readonly batchId: string;
  readonly status?: string;
  readonly questions: readonly CardQuestion[];
}

export const USE_RECOMMENDATION = "Use your recommendation";
export const DECIDE_LATER = "Decide later";

export interface QuestionEntry {
  readonly questionId: string;
  readonly optionsVersion: number;
  readonly text: string;
  readonly multiple: boolean;
  /** Shown label to harnessd option id. */
  readonly labelToId: Readonly<Record<string, string>>;
  readonly recommendedId: string | null;
  readonly offerDefaultOrDefer: boolean;
}

/** What the bridge remembers per tool call so the answers can be translated later (kept in ctx.storage). */
export interface BridgeMap {
  readonly batchId: string;
  readonly entries: readonly QuestionEntry[];
}

export interface QuestionToolInput {
  readonly questions: readonly {
    readonly header: string;
    readonly question: string;
    readonly options: readonly { readonly label: string; readonly description: string }[];
    readonly multiple?: boolean;
  }[];
}

const HEADER_MAX = 30;

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

export function isOpenCard(card: QuestionCard | null | undefined): card is QuestionCard {
  return !!card && card.status !== "answered" && card.status !== "superseded" && card.questions.length > 0;
}

export function cardToQuestion(card: QuestionCard): { input: QuestionToolInput; map: BridgeMap } {
  const entries: QuestionEntry[] = [];
  const questions = card.questions.map((item, index) => {
    const ordered = [...item.options].sort((a, b) => Number(b.recommended) - Number(a.recommended));
    const used = new Set<string>();
    const labelToId: Record<string, string> = {};
    const options = ordered.map((option) => {
      let label = option.recommended ? `${option.label} (Recommended)` : option.label;
      if (used.has(label)) label = `${label} #${option.id}`;
      used.add(label);
      labelToId[label] = option.id;
      return { label, description: option.recommended ? "Recommended" : "" };
    });
    const offer = item.offerDefaultOrDefer === true;
    if (offer) {
      for (const extra of [USE_RECOMMENDATION, DECIDE_LATER]) {
        if (!used.has(extra)) {
          used.add(extra);
          options.push({
            label: extra,
            description: extra === USE_RECOMMENDATION ? "Let EF Harness pick the recommended option" : "Come back to this later",
          });
        }
      }
    }
    entries.push({
      questionId: item.questionId,
      optionsVersion: item.optionsVersion,
      text: item.text,
      multiple: false,
      labelToId,
      recommendedId: ordered.find((option) => option.recommended)?.id ?? null,
      offerDefaultOrDefer: offer,
    });
    const header = (item.mustAsk ? "Required: " : "") + (item.whyAsking ?? item.criterionId ?? `Question ${index + 1}`);
    return { header: clip(header, HEADER_MAX), question: item.text, options };
  });
  return { input: { questions }, map: { batchId: card.batchId, entries } };
}

export type AnswerAction =
  | { readonly method: "discovery.acceptRecommended"; readonly params: Record<string, unknown> }
  | { readonly method: "discovery.answer"; readonly params: Record<string, unknown> }
  | { readonly method: "discovery.skipOrDefer"; readonly params: Record<string, unknown> };

/** Reads `"question"="answer"` pairs out of the question tool's result text, in order. */
export function parseAnswerPairs(resultText: string): { question: string; answer: string }[] {
  const pairs: { question: string; answer: string }[] = [];
  const pattern = /"((?:[^"\\]|\\.)*)"\s*=\s*"((?:[^"\\]|\\.)*)"/g;
  for (const match of resultText.matchAll(pattern)) {
    pairs.push({ question: unescape(match[1] ?? ""), answer: unescape(match[2] ?? "") });
  }
  return pairs;
}

function unescape(value: string): string {
  return value.replace(/\\(["\\])/g, "$1");
}

/** Split a multi-select answer into known labels plus any leftover free text. */
export function splitAnswer(answer: string, labels: readonly string[]): { labels: string[]; custom: string } {
  let rest = answer;
  const found: string[] = [];
  for (const label of [...labels].sort((a, b) => b.length - a.length)) {
    const at = rest.indexOf(label);
    if (at < 0) continue;
    found.push(label);
    rest = `${rest.slice(0, at)},${rest.slice(at + label.length)}`;
  }
  const custom = rest
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .join(", ");
  return { labels: found, custom };
}

export function translateAnswers(map: BridgeMap, resultText: string): AnswerAction[] {
  const pairs = parseAnswerPairs(resultText);
  const picked = map.entries.map((entry, index) => {
    const pair = pairs.find((candidate) => candidate.question === entry.text) ?? pairs[index];
    const answer = pair?.answer ?? "";
    const { labels, custom } = splitAnswer(answer, [...Object.keys(entry.labelToId), USE_RECOMMENDATION, DECIDE_LATER]);
    return { entry, labels, custom };
  });

  const everyoneUsesRecommendation =
    picked.length > 0 && picked.every((item) => item.labels.length === 1 && item.labels[0] === USE_RECOMMENDATION);
  if (everyoneUsesRecommendation) {
    return [{ method: "discovery.acceptRecommended", params: { batchId: map.batchId, scope: "batch", includeMustAsk: true } }];
  }

  const actions: AnswerAction[] = [];
  for (const { entry, labels, custom } of picked) {
    if (labels.includes(DECIDE_LATER)) {
      actions.push({ method: "discovery.skipOrDefer", params: { questionId: entry.questionId, reason: "Decide later" } });
      continue;
    }
    const ids = labels
      .map((label) => (label === USE_RECOMMENDATION ? entry.recommendedId : (entry.labelToId[label] ?? null)))
      .filter((id): id is string => id !== null);
    if (ids.length > 0) {
      actions.push({
        method: "discovery.answer",
        params: { questionId: entry.questionId, optionsVersion: entry.optionsVersion, selectedOptionIds: ids },
      });
    } else if (custom.length > 0) {
      actions.push({ method: "discovery.answer", params: { questionId: entry.questionId, freeText: custom } });
    }
  }
  return actions;
}

/** Text of a tool-result part, whatever envelope the AI SDK or OpenCode wrapped it in. */
export function toolResultText(output: unknown): string {
  if (typeof output === "string") return output;
  if (Array.isArray(output)) return output.map(toolResultText).join("\n");
  if (output && typeof output === "object") {
    const record = output as Record<string, unknown>;
    if (typeof record.value === "string") return record.value;
    if ("value" in record) return toolResultText(record.value);
    if (typeof record.text === "string") return record.text;
    return JSON.stringify(output);
  }
  return output === undefined ? "" : String(output);
}
