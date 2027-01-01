/** DiscoveryController: corpus and seam activation, negative constraints and the project-local critic. */

import crypto from "node:crypto";
import {
  PROJECT_LOCAL_CRITIC_INSTRUCTION,
  buildProjectLocalCriticPrompt,
  parseProjectLocalCriticOutput,
  type OpeningReviewResult,
  type ProjectLocalCriticQuestion,
} from "@ef-harness/discovery";
import { readPersistedPlan } from "../pipeline/pipeline-plan-snapshot.js";
import { type ActiveProjectRuntime } from "../project/project-runtime.js";
import type { DiscoveryController } from "./discovery-controller.js";
import {
  META_ACTIVE_CORPUS_PACKS,
  META_ACTIVE_SEAMS,
  META_NEGATIVE_CONSTRAINTS,
  META_PROJECT_CRITIC_HASH,
  META_PROJECT_LOCAL_QUESTIONS,
  combinedUserTranscript,
  patchRawJsonField,
  tryLoadCorpusBundle,
} from "./discovery-controller-support.js";
import {
  extractNegativeConstraints,
  asksHowPaid,
  parseCriticBody,
  paysInApp,
  readProjectLocalQuestions,
  resolveActivatedPackIds,
  selectActiveSeams,
  selectHighSignalCorpusQuestions,
} from "./discovery-catalog.js";
import { discoverySignals } from "./owner-language.js";
import { HOW_PAID, OPENING_HOURS, asksOpeningHours, delegatesTheRest, onlinePaymentStance } from "./topic-signals.js";

export async function activateCorpusAndSeamsAndCritic(
  self: DiscoveryController,
  runtime: ActiveProjectRuntime,
  userTranscript: string,
  openingReview: OpeningReviewResult | null,
  startedAt = self.now(),
  sourceTurnIds: readonly string[] = [],
  /** Null: every topic the words raise. A pack id: only that pack's questions are added. */
  onlyPack: string | null = null,
): Promise<void> {
  const trimmed = userTranscript.trim();
  if (trimmed.length === 0) return;

  // What the word rules read: the whole of the owner's text too, in English. The critic reads the person's own words.
  const signals = discoverySignals(runtime.stateDb, runtime.discovery.repo.listTurns());
  const heard = signals.text || trimmed;
  const negativeConstraints = extractNegativeConstraints(heard);
  if (negativeConstraints.length > 0) {
    runtime.stateDb.setMeta(META_NEGATIVE_CONSTRAINTS, JSON.stringify(negativeConstraints));
    self.applyNegativeConstraintsToOpenDecisions(runtime, negativeConstraints);
  }

  const modelSawMoney = openingReview?.ok === true && [...openingReview.certainDomains, ...openingReview.uncertainDomains].some((d) => d.pack === "payments");
  keepHowPaidQuestion(self, runtime, heard, signals.english, modelSawMoney);
  if (signals.english && asksOpeningHours(heard)) addQuestion(runtime, OPENING_HOURS, "When can people book?", "People book something");

  const corpus = tryLoadCorpusBundle();
  if (corpus) {
    const existingDecisions = runtime.discovery.repo.listDecisions();
    const existingCriteria = new Set(existingDecisions.map((d) => d.fields.criterion));
    const activatedPacks = resolveActivatedPackIds(
      heard,
      existingDecisions,
      openingReview,
      negativeConstraints,
      signals.english,
    );
    runtime.stateDb.setMeta(META_ACTIVE_CORPUS_PACKS, JSON.stringify(activatedPacks));

    const activeSeams = selectActiveSeams(corpus.seams, activatedPacks, heard);
    runtime.stateDb.setMeta(
      META_ACTIVE_SEAMS,
      JSON.stringify(
        activeSeams.map((seam) => ({
          id: seam.id,
          title: seam.title,
          rules: seam.rules_activated,
        })),
      ),
    );

    const candidateQuestions = selectHighSignalCorpusQuestions(
      corpus.questions,
      activatedPacks,
      existingCriteria,
      negativeConstraints,
      heard,
      existingDecisions,
      8,
    ).filter((q) => onlyPack === null || q.source_file.endsWith(`${onlyPack}.yaml`));
    if (candidateQuestions.length > 0) {
      const added = candidateQuestions.map((q) => {
        const criterionId = q.criteria[0]!;
        return {
          decisionId: `D-corpus-${criterionId.replace(/[^A-Za-z0-9]+/g, "-")}`,
          criterionId,
          title: q.title,
          neededForPlanning: q.must_ask || q.risk_tier === "critical" || q.risk_tier === "high",
          critical: q.risk_tier === "critical",
        };
      });
      try {
        runtime.discovery.reviseScope({
          workItemId: runtime.workItemId,
          reason: `Activated corpus packs: ${activatedPacks.join(", ")}`,
          added,
        });
        for (const q of candidateQuestions) {
          const criterionId = q.criteria[0]!;
          const rec = runtime.discovery.repo.findDecisionByCriterion(
            runtime.workItemId,
            criterionId,
          );
          if (rec) {
            patchRawJsonField(runtime.stateDb, rec.id, {
              must_ask: q.must_ask || q.risk_tier === "critical",
            });
          }
        }
      } catch (error) {
        self.onLog?.("warn", "discovery.corpus_scope.failed", {
          errorMessage: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  if (trimmed.length >= 100 && onlyPack === null) {
    await self.runProjectLocalCriticIfNeeded(runtime, trimmed, negativeConstraints, startedAt, sourceTurnIds);
  }
}

/** Adds "how do people pay?" when it is open, and closes it once the person's words have answered it. */
function keepHowPaidQuestion(
  self: DiscoveryController,
  runtime: ActiveProjectRuntime,
  heard: string,
  readable: boolean,
  modelSawMoney: boolean,
): void {
  const found = runtime.discovery.repo.findDecisionByCriterion(runtime.workItemId, HOW_PAID);
  if (found) {
    const stance = onlinePaymentStance(heard);
    if (found.fields.status !== "settled" && stance !== "none") {
      const option = stance === "raised" ? "online" : "in_person";
      self.applyDelegatedSettlement(runtime, found, option, "You said how people pay. You can change it at any time.", "mvp");
    }
    return;
  }
  if (!asksHowPaid(heard, readable, modelSawMoney)) return;
  if (runtime.discovery.repo.findDecisionByCriterion(runtime.workItemId, "billing.activation")) return;
  addQuestion(runtime, HOW_PAID, "How do people pay?", "The app sells or charges something");
}

/** Adds one of EF's own plain questions, once. */
function addQuestion(runtime: ActiveProjectRuntime, criterionId: string, title: string, reason: string): void {
  if (runtime.discovery.repo.findDecisionByCriterion(runtime.workItemId, criterionId)) return;
  runtime.discovery.reviseScope({
    workItemId: runtime.workItemId,
    reason,
    added: [{ decisionId: `D-${criterionId.replace(/[._]/g, "-")}`, criterionId, title, neededForPlanning: true, critical: true }],
  });
  const added = runtime.discovery.repo.findDecisionByCriterion(runtime.workItemId, criterionId);
  if (added) patchRawJsonField(runtime.stateDb, added.id, { must_ask: true });
}

export function applyNegativeConstraintsToOpenDecisions(
  self: DiscoveryController,
  runtime: ActiveProjectRuntime,
  negativeConstraints: readonly string[],
): void {
  const denyPayments = negativeConstraints.includes("no_payments");
  const denyMessaging = negativeConstraints.includes("no_messaging");
  if (!denyPayments && !denyMessaging) return;
  for (const dec of runtime.discovery.repo.listDecisions()) {
    const money = denyPayments && /^(?:payments|billing|subscription|monetization)\b/i.test(dec.fields.criterion);
    const messages = denyMessaging && /^messaging\./.test(dec.fields.criterion);
    if (!money && !messages) continue;
    // "We don't send e-mails or texts" ends a default EF chose before it, too. An answer the person gave stays theirs.
    const chosenByEf = messages && (dec.fields.basis === "delegated" || dec.fields.basis === "defaulted");
    if (dec.fields.status === "settled" && !(chosenByEf && dec.fields.value !== "not_applicable")) continue;
    const change = runtime.discovery.repo.allocateChangeSet({
      origin: "chat",
      author: "discovery",
      summary: `Exclude ${dec.fields.criterion} per negative constraint`,
    });
    const fresh = runtime.discovery.repo.getDecision(dec.id) ?? dec;
    const carried = { ...fresh.fields };
    delete carried.delegation;
    runtime.discovery.repo.updateDecision({
      id: fresh.id,
      title: fresh.title,
      text: messages ? "not_applicable (no e-mails or texts are sent)" : "not_applicable (free and local only)",
      fields: {
        ...carried,
        status: "settled",
        basis: "explicit",
        value: "not_applicable",
        selectedOptionId: "not_applicable",
      },
      changeSetId: change.id,
      rev: change.rev,
      expectedVersion: fresh.version,
    });
  }
}

export async function runProjectLocalCriticIfNeeded(
  self: DiscoveryController,
  runtime: ActiveProjectRuntime,
  userTranscript: string,
  negativeConstraints: readonly string[],
  startedAt = self.now(),
  sourceTurnIds: readonly string[] = [],
): Promise<void> {
  // Not recorded as tried: the next message, once connected, runs it.
  if (self.connectionDown) return;
  const plan = readPersistedPlan(runtime.stateDb);
  if (plan.status === "rejected" || plan.status === "ready") return;
  const decisions = runtime.discovery.repo.listDecisions();
  const settledSummary = decisions
    .filter((d) => d.fields.status === "settled")
    .map((d) => ({ criterionId: d.fields.criterion, value: String(d.fields.value ?? d.text) }));
  // It reads what the person described. Picking answers to its questions, or handing the rest to EF, describes nothing new.
  const spoken = runtime.discovery.repo.listTurns().filter((turn) => turn.author === "developer");
  const latest = spoken.at(-1);
  if (latest && delegatesTheRest(latest.text)) return;
  const described = combinedUserTranscript(spoken.filter((turn) => turn.target === null && !delegatesTheRest(turn.text)));
  const hashInput = described || userTranscript;
  const hash = crypto.createHash("sha256").update(hashInput).digest("hex").slice(0, 16);
  if (runtime.stateDb.getMeta(META_PROJECT_CRITIC_HASH) === hash) {
    return;
  }
  // A short description is a small app: a few questions of its own at most, over all its messages, and no call for more.
  const limit = userTranscript.length < 400 ? 2 : userTranscript.length < 1_500 ? 4 : 8;
  if (readProjectLocalQuestions(runtime.stateDb).length >= limit) return;

  self.emitActivity(runtime.workItemId, {
    active: true,
    stage: "project_critic",
    label: "Thinking — Generating custom architecture questions...",
    detail: "Looking for open points in your description",
    startedAt,
  });
  try {
    const strongAdapter = self.modelGateway.adapterForRole("discoveryStrongerReviewer");
    const activeCriteria = decisions.map((d) => d.fields.criterion);
    const prompt = buildProjectLocalCriticPrompt({
      transcript: userTranscript,
      settledDecisions: settledSummary,
      activeCriteria,
      negativeConstraints,
    });
    const askCritic = (retryAttempt: number) =>
      strongAdapter.completeTurn({
        systemPrompt: PROJECT_LOCAL_CRITIC_INSTRUCTION,
        zone2:
          "Return strictly ONE valid JSON object matching the schema. Do not include markdown prose.",
        messages: [{ role: "user", text: prompt }],
        expectJson: true,
        allowUnparsedJson: true,
        feature: "discovery:project-local-critic",
        taskProfile: { kind: "discovery_critic", criticality: "high", retryAttempt },
      });
    let response = await askCritic(0);
    let rawBody: unknown = response.parsed;
    if (!rawBody) rawBody = parseCriticBody(response.text);
    const truncated =
      response.finishReason === "max_tokens" ||
      response.finishReason === "length" ||
      rawBody === null;
    if (truncated) {
      const failurePacketPath = self.writeCriticFailure(runtime.projectId, response, "truncated");
      self.onLog?.("warn", "discovery.project_critic.parse_failed", {
        finishReason: response.finishReason ?? "unknown",
        textLen: response.text.length,
        failurePacketPath,
      });
      response = await askCritic(1);
      rawBody = response.parsed ?? parseCriticBody(response.text);
    }
    if (
      rawBody === null ||
      response.finishReason === "max_tokens" ||
      response.finishReason === "length"
    ) {
      const failurePacketPath = self.writeCriticFailure(runtime.projectId, response, "truncated");
      self.lastCriticTrace = { ran: true, kept: 0, dropped: 0 };
      self.onLog?.("warn", "discovery.project_critic.parse_failed", {
        finishReason: response.finishReason ?? "unknown",
        textLen: response.text.length,
        failurePacketPath,
      });
      return;
    }
    const existingCriteriaSet = new Set(activeCriteria);
    const dropped: Array<{
      readonly criterion?: string;
      readonly questionId?: string;
      readonly reason: string;
    }> = [];
    const parsed = parseProjectLocalCriticOutput(
      rawBody,
      existingCriteriaSet,
      negativeConstraints,
      (info) => dropped.push(info),
    );
    self.lastCriticTrace = { ran: true, kept: parsed.questions.length, dropped: dropped.length };
    self.onLog?.("info", "discovery.project_critic.completed", {
      rawCount: dropped.length + parsed.questions.length,
      keptCount: parsed.questions.length,
      dropped: dropped.length,
    });
    runtime.stateDb.setMeta(META_PROJECT_CRITIC_HASH, hash);
    if (parsed.questions.length === 0) return;

    const prior = readProjectLocalQuestions(runtime.stateDb);
    const merged = [...prior];
    const addedQuestions: ProjectLocalCriticQuestion[] = [];
    const inApp = paysInApp(discoverySignals(runtime.stateDb, runtime.discovery.repo.listTurns()).text || userTranscript, decisions);
    for (const q of parsed.questions) {
      const aboutPaying = /\b(?:refunds?|chargebacks?|disputes?|webhooks?|checkout|card (?:payments?|details)|stripe|paypal|marked? (?:an? order )?paid)\b/i.test(`${q.title} ${q.question}`);
      if (aboutPaying && !inApp) continue;
      if (
        merged.length >= limit ||
        merged.some((item) => item.criterion_id === q.criterion_id) ||
        existingCriteriaSet.has(q.criterion_id)
      ) {
        continue;
      }
      merged.push(q);
      addedQuestions.push(q);
    }
    if (addedQuestions.length === 0) return;
    runtime.stateDb.setMeta(META_PROJECT_LOCAL_QUESTIONS, JSON.stringify(merged));

    runtime.discovery.reviseScope({
      workItemId: runtime.workItemId,
      reason: "Project-local out-of-the-box architecture critic questions",
      added: addedQuestions.map((q) => ({
        decisionId: `D-proj-${q.criterion_id.replace(/^project\./, "").replace(/[^A-Za-z0-9]+/g, "-")}`,
        criterionId: q.criterion_id,
        title: q.title,
        neededForPlanning: true,
        critical: q.risk_tier === "critical",
        // WP11: remembers the turns it read, so a replaced brief can retire the questions that came only from them.
        sourceTurnIds,
      })),
    });
    for (const q of addedQuestions) {
      const rec = runtime.discovery.repo.findDecisionByCriterion(
        runtime.workItemId,
        q.criterion_id,
      );
      if (rec) {
        patchRawJsonField(runtime.stateDb, rec.id, {
          must_ask: true,
        });
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const failurePacketPath =
      self.flightRecorder?.writeFailurePacket({
        projectId: runtime.projectId,
        stage: "discovery",
        role: "discovery_critic",
        model: "deepseek-flash",
        reasoningEffort: "max",
        errorCode: "project_critic_failed",
        errorMessage: message,
        stack: error instanceof Error ? error.stack : undefined,
      }) ?? null;
    self.onLog?.("error", "discovery.project_critic.failed", {
      errorName: error instanceof Error ? error.name : "Error",
      errorMessage: message,
      failurePacketPath,
    });
  }
}

export function writeCriticFailure(
  self: DiscoveryController,
  projectId: string,
  response: { readonly finishReason?: string; readonly text: string; readonly model?: string },
  errorCode: string,
): string | null {
  return (
    self.flightRecorder?.writeFailurePacket({
      projectId,
      stage: "discovery",
      role: "discovery_critic",
      model: response.model ?? "deepseek-flash",
      reasoningEffort: "max",
      ...(response.finishReason ? { finishReason: response.finishReason } : {}),
      errorCode,
      errorMessage: "Project critic output was truncated or was not JSON.",
      rawOutput: response.text,
    }) ?? null
  );
}
