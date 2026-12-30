/**
 * W1.4 Discovery Cross-Pack Default Contradiction Guard.
 *
 * Before presenting a discovery question card or applying recommended defaults, validates
 * every `recommended: true` option against already-settled owner decisions so EF's own
 * defaults can never silently contradict an explicit owner answer (e.g. settled soft-delete
 * archive vs. recommended instant hard-delete, or settled no-online-payments vs. Stripe).
 */
import { topicConflicts } from "../pipeline/answer-conflicts.js";
import type { ParsedDecisionInfo } from "../pipeline/spec-expansion-stage.js";

export interface GuardableOption {
  readonly id: string;
  readonly label: string;
  readonly recommended?: boolean | undefined;
}

export interface SettledDecisionBrief {
  readonly id: string;
  readonly criterionId: string;
  readonly title: string;
  readonly text: string;
  readonly value?: string | null | undefined;
  readonly status?: string | undefined;
}

export interface ReconcileRecommendedResult<T extends GuardableOption> {
  readonly options: T[];
  readonly reassigned: boolean;
  readonly reassignedFrom: string | null;
  readonly reassignedTo: string | null;
  readonly reason: string | null;
}

interface ContradictionPair {
  readonly id: string;
  readonly settledPattern: RegExp;
  readonly optionConflictPattern: RegExp;
  readonly reason: string;
}

/** Explicit cross-pack contradictions not already covered by `topicConflicts`. */
const EXTRA_DEFAULT_CONFLICTS: readonly ContradictionPair[] = [
  {
    id: "soft-delete-vs-hard-delete",
    settledPattern: /\b(soft[- ]?delet|archiv(e|ed|ing)|30[- ]?day\s+restor|trash\s+bin|recover(able)?\s+delet)\b/i,
    optionConflictPattern: /\b(hard[- ]?delet|instant(\s+permanent)?\s+delet|permanent(ly)?\s+delet|delet(e|ed|ing)\s+(permanently|immediately)|purge\s+immediately|no\s+archiv)\b/i,
    reason: "Owner already chose soft-delete archiving; an instant/hard-delete default contradicts it.",
  },
  {
    id: "no-public-signup-vs-open-signup",
    settledPattern: /\b(no\s+public\s+(self[- ]?)?(sign[- ]?up|registr)|invite[- ]?only|manager(s)?\s+create\s+staff)\b/i,
    optionConflictPattern: /\b(public\s+(self[- ]?)?(sign[- ]?up|registr)|open\s+registration|anyone\s+can\s+sign\s*up)\b/i,
    reason: "Owner disabled public self-signup; an open registration default contradicts it.",
  },
  {
    id: "sqlite-local-vs-cloud-db",
    settledPattern: /\b(node:sqlite|local\s+sqlite|no\s+(postgres|cloud\s+db|external\s+database))\b/i,
    optionConflictPattern: /\b(postgres(ql)?|supabase|planetscale|neon|mongodb\s+atlas|cloud\s+database)\b/i,
    reason: "Owner chose local SQLite; a cloud/Postgres default contradicts it.",
  },
  {
    id: "eur-vs-usd",
    settledPattern: /\b(eur(o|os)?|€|european\s+format)\b/i,
    optionConflictPattern: /\b(usd|us\s+dollar|\$\s*only)\b/i,
    reason: "Owner chose EUR currency; a USD-only default contradicts it.",
  },
  {
    id: "semicolon-csv-vs-comma-csv",
    settledPattern: /\b(semicolon|;\s*(as\s+the\s+)?(field\s+)?delimiter)\b/i,
    optionConflictPattern: /\b(comma[- ]?only|standard\s+us\s+comma\s+csv)\b/i,
    reason: "Owner chose semicolon-delimited CSV; a comma-only CSV default contradicts it.",
  },
  {
    id: "pagination-vs-infinite-scroll",
    settledPattern: /\b(numbered\s+paginat|items?\s+per\s+page|no\s+infinite\s+scroll)\b/i,
    optionConflictPattern: /\b(infinite\s+scroll|endless\s+scroll)\b/i,
    reason: "Owner chose numbered pagination; an infinite-scroll default contradicts it.",
  },
];

function asParsedDecision(d: SettledDecisionBrief): ParsedDecisionInfo {
  return {
    nodeId: d.id,
    criterionId: d.criterionId,
    title: d.title,
    text: d.text,
    status: d.status ?? "settled",
    value: d.value ?? d.text,
    rawBasis: "explicit",
    selectedOptionId: null,
    groupId: d.criterionId,
    constraints: [],
  } as unknown as ParsedDecisionInfo;
}

function conflictReasonForOption(
  option: GuardableOption,
  criterionId: string,
  settled: readonly SettledDecisionBrief[],
  parsedSettled: readonly ParsedDecisionInfo[],
): string | null {
  const optText = `${option.id.replace(/[_-]+/g, " ")} ${option.label}`.trim();
  const settledJoined = settled.map((d) => `${d.title} ${d.value ?? ""} ${d.text}`).join("\n");

  for (const pair of EXTRA_DEFAULT_CONFLICTS) {
    if (pair.settledPattern.test(settledJoined) && pair.optionConflictPattern.test(optText)) {
      return pair.reason;
    }
  }

  // Also run the full P9 `topicConflicts` rule engine with the candidate option added.
  const candidate: ParsedDecisionInfo = asParsedDecision({
    id: `__candidate__${criterionId}`,
    criterionId,
    title: criterionId,
    text: option.label,
    value: option.label,
    status: "settled",
  });
  const baseIds = new Set(topicConflicts(parsedSettled).map((c) => c.id));
  const withCandidate = topicConflicts([...parsedSettled, candidate]);
  const newlyTriggered = withCandidate.find((c) => !baseIds.has(c.id));
  if (newlyTriggered) {
    return newlyTriggered.concreteCounterexample;
  }
  return null;
}

/**
 * Checks whether the currently marked `recommended` option contradicts any already-settled decision.
 * If it does, reassigns `recommended: true` to the first constraint-compatible alternative option
 * (or clears `recommended` if every option conflicts).
 */
export function reconcileRecommendedOptions<T extends GuardableOption>(
  options: readonly T[],
  settledDecisions: readonly SettledDecisionBrief[],
  criterionId: string,
): ReconcileRecommendedResult<T> {
  if (options.length === 0 || settledDecisions.length === 0) {
    return { options: [...options], reassigned: false, reassignedFrom: null, reassignedTo: null, reason: null };
  }
  const activeSettled = settledDecisions.filter((d) => (d.status ?? "settled") === "settled");
  if (activeSettled.length === 0) {
    return { options: [...options], reassigned: false, reassignedFrom: null, reassignedTo: null, reason: null };
  }

  const currentIdx = options.findIndex((o) => o.recommended === true);
  if (currentIdx < 0) {
    return { options: [...options], reassigned: false, reassignedFrom: null, reassignedTo: null, reason: null };
  }

  const parsedSettled = activeSettled.map(asParsedDecision);
  const current = options[currentIdx]!;
  const conflict = conflictReasonForOption(current, criterionId, activeSettled, parsedSettled);
  if (conflict === null) {
    return { options: [...options], reassigned: false, reassignedFrom: null, reassignedTo: null, reason: null };
  }

  // Pick the first option that does NOT contradict settled owner decisions.
  const replacementIdx = options.findIndex(
    (opt, idx) => idx !== currentIdx && conflictReasonForOption(opt, criterionId, activeSettled, parsedSettled) === null,
  );
  const updated = options.map((opt, idx) => ({
    ...opt,
    recommended: idx === replacementIdx,
  })) as T[];

  return {
    options: updated,
    reassigned: true,
    reassignedFrom: current.id,
    reassignedTo: replacementIdx >= 0 ? options[replacementIdx]!.id : null,
    reason: conflict,
  };
}
