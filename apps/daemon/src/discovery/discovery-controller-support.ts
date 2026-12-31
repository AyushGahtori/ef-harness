/** Module-level constants and helpers shared by DiscoveryController and its method groups. */

import crypto from "node:crypto";
import type { ProjectStateDb } from "@ef-harness/db";
import {
  OPENING_PROMPTS,
  OPENING_RUBRIC_IDS,
  ReadinessCalculator,
  loadCorpusPacks,
  isTaskInstruction,
  optionLabelFromId,
  repositoryCorpusRoot,
  type CatalogQuestion,
  type CorpusBundle,
  type DepthCatalogEntry,
  type OpeningReviewResult,
  type OpeningRubricId,
} from "@ef-harness/discovery";
import type {
  AutopilotState,
  DiscoveryQuestionCard,
  DiscoveryQuestionItem,
  DiscoveryReadiness,
  DiscoverySnapshotSection,
  OpeningReviewSnapshot,
} from "@ef-harness/shared-contracts";
import { connectionTrouble, connectionTroubleText } from "@ef-harness/shared-contracts";
import { redactChatText } from "../chat/send-chat.js";
import { ANTIGRAVITY_OFF } from "../connections/cli-antigravity-policy.js";
import { type ActiveProjectRuntime, type PersistedChatTurn } from "../project/project-runtime.js";
import type { DiscoveryChatLine } from "./discovery-controller.js";

export const NO_PROVIDER_KEY_NOTICE =
  "The message is saved. Add a provider key under System, Connections for a reply.";

/**
 * The error `chat.send` answers with when it cannot reply. The renderer shows an RPC failure's message in the composer,
 * so a missing key or an unreadable saved key is visible rather than an ordinary assistant bubble.
 * `cause` is the reason the model could not be created, or null when no reason was captured (no key saved).
 */
export function chatNoReplyError(cause: unknown): ChatNoReplyError {
  if (cause instanceof ChatNoReplyError) return cause;
  if (cause instanceof Error && cause.name === "SavedProviderKeyUnavailableError") {
    const message = `${cause.message}. Add the key again under System, Connections to get a reply.`;
    return new ChatNoReplyError(message, "provider_key_unreadable", `${message} The message is saved.`);
  }
  if (cause === null || cause === undefined || (cause instanceof Error && "code" in cause && cause.code === "no_provider_key")) {
    return new ChatNoReplyError("Add a provider key under System, Connections to get a reply.", "no_provider_key", NO_PROVIDER_KEY_NOTICE);
  }
  // A warning not yet accepted is no fault of a key: say only what to do.
  if (cause instanceof Error && cause.message === ANTIGRAVITY_OFF) {
    return new ChatNoReplyError(ANTIGRAVITY_OFF, "antigravity_off", `${ANTIGRAVITY_OFF} The message is saved.`);
  }
  const trouble = connectionTrouble(cause);
  if (trouble !== null) {
    const said = connectionTroubleText(trouble);
    return new ChatNoReplyError(said, "chat_no_reply", `${said} The message is saved.`);
  }
  // What follows "It said:" is the provider's raw answer.
  const detail = redactChatText((cause instanceof Error ? cause.message : String(cause)).split(" It said:")[0]!);
  const message = `Could not get a reply: ${detail.replace(/\s+/g, " ").slice(0, 200)}. Check the provider key under System, Connections.`;
  return new ChatNoReplyError(message, "chat_no_reply", `${message} The message is saved.`);
}

/**
 * A chat turn that could not be answered because of the model connection (no key, an unreadable key, a provider that
 * could not be created). It carries the text the saved assistant turn shows, so the transcript and the composer agree.
 */
export class ChatNoReplyError extends Error {
  readonly code: string;
  readonly transcriptText: string;

  constructor(message: string, code: string, transcriptText: string) {
    super(message);
    this.name = "ChatNoReplyError";
    this.code = code;
    this.transcriptText = transcriptText;
  }
}

/** True for any error that means "the chat could not reply because of the model connection". */
export function isNoReplyCause(error: unknown): boolean {
  return (
    error instanceof ChatNoReplyError ||
    (error instanceof Error &&
      (error.name === "SavedProviderKeyUnavailableError" || ("code" in error && error.code === "no_provider_key")))
  );
}

const META_OPENING_REVIEW = "discovery_opening_review";

const META_AUTOPILOT_STATE = "discovery_autopilot_state";

const META_OPTIONS_VERSION = "discovery_options_version";

export const META_PROJECT_LOCAL_QUESTIONS = "discovery_project_local_questions";

export const META_PROJECT_CRITIC_HASH = "discovery_project_critic_hash";

export const META_NEGATIVE_CONSTRAINTS = "discovery_negative_constraints";

export const META_ACTIVE_CORPUS_PACKS = "discovery_active_corpus_packs";

export const META_ACTIVE_SEAMS = "discovery_active_seams";

export const MAX_SILENT_BATCH_ROUNDS = 5;

export interface CatalogPackData {
  readonly depthCatalog: readonly DepthCatalogEntry[];
  readonly questions: readonly CatalogQuestion[];
  readonly inferenceRules: ReadonlyMap<string, readonly string[]>;
}

let cachedCorpusBundle: CorpusBundle | null | undefined;

export function tryLoadCorpusBundle(): CorpusBundle | null {
  if (cachedCorpusBundle !== undefined) return cachedCorpusBundle;
  try {
    cachedCorpusBundle = loadCorpusPacks(repositoryCorpusRoot(), { validate: false });
  } catch (error) {
    cachedCorpusBundle = null;
    if (!(error instanceof Error)) throw error;
  }
  return cachedCorpusBundle;
}

export const DEFAULT_AUTOPILOT_STATE: AutopilotState = {
  enabled: false,
  halted: false,
  haltReason: null,
  haltCriterionId: null,
  badge: null,
  settledCriterionIds: [],
  remainingBlockers: [],
  reachedReadinessGate: false,
};

export interface CachedAnswerResult {
  readonly atMs: number;
  readonly result: {
    readonly accepted: boolean;
    readonly discovery: DiscoverySnapshotSection;
    readonly messages: readonly DiscoveryChatLine[];
  };
}

export const ANSWER_DEDUP_WINDOW_MS = 10_000;

/**
 * Project-local critic questions are already written for this app. clarify@1
 * would only rephrase them and add a round trip on every click.
 */
export function acceptRecommendedNotice(
  delegatedCount: number,
  held: readonly { readonly badge: string }[],
): string {
  const conflictCount = held.filter((item) => /conflict/i.test(item.badge)).length;
  if (delegatedCount > 0) {
    return `I chose the recommended answer for ${String(delegatedCount)} question${delegatedCount === 1 ? "" : "s"}.`;
  }
  if (conflictCount > 0) {
    return `${String(conflictCount)} conflict question(s) require your explicit choice before proceeding.`;
  }
  if (held.length > 0) {
    return `${String(held.length)} question(s) require your explicit choice before proceeding.`;
  }
  return "No recommended answers could be accepted.";
}

export function shouldInvokeClarify(
  questionId: string,
  isLead: boolean,
  hasOrchestrator: boolean,
  hasCatalogQuestion: boolean,
  hasCriterionState: boolean,
): boolean {
  if (!isLead || !hasOrchestrator || !hasCatalogQuestion || !hasCriterionState) return false;
  return !questionId.startsWith("Q-PROJ-");
}

const MAX_NAMED_CHOICES = 3;

/** How far the questions are, in plain words. */
function progressLine(readiness: DiscoveryReadiness): string {
  const known = readiness.known;
  return known ? `${String(known.settledTotal)} of ${String(known.activeDenominator)} points are settled.` : "";
}

export function formatActionChatReply(
  summary: string,
  card: DiscoveryQuestionCard | null,
  readiness: DiscoveryReadiness,
): string {
  const parts = [summary];
  const lead = card?.questions[0];
  if (lead) {
    parts.push(progressLine(readiness), `Next question: ${lead.text}`);
  } else if (readiness.canStart.ready) {
    parts.push("I have what I need. Now I will design the app and plan the work.");
  } else {
    parts.push(progressLine(readiness));
  }
  return parts.filter((part) => part.length > 0).join(" ");
}

export function formatDiscoveryReply(
  openingReview: OpeningReviewResult | null,
  delegatedIds: readonly string[],
  card: DiscoveryQuestionCard | null,
  readiness: DiscoveryReadiness,
  /** The plain name of a criterion: the reply never shows its id. */
  nameOf: (criterionId: string) => string,
  /** The message answered now: what an earlier one said is not listed again in every reply. */
  turnId: string | null = null,
): string {
  const parts: string[] = [];
  const credits = (openingReview?.credits ?? []).filter((c) => turnId === null || c.evidence.some((span) => span.turn === turnId));
  if (credits.length > 0) {
    const coveredNames = credits.map((c) => `${nameOf(c.criterionId)}: ${(c.value ?? "").trim().replace(/\.+$/, "")}`).slice(0, 4);
    parts.push(`Understood from your message: ${coveredNames.join("; ")}.`);
  } else {
    parts.push(openingReview && openingReview.credits.length > 0 ? "Noted." : "Saved your description.");
  }
  if (delegatedIds.length > MAX_NAMED_CHOICES) {
    parts.push(`I chose plain defaults for ${String(delegatedIds.length)} smaller points. They are listed under "Chosen for you", where you can change them.`);
  } else if (delegatedIds.length > 0) {
    parts.push(`Chosen for you (delegated): ${delegatedIds.map(nameOf).join(", ")}.`);
  }
  const lead = card?.questions[0];
  if (lead) {
    parts.push(progressLine(readiness), `Next question: ${lead.text}`);
  } else if (readiness.canStart.ready) {
    parts.push("I have what I need. Now I will design the app and plan the work.");
  } else {
    parts.push(progressLine(readiness));
  }
  return parts.filter((part) => part.length > 0).join(" ");
}

export function resolveAnswerValue(
  cardItem: DiscoveryQuestionItem | null,
  selectedOptionIds: readonly string[],
  freeText: string,
): string {
  if (selectedOptionIds.length > 0) {
    const labels = selectedOptionIds.map((id) => {
      const option = cardItem?.options.find((opt) => opt.id === id);
      // The card carries the cleaned label (batch-builder). An id with no card option is shown as words, never raw.
      return option ? option.label : optionLabelFromId(id) || "This option";
    });
    if (freeText.length > 0) {
      return `${labels.join(", ")} — ${freeText}`;
    }
    return labels.join(", ");
  }
  return freeText;
}

export function assertMatchingWorkItem(
  runtime: ActiveProjectRuntime,
  requestedWorkItemId?: string,
): void {
  if (requestedWorkItemId && requestedWorkItemId !== runtime.workItemId) {
    throw new Error(
      `Work item ${requestedWorkItemId} does not match active project work item ${runtime.workItemId}.`,
    );
  }
}

/**
 * The developer's words the models judge from. A task instruction ("Read docs/x.md and execute it") is left out, so it
 * cannot become the product description (WP11).
 */
/**
 * The words the models should treat as the product. A new chat thread after a restart has only the
 * latest message; the project's earlier turns still hold the brief, so the longer text wins.
 */
export function projectUserTranscript(
  turnsInThread: readonly { readonly author: "developer" | "harness"; readonly text: string }[],
  turnsInProject: readonly { readonly author: "developer" | "harness"; readonly text: string }[],
): string {
  const scoped = combinedUserTranscript(turnsInThread);
  const all = combinedUserTranscript(turnsInProject);
  return all.trim().length > scoped.trim().length ? all : scoped;
}

export function combinedUserTranscript(
  turns: readonly { readonly author: "developer" | "harness"; readonly text: string }[],
): string {
  return turns
    .filter((t) => t.author === "developer" && !isTaskInstruction(t.text))
    .map((t) => t.text)
    .join("\n\n");
}

/** The settled product purpose for this project, or null while nothing describes the product yet (WP11). */
export function settledPurposeText(runtime: ActiveProjectRuntime): string | null {
  const decision = runtime.discovery.repo.findDecisionByCriterion(runtime.workItemId, "product.purpose");
  if (!decision || decision.fields.status !== "settled") return null;
  const value = decision.fields.value;
  return typeof value === "string" ? value : JSON.stringify(value ?? "");
}

/** The developer turn ids in this thread that the models read, instruction turns left out (WP11). */
export function usableTurnIds(runtime: ActiveProjectRuntime, threadId: string | null): string[] {
  return runtime.discovery.repo
    .listTurns({ threadId })
    .filter((turn) => turn.author === "developer" && !isTaskInstruction(turn.text))
    .map((turn) => turn.id);
}

export function hasDelegationLanguage(text: string): boolean {
  return /\b(choose\b.*\byourself|pick\b.*\byourself|decide\b.*\bfor\s+me|you\s+choose|your\s+choice)\b/i.test(
    text,
  );
}

export function extractDelegationScope(text: string): string {
  const match = /([^.]*\b(?:choose|pick|decide)\b[^.]*\byourself\b[^.]*\.?)/i.exec(text);
  return match?.[1]?.trim() ?? "Choose the stack and local storage yourself";
}

export function inferDelegationLimits(text: string): string[] {
  const limits: string[] = [];
  if (/\blocal\b/i.test(text)) limits.push("local");
  if (/\bbrowser\b/i.test(text)) limits.push("browser");
  if (/\bfree\b/i.test(text)) limits.push("free");
  if (/\bsimple\b/i.test(text)) limits.push("simple");
  return limits.length > 0 ? limits : ["local"];
}

export function toChatLine(turn: PersistedChatTurn): DiscoveryChatLine {
  return { id: turn.id, role: turn.role, text: turn.text };
}

export function readNodeFieldsRaw(
  stateDb: ProjectStateDb,
  nodeId: string,
): Record<string, unknown> {
  const row = stateDb.writer.get("SELECT fields FROM nodes WHERE id = ?", [nodeId]) as
    { fields?: unknown } | undefined;
  if (!row || typeof row.fields !== "string") return {};
  try {
    const parsed = JSON.parse(row.fields) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch (error) {
    if (error instanceof SyntaxError) return {};
    throw error;
  }
}

export function patchRawJsonField(
  stateDb: ProjectStateDb,
  nodeId: string,
  patch: Readonly<Record<string, unknown>>,
): void {
  const current = readNodeFieldsRaw(stateDb, nodeId);
  const merged = { ...current, ...patch };
  const json = JSON.stringify(merged);
  // Note: nodes_version_guard requires version bump or updating via json_set?
  // Wait: let's check if nodes_version_guard fires on fields update!
  const row = stateDb.writer.get("SELECT version FROM nodes WHERE id = ?", [nodeId]) as
    { version?: number } | undefined;
  if (!row) return;
  const changeId = `cs-meta-${crypto.randomUUID()}`;
  stateDb.writer.transaction(() => {
    stateDb.writer.run(
      `INSERT INTO change_sets(id, rev, origin, author, created_at, summary)
       VALUES (?, (SELECT COALESCE(MAX(rev), 0) + 1 FROM change_sets), 'kernel', 'discovery', ?, 'Update decision metadata')`,
      [changeId, Date.now()],
    );
    const revRow = stateDb.writer.get("SELECT rev FROM change_sets WHERE id = ?", [changeId]) as {
      rev: number;
    };
    stateDb.writer.run(
      "INSERT INTO meta(key, value) VALUES ('last_rev', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      [String(revRow.rev)],
    );
    stateDb.writer.run(
      "UPDATE nodes SET version = version + 1, fields = ?, change_set = ?, updated_rev = ? WHERE id = ?",
      [json, changeId, revRow.rev, nodeId],
    );
  });
}

export function isDecisionMustAsk(stateDb: ProjectStateDb, decisionId: string): boolean {
  const row = stateDb.writer.get(
    `SELECT sc.critical AS critical, json_extract(n.fields, '$.must_ask') AS must_ask
       FROM scope_criteria sc
       JOIN nodes n ON n.id = sc.decision
      WHERE sc.decision = ?
      ORDER BY sc.scope_rev DESC
      LIMIT 1`,
    [decisionId],
  ) as { critical?: number; must_ask?: unknown } | undefined;
  if (!row) return false;
  return (
    row.critical === 1 || row.must_ask === 1 || row.must_ask === true || row.must_ask === "true"
  );
}

export function openingPromptText(id: OpeningRubricId): string {
  return OPENING_PROMPTS.find((item) => item.id === id)?.text ?? id;
}

export function readOpeningReviewSnapshot(
  runtime: ActiveProjectRuntime,
): OpeningReviewSnapshot | null {
  const raw = runtime.stateDb.getMeta(META_OPENING_REVIEW);
  if (raw) {
    try {
      return JSON.parse(raw) as OpeningReviewSnapshot;
    } catch (error) {
      if (error instanceof SyntaxError) return null;
      throw error;
    }
  }
  const coverage = runtime.discovery.rubricCoverage(runtime.workItemId);
  const covered = OPENING_RUBRIC_IDS.filter((id) => coverage[id] === "covered");
  if (covered.length === 0) return null;
  const open = OPENING_RUBRIC_IDS.filter((id) => coverage[id] !== "covered");
  return {
    rubricsCovered: covered,
    rubricsOpen: open,
    followUp: open[0] ? { rubricId: open[0], prompt: openingPromptText(open[0]) } : null,
    creditsCount: covered.length,
    rejectedClaimsCount: 0,
  };
}

export function saveOpeningReviewSnapshot(
  stateDb: ProjectStateDb,
  snapshot: OpeningReviewSnapshot,
): void {
  stateDb.setMeta(META_OPENING_REVIEW, JSON.stringify(snapshot));
}

export function readAutopilotState(stateDb: ProjectStateDb): AutopilotState {
  const raw = stateDb.getMeta(META_AUTOPILOT_STATE);
  if (!raw) return { ...DEFAULT_AUTOPILOT_STATE };
  try {
    return JSON.parse(raw) as AutopilotState;
  } catch (error) {
    if (error instanceof SyntaxError) return { ...DEFAULT_AUTOPILOT_STATE };
    throw error;
  }
}

export function saveAutopilotState(stateDb: ProjectStateDb, state: AutopilotState): void {
  stateDb.setMeta(META_AUTOPILOT_STATE, JSON.stringify(state));
}

export function readOptionsVersion(stateDb: ProjectStateDb): number {
  const raw = stateDb.getMeta(META_OPTIONS_VERSION);
  if (!raw || !/^\d+$/.test(raw)) return 0;
  return Number(raw);
}

export function bumpOptionsVersion(stateDb: ProjectStateDb, next: number): number {
  const current = readOptionsVersion(stateDb);
  const resolved = Math.max(current + 1, next);
  stateDb.setMeta(META_OPTIONS_VERSION, String(resolved));
  return resolved;
}

type DatabaseSyncLike = ConstructorParameters<typeof ReadinessCalculator>[0];

function bindShimArgs(args: readonly unknown[]): unknown {
  if (args.length === 0) return undefined;
  const first = args[0];
  if (
    args.length === 1 &&
    first !== null &&
    typeof first === "object" &&
    !Array.isArray(first) &&
    !(first instanceof Uint8Array)
  ) {
    return first;
  }
  return args;
}

export function withDatabaseSync<T>(stateDb: ProjectStateDb, fn: (db: DatabaseSyncLike) => T): T {
  const shim = {
    prepare(sql: string) {
      const stmt = stateDb.writer.prepare(sql);
      return {
        get(...args: readonly unknown[]) {
          const bound = bindShimArgs(args);
          return bound !== undefined ? stmt.get(bound as never) : stmt.get();
        },
        all(...args: readonly unknown[]) {
          const bound = bindShimArgs(args);
          return bound !== undefined ? stmt.all(bound as never) : stmt.all();
        },
        run(...args: readonly unknown[]) {
          const bound = bindShimArgs(args);
          return bound !== undefined ? stmt.run(bound as never) : stmt.run();
        },
      };
    },
    exec(sql: string) {
      stateDb.writer.exec(sql);
    },
  };
  return fn(shim as unknown as DatabaseSyncLike);
}
