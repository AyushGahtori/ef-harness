/** DiscoveryController: the entailment gate and delegated settlement. */

import {
  AskValueInterrogationGuard,
  CatalogIndex,
  DiscoveryPromptOrchestrator,
  InMemoryKnowledgeGraph,
  LocalExactQuoteEvidenceVerifier,
  MapInferenceCatalog,
  MemoryEntailmentMetrics,
  SemanticEntailmentGate,
  StageDepthController,
  type DecisionRecord,
  type DepthCatalogEntry,
  type EntailmentClaim,
  type EntailmentBatchEntry,
  type EntailmentBatchResponse,
  type EntailmentModelPort,
  type EntailmentModelRequest,
  type EntailmentModelResponse,
  type ProjectStage,
} from "@ef-harness/discovery";
import { type ActiveProjectRuntime } from "../project/project-runtime.js";
import type { DiscoveryController } from "./discovery-controller.js";
import { type CatalogPackData, inferDelegationLimits, patchRawJsonField } from "./discovery-controller-support.js";
import {
  type DepthRuntime,
  StateDbDepthDecisionStore,
  stripBasisIfOpen,
} from "./discovery-depth-store.js";
import { discoverySignals } from "./owner-language.js";
import { ASKED_ONLY_WHEN_RAISED, B2B_MULTI_TENANT_SIGNAL_RE, FULL_STACK_SIGNAL_RE, MONEY_SIGNAL_RE, paysInApp, raisedGate, writtenInAnotherLanguage } from "./discovery-catalog.js";
import { HOW_PAID, NAMES_TECHNOLOGY_RE, NEVER_DEFAULTED, OPENING_HOURS, PROGRAMMER_POINTS, onlinePaymentStance, ordersWithoutAccount, ownWords, whoSees, withoutShoppingAndSorting } from "./topic-signals.js";
import { DELEGATED_CONTRADICTION_RULES } from "./discovery-readiness.js";

export async function verifyThroughEntailmentGate(
  self: DiscoveryController,
  runtime: ActiveProjectRuntime,
  orchestrator: DiscoveryPromptOrchestrator,
  catalogData: CatalogPackData,
  proposal: {
    readonly decisionId: string;
    readonly criterionId: string;
    readonly basis: "explicit" | "derived";
    readonly value: string;
    readonly evidence: readonly {
      readonly turn: string;
      readonly start: number;
      readonly end: number;
      readonly quote: string;
    }[];
    readonly rule: string | null;
    readonly premises: readonly string[];
  },
  entry: DepthCatalogEntry,
  threadId: string | null,
): Promise<"settled" | "conflict" | "pending_verification" | "open" | "rejected"> {
  const graph = new InMemoryKnowledgeGraph();
  const settledFacts = runtime.discovery.repo
    .listDecisions()
    .filter((d) => d.fields.status === "settled");
  if (settledFacts.length > 0) {
    graph.commitChangeSet({
      origin: "kernel",
      author: "discovery",
      summary: "Seed settled facts for entailment check",
      nodes: settledFacts.map((d) => ({
        op: "create" as const,
        id: d.id,
        kind: "decision",
        title: d.fields.criterion,
        text: String(d.fields.value ?? ""),
        fields: {
          criterion: d.fields.criterion,
          status: "settled",
          value: d.fields.value,
          basis: d.fields.basis ?? "explicit",
          rule: null,
          premises: [],
          evidence: [],
          retracted: false,
          feature: null,
          costly: false,
          reversibility: "easy",
          mustAsk: false,
          criterionKind: "general",
          release: "current",
          changeSummary: null,
          entailmentVerdict: null,
          entailmentReason: null,
        },
      })),
    });
  }

  const turnsById = new Map(
    runtime.discovery.repo
      .listTurns({ threadId })
      .map((t) => [t.id, { id: t.id, author: t.author, text: t.text }]),
  );
  const routing = self.modelGateway.routingSummary();
  const activeModel = routing.roles.discoveryStrongerReviewer;
  const providerFamily = routing.activeProvider ?? "openai";
  const strongAdapter = self.modelGateway.adapterForRole("discoveryStrongerReviewer");
  const onLog = self.onLog;
  const entailmentPort: EntailmentModelPort = {
    async complete(request: EntailmentModelRequest): Promise<EntailmentModelResponse> {
      try {
        const result = await strongAdapter.completeJson({
          zone2:
            'Return one JSON object matching entailment-checker@1: { "verdict": "establishes"|"contradicts"|"leaves_open", "reason": "..." }.',
          messages: [
            {
              role: "user",
              text: JSON.stringify(request.payload),
            },
          ],
          feature: "discovery:entailment",
          taskProfile: { kind: "discovery_review" },
        });
        return { ok: true, body: result.parsed };
      } catch (error) {
        onLog?.("error", "discovery.entailment.failed", {
          errorName: error instanceof Error ? error.name : "Error",
          errorMessage: error instanceof Error ? error.message : String(error),
        });
        return { ok: false, failure: "unavailable", statusCode: 503 };
      }
    },
    /** One call for every check of a question batch; the gate re-asks singly for any id left out. */
    async completeBatch(
      entries: readonly EntailmentBatchEntry[],
    ): Promise<EntailmentBatchResponse> {
      try {
        const result = await strongAdapter.completeJson({
          zone2:
            'Each item is an entailment-checker@1 payload. Return one JSON object { "results": [{ "id": "<item id>", "verdict": "establishes"|"contradicts"|"leaves_open", "reason": "..." }] } with one entry per item id.',
          messages: [
            {
              role: "user",
              text: JSON.stringify(
                entries.map((entry) => ({ id: entry.id, payload: entry.request.payload })),
              ),
            },
          ],
          feature: "discovery:entailment",
          taskProfile: { kind: "discovery_review" },
        });
        const rows = Array.isArray(result.parsed.results)
          ? (result.parsed.results as unknown[])
          : [];
        const results = rows.flatMap((row) => {
          if (row === null || typeof row !== "object") return [];
          const { id, verdict, reason } = row as Record<string, unknown>;
          return typeof id === "string" ? [{ id, body: { verdict, reason } }] : [];
        });
        return { ok: true, results };
      } catch (error) {
        onLog?.("error", "discovery.entailment.batch_failed", {
          errorName: error instanceof Error ? error.name : "Error",
          errorMessage: error instanceof Error ? error.message : String(error),
          size: entries.length,
        });
        return { ok: false, failure: "unavailable", statusCode: 503 };
      }
    },
  };

  const gate = new SemanticEntailmentGate({
    graph,
    catalog: new MapInferenceCatalog(catalogData.inferenceRules),
    quotes: new LocalExactQuoteEvidenceVerifier(),
    turns: { get: (id) => turnsById.get(id) ?? null },
    models: {
      connected: [{ family: providerFamily, modelId: activeModel }],
      batchResolve: { family: providerFamily, modelId: routing.roles.discoveryPrimary },
    },
    adapter: entailmentPort,
    metrics: new MemoryEntailmentMetrics(),
  });

  const requiresCheck =
    proposal.basis === "derived" ||
    entry.domain === "payments" ||
    entry.domain === "sensitive_data";

  const claim: EntailmentClaim = {
    decisionId: proposal.decisionId,
    criterion: proposal.criterionId,
    criterionKind: entry.domain,
    basis: proposal.basis,
    proposedValue: proposal.value,
    excerpts: proposal.evidence.map((span) => {
      const turn = turnsById.get(span.turn);
      return {
        turnId: span.turn,
        author: turn?.author ?? "developer",
        support: proposal.basis === "derived" ? "cited_for_derivation" : "explicit_value",
        quote: span.quote,
        surroundingParagraph: turn?.text ?? span.quote,
        start: span.start,
        end: span.end,
        retracted: false,
        superseded: false,
        lowConfidence: false,
        valueKind: "other",
      };
    }),
    rule: proposal.rule,
    premises: proposal.premises,
    costly: requiresCheck,
    reversibility: requiresCheck ? "hard" : "easy",
    mustAsk: entry.mustAskClass !== null,
    feature: null,
    resolverModel: { family: providerFamily, modelId: routing.roles.discoveryPrimary },
  };

  void orchestrator;
  const outcome = await gate.check(claim);
  return outcome.outcome;
}

export function applyDelegatedSettlement(
  self: DiscoveryController,
  runtime: ActiveProjectRuntime,
  decision: DecisionRecord,
  optionId: string,
  rationale: string,
  stage: ProjectStage,
  delegation?: {
    readonly scope: string;
    readonly limits: readonly string[];
    readonly turn: string;
  },
): void {
  const change = runtime.discovery.repo.allocateChangeSet({
    origin: "chat",
    author: "discovery",
    summary: `Delegated ${decision.fields.criterion} in Chosen for you`,
  });
  const fresh = runtime.discovery.repo.getDecision(decision.id) ?? decision;
  runtime.discovery.repo.updateDecision({
    id: fresh.id,
    title: fresh.title,
    text: optionId,
    fields: {
      ...fresh.fields,
      status: "settled",
      basis: "delegated",
      value: optionId,
      selectedOptionId: optionId,
      recommended_option_id: optionId,
      rationale,
      stage_at_delegation: stage,
      delegated_at: String(self.now()),
      ...(delegation ? { delegation } : {}),
    },
    changeSetId: change.id,
    rev: change.rev,
    expectedVersion: fresh.version,
  });
}

export function reconcileDelegatedDefaultsFromText(
  self: DiscoveryController,
  runtime: ActiveProjectRuntime,
  text: string,
  sourceCriterionId?: string,
): void {
  const trimmed = text.trim();
  if (trimmed.length === 0) return;

  for (const rule of DELEGATED_CONTRADICTION_RULES) {
    if (sourceCriterionId === rule.criterionId) continue;
    if (!rule.contradictingPattern.test(trimmed)) continue;
    if (rule.negationPattern && rule.negationPattern.test(trimmed)) continue;

    const decision = runtime.discovery.repo.findDecisionByCriterion(
      runtime.workItemId,
      rule.criterionId,
    );
    if (!decision) continue;
    if (decision.fields.status !== "settled") continue;
    if (decision.fields.basis !== "delegated" && decision.fields.basis !== "defaulted") continue;

    const currentSummary = `${decision.fields.selectedOptionId ?? ""} ${decision.fields.value ?? ""} ${decision.text}`;
    if (!rule.expectedDelegatedPattern.test(currentSummary)) continue;

    const change = runtime.discovery.repo.allocateChangeSet({
      origin: "chat",
      author: "discovery",
      summary: `Reconcile contradiction for ${rule.criterionId}`,
    });
    const baseFields = stripBasisIfOpen(decision.fields, "conflict");
    runtime.discovery.repo.updateDecision({
      id: decision.id,
      title: decision.title,
      text: rule.conflictReason,
      fields: {
        ...baseFields,
        status: "conflict",
        value: null,
        needs_confirmation: true,
      },
      changeSetId: change.id,
      rev: change.rev,
      expectedVersion: decision.version,
    });
    patchRawJsonField(runtime.stateDb, decision.id, {
      must_ask: true,
      conflict_reason: rule.conflictReason,
    });
  }
}

const ROUTINE_SCOPE = "Routine convention default";

const DECIDED_BY_PAYING_IN_APP: Readonly<Record<string, { readonly option: string; readonly why: string }>> = {
  "deploy.target": { option: "managed_host", why: "People pay in the app, so it has to be on the internet." },
  "actors.roles": { option: "owner_and_admin", why: "People pay in the app, so only you may change what is sold." },
  "integrations.external": { option: "one_named_service", why: "People pay in the app, so it is connected to a payment company." },
};

/** Another service named besides paying: then which services is still the person's to say. */
const OTHER_SERVICE_RE = /\b(?:google|calendar|slack|sms|whatsapp|weather|maps|openai|firebase|supabase)\b/i;

/** Others order or book with the person: what they see about it is not for everyone, so that is not asked. */
const OWNER_KEEPS_THEIR_LIST = { option: "owner_and_admin", why: "Others order or book with you, so the full list is only for you." };
const ONLY_OWNER_SIGNS_IN = { option: "owner_only", why: "Others order or book with you and need no account. Only your own pages ask for a password." };
const ALL_SEE_IT = { option: "single_role", why: "You said everyone sees it." };

export function applyAskValueDelegation(
  self: DiscoveryController,
  runtime: ActiveProjectRuntime,
  depth: DepthRuntime,
  catalogData: CatalogPackData,
  userTranscript: string,
  threadId: string | null,
): string[] {
  if (userTranscript.trim().length === 0) return [];
  const delegated: string[] = [];
  // Everything the person wrote or gave, in English where known, so a long text or another language is judged alike.
  const signals = discoverySignals(runtime.stateDb, runtime.discovery.repo.listTurns());
  const heard = signals.text || userTranscript;
  const requiresFullStack = FULL_STACK_SIGNAL_RE.test(heard);
  const isMultiTenantB2B = B2B_MULTI_TENANT_SIGNAL_RE.test(heard);
  const mentionsAuth =
    /\b(?:auth(?:entication|orization)?|sign[- ]?up|sign[- ]?in|log[- ]?in|user account|oauth|sso|otp|password)\b/i.test(
      heard,
    ) && !/\b(?:no login|no auth|without login)\b/i.test(heard);
  const mentionsPayments =
    /\b(?:payment(?:s| processing)?|stripe|checkout|buy now|purchase|billing|subscription|credit card)\b/i.test(
      heard,
    ) && !/\b(?:no payments?|no billing|free and local only)\b/i.test(heard) && onlinePaymentStance(heard) !== "denied";
  const protectedFromAutoDefault = new Set<string>([
    "product.purpose",
    "product.audience",
    "workflows.primary",
    HOW_PAID,
    OPENING_HOURS,
  ]);
  if (mentionsAuth) {
    protectedFromAutoDefault.add("actors.roles");
    protectedFromAutoDefault.add("auth.needed");
    protectedFromAutoDefault.add("auth.roles");
  }
  if (mentionsPayments) {
    for (const id of [
      "constraints.deadline_budget",
      "billing.activation",
      "billing.model",
      "billing.checkout_flow",
      "billing.fulfillment_authority",
      "billing.refunds",
    ]) {
      protectedFromAutoDefault.add(id);
    }
  }
  if (requiresFullStack) protectedFromAutoDefault.add("constraints.stack_preferences");
  const sees = whoSees(heard);
  // People order, and nothing says whether they see each other's: the one question about it is asked.
  if (sees === "open") protectedFromAutoDefault.add("actors.roles");

  // The words that raise a point. An option's own explanation "( ... )" is EF's text, not the person's.
  const said = heard.replace(/\([^)]*\)/g, " ");
  const english = signals.text ? signals.english : !writtenInAnotherLanguage(said);
  const raised = (criterionId: string): boolean => {
    const gate = raisedGate(criterionId, said);
    return gate !== null && (!english || gate.raised);
  };

  // A default chosen before the person raised the point is put back to them.
  for (const decision of runtime.discovery.repo.listDecisions()) {
    if (decision.fields.status !== "settled" || decision.fields.basis !== "delegated") continue;
    const wasNoMoney = decision.fields.value === "no_money" && MONEY_SIGNAL_RE.test(withoutShoppingAndSorting(said));
    // "Nothing about people" was chosen before the person said the app keeps names or phone numbers: it is chosen again.
    const untrue = decision.fields.value === "no_personal_data" && raisedGate(decision.fields.criterion, said)?.plain === "basic_contact_data";
    // "No clock rules" was chosen before the person named bookings or reminders: it is chosen again.
    const nowTimed = decision.fields.value === "no_clock_rules" && raisedGate(decision.fields.criterion, said)?.plain === "one_zone_cutoffs";
    if (decision.fields.delegation?.scope !== ROUTINE_SCOPE || !(raised(decision.fields.criterion) || wasNoMoney || untrue || nowTimed)) continue;
    reopen(runtime, decision, `Ask ${decision.fields.criterion}; a later message raised it`);
  }

  // Run AskValueInterrogationGuard to score impact x uncertainty on eligible non-must-ask items.
  try {
    // EF's own plain questions are left out: once answered or handed to EF they are not put back to the person.
    const scored = catalogData.depthCatalog.filter((entry) => entry.criterionId !== HOW_PAID && entry.criterionId !== OPENING_HOURS);
    const store = new StateDbDepthDecisionStore(
      runtime,
      scored,
      depth.stages.profile().stage,
      self.now,
    ) as unknown as ConstructorParameters<typeof StageDepthController>[0];
    const guard = new AskValueInterrogationGuard(
      store,
      depth.floor,
      new CatalogIndex(scored),
      { now: self.now },
    );
    // A very short opening says too little to score the rest by.
    const result = heard.trim().length < 80 ? { defaulted: [] } : guard.reconcile(depth.stages.profile().stage);
    for (const criterionId of result.defaulted) {
      if ((!protectedFromAutoDefault.has(criterionId) && !raised(criterionId)) || (PROGRAMMER_POINTS.has(criterionId) && !NAMES_TECHNOLOGY_RE.test(said))) {
        delegated.push(criterionId);
        continue;
      }
      const decision = runtime.discovery.repo
        .listDecisions()
        .find((item) => item.fields.criterion === criterionId);
      if (!decision) continue;
      reopen(runtime, decision, `Keep ${criterionId} open; the prompt contradicts an automatic default`);
    }
  } catch (error) {
    self.onLog?.("warn", "discovery.ask_value.failed", {
      errorMessage: error instanceof Error ? error.message : String(error),
    });
  }

  const routineIds = new Set([
    "delivery.platform",
    "product.stage",
    "ui.theme",
    "infra.hosting",
    "data.entities",
    "data.persistence",
    "data.money_storage",
    "data.ownership",
    ...(!requiresFullStack ? ["constraints.stack_preferences"] : []),
    ...(!isMultiTenantB2B ? ["auth.tenant_isolation"] : []),
  ]);
  const inApp = paysInApp(said, runtime.discovery.repo.listDecisions());
  for (const decision of runtime.discovery.repo.listDecisions()) {
    const criterionId = decision.fields.criterion;
    const follows =
      (inApp && !(criterionId === "integrations.external" && OTHER_SERVICE_RE.test(said)) ? DECIDED_BY_PAYING_IN_APP[criterionId] : undefined) ??
      (criterionId === "actors.roles" && sees === "owner" ? OWNER_KEEPS_THEIR_LIST : undefined) ??
      (criterionId === "actors.roles" && sees === "shared" ? ALL_SEE_IT : undefined) ??
      (criterionId === "auth.needed" && sees === "owner" && (!raised(criterionId) || ordersWithoutAccount(said)) ? ONLY_OWNER_SIGNS_IN : undefined);
    const technical = follows !== undefined || (PROGRAMMER_POINTS.has(criterionId) && !NAMES_TECHNOLOGY_RE.test(said));
    const onlyWhenRaised = ASKED_ONLY_WHEN_RAISED[criterionId];
    if (!technical) {
      if (protectedFromAutoDefault.has(criterionId)) continue;
      if (onlyWhenRaised ? raised(criterionId) : !routineIds.has(criterionId)) continue;
    }
    // EF's own earlier choice gives way to what follows from the person's words; their answer never does.
    const outdated = follows !== undefined && decision.fields.basis === "delegated" && decision.fields.value !== follows.option;
    if ((decision.fields.status === "settled" && !outdated) || decision.fields.status === "conflict") continue;
    const entry = catalogData.depthCatalog.find((item) => item.criterionId === criterionId);
    const bypassMustAskForRoutineConvention =
      technical ||
      onlyWhenRaised !== undefined ||
      criterionId === "data.money_storage" ||
      criterionId === "data.ownership" ||
      (criterionId === "auth.tenant_isolation" && !isMultiTenantB2B);
    if (!entry) continue;
    if (
      !bypassMustAskForRoutineConvention &&
      (entry.riskTier === "critical" || entry.mustAskClass !== null)
    )
      continue;
    const rec = depth.stages.recommendationFor(criterionId);
    if (rec.kind !== "option") continue;
    // Where the usual recommendation would add work nobody asked for, the plain choice is taken instead.
    const plain = follows?.option ?? (criterionId === "data.money_storage" && english && !MONEY_SIGNAL_RE.test(withoutShoppingAndSorting(said)) ? "no_money" : raisedGate(criterionId, said)?.plain);
    const usePlain = plain !== undefined && entry.options.some((option) => option.id === plain);
    self.applyDelegatedSettlement(
      runtime,
      decision,
      usePlain ? plain : rec.optionId,
      follows && usePlain ? follows.why : plain === "one_zone_cutoffs" && usePlain ? "Times follow the clock where the app runs." : usePlain ? (plain === "basic_contact_data" ? "You said the app keeps names or ways to reach people." : "Your description does not mention this, so nothing is added for it.") : `${rec.rationale} (Chosen for you. You can change it at any time.)`,
      depth.stages.profile().stage,
      {
        scope: ROUTINE_SCOPE,
        limits: [],
        turn: runtime.discovery.repo.listTurns({ threadId }).at(-1)?.id ?? "turn-0001",
      },
    );
    if (!delegated.includes(criterionId)) delegated.push(criterionId);
  }
  return delegated;
}

/**
 * "Just pick sensible defaults for the rest": every point still open is settled now, privacy and compliance ones too,
 * and listed under "Chosen for you". Only what the app is and who it is for stay with the owner, and a contradiction.
 */
export function delegateTheRest(
  self: DiscoveryController,
  runtime: ActiveProjectRuntime,
  depth: DepthRuntime,
  catalogData: CatalogPackData,
  quote: string,
  threadId: string | null,
): string[] {
  const signals = discoverySignals(runtime.stateDb, runtime.discovery.repo.listTurns());
  const said = ownWords(signals.text || quote);
  const turn = runtime.discovery.repo.listTurns({ threadId }).at(-1)?.id ?? "turn-0001";
  const delegated: string[] = [];
  for (const decision of runtime.discovery.repo.listDecisions()) {
    const { criterion, status } = decision.fields;
    if (status === "settled" || status === "conflict" || status === "deferred") continue;
    if (NEVER_DEFAULTED.has(criterion)) continue;
    const entry = catalogData.depthCatalog.find((item) => item.criterionId === criterion);
    if (!entry) continue;
    const rec = depth.stages.recommendationFor(criterion);
    if (rec.kind !== "option") continue;
    const gate = raisedGate(criterion, said);
    const plain =
      criterion === "data.money_storage" && !MONEY_SIGNAL_RE.test(withoutShoppingAndSorting(said)) ? "no_money" : gate?.raised === false ? gate.plain : undefined;
    const optionId = plain !== undefined && entry.options.some((option) => option.id === plain) ? plain : rec.optionId;
    self.applyDelegatedSettlement(
      runtime,
      decision,
      optionId,
      "You asked for sensible defaults for the rest. You can change it at any time.",
      depth.stages.profile().stage,
      { scope: quote.trim().slice(0, 300), limits: inferDelegationLimits(quote), turn },
    );
    delegated.push(criterion);
  }
  return delegated;
}

/** Puts a decision back to the person. */
function reopen(runtime: ActiveProjectRuntime, decision: DecisionRecord, summary: string): void {
  const change = runtime.discovery.repo.allocateChangeSet({ origin: "chat", author: "discovery", summary });
  const fresh = runtime.discovery.repo.getDecision(decision.id) ?? decision;
  const fields = { ...fresh.fields, status: "open" as const };
  delete (fields as { value?: unknown }).value;
  delete (fields as { basis?: unknown }).basis;
  delete (fields as { delegation?: unknown }).delegation;
  runtime.discovery.repo.updateDecision({
    id: fresh.id,
    title: fresh.title,
    text: fresh.text,
    fields,
    changeSetId: change.id,
    rev: change.rev,
    expectedVersion: fresh.version,
  });
}
