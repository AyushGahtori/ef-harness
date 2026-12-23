/** DiscoveryController: the points the owner's own long text and documents already answer (M6, M7). */

import { patchRawJsonField } from "./discovery-controller-support.js";
import type { CatalogPackData } from "./discovery-controller-support.js";
import type { DiscoveryController } from "./discovery-controller.js";
import { readOwnerText, type OpenPoint } from "./owner-text.js";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";

const META_TAKEN = "discovery_taken_from_text";
/** How many open points one reading is asked about. */
const MAX_POINTS = 40;

interface Taken {
  readonly criterionId: string;
  readonly from: string;
  readonly quote: string;
}

export interface TextOutcome {
  readonly chars: number;
  readonly failed: boolean;
  readonly leftOver: number;
  /** Model calls made now. */
  readonly calls: number;
  /** Points settled now. */
  readonly taken: readonly string[];
  readonly clashes: readonly { readonly criterionId: string; readonly quotes: readonly [string, string] }[];
}

function readTaken(runtime: ActiveProjectRuntime): Taken[] {
  try {
    return JSON.parse(runtime.stateDb.getMeta(META_TAKEN) || "[]") as Taken[];
  } catch {
    return [];
  }
}

function openPoints(runtime: ActiveProjectRuntime, catalogData: CatalogPackData): OpenPoint[] {
  return runtime.discovery.repo
    .listDecisions()
    .filter((decision) => decision.fields.status === "open" || decision.fields.status === "asked" || decision.fields.status === "partial" || decision.fields.status === "missing")
    .flatMap((decision) => {
      const criterionId = decision.fields.criterion;
      const entry = catalogData.depthCatalog.find((item) => item.criterionId === criterionId);
      const question = catalogData.questions.find((item) => item.targetCriteria.includes(criterionId));
      if (!entry || !question) return [];
      return [{ criterionId, question: question.text, options: entry.options.map((o) => ({ id: o.id, label: o.label })) }];
    })
    .slice(0, MAX_POINTS);
}

/** Null when the owner gave no long text, file or document. */
export async function settleFromOwnerText(
  self: DiscoveryController,
  runtime: ActiveProjectRuntime,
  catalogData: CatalogPackData,
  startedAt = self.now(),
): Promise<TextOutcome | null> {
  const points = openPoints(runtime, catalogData);
  const read = await readOwnerText({
    db: runtime.stateDb,
    gateway: self.modelGateway,
    points,
    onPart: (part, of, chars) =>
      self.emitActivity(runtime.workItemId, {
        active: true,
        stage: "reading_text",
        label: `Thinking — Reading your text: part ${String(part)} of ${String(of)}`,
        detail: `${chars.toLocaleString("en-US")} characters`,
        startedAt,
      }),
    onError: (message) => self.onLog?.("warn", "discovery.read_text.failed", { errorMessage: message }),
  });
  if (!read) return null;

  const turnId = runtime.discovery.repo.listTurns().filter((turn) => turn.author === "developer").at(-1)?.id ?? "turn-0001";
  const taken: Taken[] = [];
  const open = new Set(points.map((point) => point.criterionId));
  for (const answer of read.answers) {
    const decision = runtime.discovery.repo.findDecisionByCriterion(runtime.workItemId, answer.criterionId);
    if (!decision || !open.has(answer.criterionId)) continue;
    const option = catalogData.depthCatalog
      .find((item) => item.criterionId === answer.criterionId)
      ?.options.find((o) => o.id === answer.value || o.label.toLowerCase() === answer.value.toLowerCase());
    const value = option?.label ?? answer.value;
    const change = runtime.discovery.repo.allocateChangeSet({
      origin: "chat",
      author: "discovery",
      summary: `Taken from the owner's text: ${answer.criterionId}`,
    });
    const fresh = runtime.discovery.repo.getDecision(decision.id) ?? decision;
    runtime.discovery.repo.updateDecision({
      id: fresh.id,
      title: fresh.title,
      text: value,
      fields: {
        ...fresh.fields,
        status: "settled",
        basis: "explicit",
        value,
        ...(option ? { selectedOptionId: option.id } : {}),
        evidence: [...(fresh.fields.evidence ?? []), { turnId, start: 0, end: answer.quote.length, quote: answer.quote }],
      },
      changeSetId: change.id,
      rev: change.rev,
      expectedVersion: fresh.version,
    });
    taken.push({ criterionId: answer.criterionId, from: answer.from, quote: answer.quote });
  }

  const clashes = read.clashes.filter((clash) => {
    const decision = runtime.discovery.repo.findDecisionByCriterion(runtime.workItemId, clash.criterionId);
    if (!decision || !open.has(clash.criterionId)) return false;
    const change = runtime.discovery.repo.allocateChangeSet({
      origin: "chat",
      author: "discovery",
      summary: `The owner's text says two things: ${clash.criterionId}`,
    });
    const fresh = runtime.discovery.repo.getDecision(decision.id) ?? decision;
    const fields = { ...fresh.fields, status: "conflict" as const, value: null };
    delete (fields as { basis?: unknown }).basis;
    runtime.discovery.repo.updateDecision({
      id: fresh.id,
      title: fresh.title,
      text: fresh.text,
      fields,
      changeSetId: change.id,
      rev: change.rev,
      expectedVersion: fresh.version,
    });
    patchRawJsonField(runtime.stateDb, decision.id, {
      must_ask: true,
      conflict_reason: `Your text says two different things: “${clash.quotes[0]}” and “${clash.quotes[1]}”.`,
    });
    return true;
  });

  if (taken.length > 0) {
    const ids = new Set(taken.map((item) => item.criterionId));
    runtime.stateDb.setMeta(META_TAKEN, JSON.stringify([...readTaken(runtime).filter((item) => !ids.has(item.criterionId)), ...taken]));
  }
  return { chars: read.chars, failed: read.failed, leftOver: read.leftOver, calls: read.calls, taken: taken.map((item) => item.criterionId), clashes };
}

/** "Taken from your text". An answer the person has changed since is theirs, and leaves the list. */
export function takenFromText(runtime: ActiveProjectRuntime, catalogData: CatalogPackData) {
  return readTaken(runtime).flatMap((item) => {
    const decision = runtime.discovery.repo.findDecisionByCriterion(runtime.workItemId, item.criterionId);
    if (!decision || decision.fields.status !== "settled" || decision.fields.evidence?.at(-1)?.quote !== item.quote) return [];
    const entry = catalogData.depthCatalog.find((e) => e.criterionId === item.criterionId);
    const value = String(decision.fields.value ?? "");
    return [
      {
        criterionId: item.criterionId,
        criterionLabel: entry?.label ?? decision.title,
        decisionId: decision.id,
        value: (entry?.options.find((o) => o.id === value)?.label ?? value).slice(0, 300) || "set",
        from: item.from.slice(0, 200),
        quote: item.quote,
      },
    ];
  });
}

/** What the reply says about the reading. Null when there was nothing to read. */
export function textLine(outcome: TextOutcome | null, taken: readonly { readonly criterionId: string; readonly criterionLabel: string; readonly value: string }[]): string | null {
  // Text read on an earlier turn is not reported again.
  if (!outcome || (outcome.calls === 0 && !outcome.failed && outcome.taken.length === 0 && outcome.clashes.length === 0)) return null;
  const failed = outcome.failed
    ? "I could not read the rest of your text just now, so I may ask about things it already says. The whole text is kept for the design step."
    : null;
  const read = outcome.failed || outcome.calls === 0 ? null : `I read all ${outcome.chars.toLocaleString("en-US")} characters of your text.`;
  const left = outcome.leftOver > 0 ? `${outcome.leftOver.toLocaleString("en-US")} more characters were too much to read now; the design step gets them.` : null;
  const now = taken.filter((item) => outcome.taken.includes(item.criterionId));
  const list = now.length > 0 ? `Taken from your text: ${now.map((item) => `${item.criterionLabel}: ${item.value}`).join("; ")}. You can change any of these under “Taken from your text”.` : null;
  const clashes = outcome.clashes.map((clash) => `Your text says two different things, “${clash.quotes[0]}” and “${clash.quotes[1]}”, so I ask which holds.`);
  return [read, left, list, ...clashes, failed].filter((part): part is string => part !== null).join(" ") || null;
}
