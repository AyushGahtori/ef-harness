/** Discovery catalog: corpus packs, project-local questions, negative constraints and seam selection. */

import type { ProjectStateDb } from "@ef-harness/db";
import {
  mappedCriterionIds,
  type CatalogQuestion,
  type DecisionRecord,
  type DepthCatalogEntry,
  type LoadedQuestion,
  type OpeningReviewResult,
  type ProjectLocalCriticQuestion,
} from "@ef-harness/discovery";
import {
  type CatalogPackData,
  META_PROJECT_LOCAL_QUESTIONS,
  tryLoadCorpusBundle,
} from "./discovery-controller-support.js";
import { BUILTIN_CRITERIA } from "./discovery-readiness.js";
import {
  API_RE,
  GUESS_NEEDS_WORDS,
  HOW_PAID,
  SELLS_RE,
  BOOK_VERB,
  withoutShoppingAndSorting,
  AUTH_RE,
  NO_AUTH_RE,
  PERSONAL_DETAILS_RE,
  PRIVACY_RE,
  PROGRAMMER_POINTS,
  REGULATED_DATA_RE,
  authStance,
  isSmallLocalApp,
  isUpkeepPointNotRaised,
  messagingStance,
  ownWords,
  runsOnOneClock,
  onlinePaymentStance,
} from "./topic-signals.js";
import { SHOP_WORDING } from "@ef-harness/shared-contracts";

export function buildCatalogPack(
  decisions: readonly DecisionRecord[],
  projectLocalQuestions: readonly ProjectLocalCriticQuestion[] = [],
): CatalogPackData {
  const corpus = tryLoadCorpusBundle();
  const corpusByCriterion = new Map<string, LoadedQuestion>();
  const inferenceRules = new Map<string, readonly string[]>();

  if (corpus) {
    for (const q of corpus.questions) {
      const primary = q.criteria[0];
      if (primary && !corpusByCriterion.has(primary)) corpusByCriterion.set(primary, q);
    }
    for (const q of corpus.questions) {
      for (const criterionId of q.criteria.slice(1)) {
        if (criterionId in BUILTIN_CRITERIA) continue;
        if (corpusByCriterion.has(criterionId)) continue;
        corpusByCriterion.set(criterionId, q);
      }
      for (const criterionId of q.criteria) {
        if (q.allowed_inference_rules.length > 0 && !inferenceRules.has(criterionId)) {
          inferenceRules.set(criterionId, q.allowed_inference_rules);
        }
      }
    }
  }

  const projectLocalByCriterion = new Map<string, ProjectLocalCriticQuestion>();
  for (const plq of projectLocalQuestions) {
    projectLocalByCriterion.set(plq.criterion_id, plq);
  }

  const baseCriteria = new Set([
    ...mappedCriterionIds(),
    ...decisions.map((d) => d.fields.criterion),
    ...projectLocalQuestions.map((q) => q.criterion_id),
  ]);
  const depthCatalog: DepthCatalogEntry[] = [];
  const questions: CatalogQuestion[] = [];

  for (const criterionId of baseCriteria) {
    const projectLocal = projectLocalByCriterion.get(criterionId);
    if (projectLocal) {
      const options = projectLocal.options.map((opt) => ({
        id: opt.id,
        label: opt.consequence.length > 0 ? `${opt.label} — ${opt.consequence}` : opt.label,
      }));
      const recOption =
        projectLocal.options.find((opt) => opt.recommended) ?? projectLocal.options[0];
      const recommendations = (["prototype", "mvp", "production"] as const).map((stage) => ({
        stage,
        optionId: recOption?.id ?? "recommended",
        rationale: projectLocal.why_it_matters,
        safeForLowerStage: stage !== "production",
      }));
      depthCatalog.push({
        criterionId,
        label: projectLocal.title,
        riskTier: projectLocal.risk_tier,
        reworkCost: projectLocal.risk_tier === "critical" ? "hard" : "moderate",
        downstreamTaskCount: projectLocal.risk_tier === "critical" ? 5 : 3,
        options,
        recommendations,
        stageApplicability: { prototype: true, mvp: true, production: true },
        strongConventionStages: ["prototype", "mvp"],
        evidenceSettled: false,
        mustAskClass: "core_workflow",
        domain: "workflow",
        deploymentObvious: false,
        materialOptionDifference: true,
        conflict: false,
        highRiskSpecExpander: false,
        ambiguousBrownfield: false,
      });
      questions.push({
        id: projectLocal.question_id,
        text: projectLocal.question,
        options: options.map((opt, index) => ({
          id: opt.id,
          label: opt.label,
          recommended: opt.id === recOption?.id || (recOption === undefined && index === 0),
        })),
        targetCriteria: [criterionId],
        requiresSettled: [],
        touches: ["interactive_ui"],
        catalogPriority: 1,
        complex: true,
        conflictResolution: false,
        mustAsk: true,
        bundleGroup: null,
        whyAsking: projectLocal.why_it_matters,
        projectLocal: true,
      });
      continue;
    }

    const builtin = BUILTIN_CRITERIA[criterionId];
    const fromCorpus = corpusByCriterion.get(criterionId);
    const shop = SHOP_WORDING[criterionId];
    const corpusOptions = fromCorpus?.options.map((opt) => ({
      id: opt.id,
      label: opt.consequences ? `${opt.label} (${opt.consequences})` : opt.label,
    }));
    const catalogOptions = (corpusOptions && corpusOptions.length > 0
      ? corpusOptions
      : builtin?.options) ?? [
      { id: "recommended", label: "Use recommended setup" },
      { id: "custom", label: "Specify custom behavior" },
    ];
    const options = catalogOptions.map((opt) => ({ id: opt.id, label: shop?.options[opt.id] ?? opt.label }));
    const recommendations = fromCorpus
      ? (["prototype", "mvp", "production"] as const).map((stage) => ({
          stage,
          optionId: fromCorpus.stage_recommendations[stage].option,
          rationale: fromCorpus.stage_recommendations[stage].rationale,
          safeForLowerStage: true,
        }))
      : (builtin?.recommendations ?? [
          {
            stage: "prototype" as const,
            optionId: options[0]?.id ?? "recommended",
            rationale: "Keeps the first demo focused.",
            safeForLowerStage: true,
          },
          {
            stage: "mvp" as const,
            optionId: options[0]?.id ?? "recommended",
            rationale: "Clean default for MVP.",
            safeForLowerStage: true,
          },
          {
            stage: "production" as const,
            optionId: options[0]?.id ?? "recommended",
            rationale: "Standard baseline.",
            safeForLowerStage: false,
          },
        ]);

    // What is shown under a chosen answer is the same plain line as under its question.
    const plainly = shop ? recommendations.map((r) => ({ ...r, rationale: shop.why })) : recommendations;
    const mustAsk =
      fromCorpus?.must_ask ??
      builtin?.mustAsk ??
      (criterionId === "product.purpose" ||
        criterionId === "product.audience" ||
        criterionId === "workflows.primary");
    const mustAskClass =
      builtin?.mustAskClass ??
      (criterionId === "workflows.primary"
        ? "core_workflow"
        : criterionId === "deploy.target"
          ? "deployment_target"
          : null);

    depthCatalog.push({
      criterionId,
      label: shop?.label ?? builtin?.label ?? fromCorpus?.title ?? criterionId,
      riskTier: fromCorpus?.risk_tier ?? builtin?.riskTier ?? "medium",
      reworkCost:
        fromCorpus !== undefined
          ? fromCorpus.reversibility === "irreversible"
            ? "hard"
            : fromCorpus.reversibility === "costly"
              ? "moderate"
              : "easy"
          : (builtin?.reworkCost ?? "easy"),
      downstreamTaskCount:
        builtin?.downstreamTaskCount ?? (fromCorpus?.impact === "critical" ? 4 : 2),
      options,
      recommendations: plainly,
      stageApplicability: fromCorpus?.stage_applicability ??
        builtin?.stageApplicability ?? { prototype: true, mvp: true, production: true },
      strongConventionStages: ["prototype", "mvp"],
      evidenceSettled: false,
      mustAskClass,
      domain: builtin?.domain ?? inferDomainFromCorpus(fromCorpus),
      deploymentObvious: builtin?.deploymentObvious ?? false,
      materialOptionDifference: false,
      conflict: false,
      highRiskSpecExpander: false,
      ambiguousBrownfield: false,
    });

    const recOptionId = recommendations.find((r) => r.stage === "mvp")?.optionId ?? options[0]?.id;
    questions.push({
      id: builtin?.questionId ?? fromCorpus?.id ?? `Q-${criterionId.replaceAll(".", "-")}`,
      text: shop?.question ?? fromCorpus?.title ?? builtin?.questionText ?? `How should we handle ${criterionId}?`,
      options: options.map((opt, index) => ({
        id: opt.id,
        label: opt.label,
        recommended: opt.id === recOptionId || (recOptionId === undefined && index === 0),
      })),
      targetCriteria: [criterionId],
      requiresSettled: [],
      touches: builtin?.touches ?? ["interactive_ui"],
      catalogPriority:
        builtin?.priority ??
        (/^(?:product\.|payments\.|billing\.)/i.test(criterionId)
          ? 2
          : /^(?:web\.|auth\.needed|auth\.roles)/i.test(criterionId)
            ? 3
            : fromCorpus?.must_ask
              ? 6
              : 8),
      complex: false,
      conflictResolution: false,
      mustAsk,
      bundleGroup: null,
      whyAsking: shop?.why ?? fromCorpus?.explain ?? builtin?.whyAsking ?? "Clarifies a key build choice.",
      projectLocal: false,
    });
  }

  return { depthCatalog, questions, inferenceRules };
}

export function readProjectLocalQuestions(stateDb: ProjectStateDb): ProjectLocalCriticQuestion[] {
  const raw = stateDb.getMeta(META_PROJECT_LOCAL_QUESTIONS);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as ProjectLocalCriticQuestion[]) : [];
  } catch (error) {
    if (error instanceof SyntaxError) return [];
    throw error;
  }
}

export function parseCriticBody(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

export function readStringListMeta(stateDb: ProjectStateDb, key: string): string[] {
  try {
    const raw = stateDb.getMeta(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch (error) {
    if (error instanceof SyntaxError) return [];
    throw error;
  }
}

function inferDomainFromCorpus(q: LoadedQuestion | undefined): DepthCatalogEntry["domain"] {
  if (!q) return "general";
  const packs = q.domains.join(" ").toLowerCase();
  if (packs.includes("auth")) return "authentication";
  if (packs.includes("payment")) return "payments";
  if (packs.includes("privacy")) return "sensitive_data";
  if (packs.includes("data")) return "data_model";
  return "general";
}

function packIdFromSourceFile(sourceFile: string): string {
  const base = sourceFile
    .replace(/^.*[/\\]/, "")
    .replace(/\.ya?ml$/i, "")
    .toLowerCase();
  return base;
}

export function extractNegativeConstraints(transcript: string): string[] {
  const out: string[] = [];
  if (
    /\b(?:free and local only|no paid|no payments?|no billing|no subscription|without payment)\b/i.test(
      transcript,
    )
  ) {
    out.push("no_payments", "no_paid_services");
  } else if (onlinePaymentStance(transcript) === "denied") {
    out.push("no_payments");
  }
  if (/\blocal only|local browser|runs locally\b/i.test(transcript)) {
    out.push("local_only");
  }
  if (messagingStance(transcript) === "denied") {
    out.push("no_messaging");
  }
  if (authStance(transcript) === "denied") {
    out.push("no_auth");
  }
  return out;
}

export function resolveActivatedPackIds(
  transcript: string,
  decisions: readonly DecisionRecord[],
  openingReview: OpeningReviewResult | null,
  negativeConstraints: readonly string[],
  /** False for a description in another language that was never put into English: the word rules see nothing in it. */
  readable = !writtenInAnotherLanguage(transcript),
): string[] {
  // Every app keeps some data: the data points are always there, and the routine ones are chosen silently.
  const packs = new Set<string>(["core", "data"]);
  // The owner's own words and answers only. EF's criterion ids ("data.entities", "privacy.class") and the ids of
  // options it chose itself are not something the owner raised.
  const combined = ownerText(transcript, decisions);
  const messaging = messagingStance(combined);
  const auth = authStance(combined);

  const addDomain = (pack: string): void => {
    const p = pack.trim().toLowerCase();
    if (!p) return;
    // A model's guess never opens the points about paying: only the person's own words do (below).
    if (p === "payments") return;
    if (p === "notifications" && (messaging === "denied" || negativeConstraints.includes("no_messaging"))) return;
    if (p === "auth" && (auth === "denied" || negativeConstraints.includes("no_auth"))) return;
    const name = p === "privacy" ? "privacy-scale-obs" : p;
    if (readable && GUESS_NEEDS_WORDS[name]?.(combined) === false) return;
    packs.add(name);
  };

  if (openingReview?.ok) {
    for (const d of [...openingReview.certainDomains, ...openingReview.uncertainDomains]) {
      addDomain(d.pack);
    }
  }
  if (/\b(?:web|browser|react|screen|page)\b/i.test(combined)) {
    packs.add("web");
  }
  if (auth === "raised" && !negativeConstraints.includes("no_auth")) {
    packs.add("auth");
  }
  if (
    /\b(?:data|database|sqlite|storage|photo|upload|record|entity|match|profile)\b/i.test(combined)
  ) {
    packs.add("data");
  }
  if (messaging === "raised" && !negativeConstraints.includes("no_messaging")) {
    packs.add("notifications");
  }
  if (PRIVACY_RE.test(combined)) {
    packs.add("privacy-scale-obs");
  }
  if (API_RE.test(combined)) {
    packs.add("api");
  }
  if (paysInApp(combined, decisions) && !negativeConstraints.includes("no_payments")) {
    packs.add("payments");
  }
  return [...packs];
}

/** True once the person said that people pay inside the app, in their own words or by answering "how do people pay". */
export function paysInApp(said: string, decisions: readonly DecisionRecord[]): boolean {
  const stance = onlinePaymentStance(said);
  if (stance !== "none") return stance === "raised";
  const answer = decisions.find((d) => d.fields.criterion === HOW_PAID && d.fields.status === "settled");
  if (answer?.fields.basis !== "explicit") return false;
  return /\b(?:online|in[- ](?:the )?app|website|both)\b/i.test(String(answer.fields.value ?? ""));
}

/**
 * Whether to ask how people pay: the app sells or charges something and the person has not said how. In a language EF
 * cannot read, the model's opening review is the only sign that money is involved.
 */
export function asksHowPaid(said: string, readable: boolean, modelSawMoney: boolean): boolean {
  if (onlinePaymentStance(said) !== "none") return false;
  if (/\b(?:free and local only|no payments?|no billing|without payment)\b/i.test(said)) return false;
  return SELLS_RE.test(withoutShoppingAndSorting(said)) || (!readable && modelSawMoney);
}

const DOMAIN_RETRIGGER_KEYWORD_RE =
  /\b(?:firebase|supabase|postgres|prisma|drizzle|stripe|paypal|checkout|seller|marketplace|vendor|next\.?js|remix|express|guest|webhook|upload|storage|variant|shipping|geolocation)\b/i;

export const FULL_STACK_SIGNAL_RE =
  /\b(?:full[- ]?stack|authentication|database|postgres|prisma|firebase|supabase|next\.?js|stripe|payment processing|checkout)\b/i;

export const B2B_MULTI_TENANT_SIGNAL_RE =
  /\b(?:multi[- ]?tenant|tenants?|b2b|saas|enterprise|orgs?|organi[sz]ations?|workspaces?|company accounts?|teams|(?:each|every|many|multiple|several|other) (?:teams?|company|companies|business(?:es)?|shops?))\b/i;

export const MONEY_SIGNAL_RE =
  /\b(?:pay(?:s|ing|ments?)?|paid|price[sd]?|pricing|money|sell(?:s|ing|er)?|sales?|shop|(?:a|my|the|our|online) store|(?<!in )orders?(?! (?:by|of)\b)|checkout|invoic\w*|billing|subscri\w*|expenses?|budget|costs?|cart|buy\w*|donat\w*|fees?|wallet|refunds?)\b/i;

/**
 * Points that only need the person when their words raise them. With none of these words the plain default is chosen and
 * listed under "Chosen for you", where it can be changed. A to-do list is not asked about customer spaces or time zones.
 */
export const ASKED_ONLY_WHEN_RAISED: Readonly<
  Record<string, { readonly words: RegExp; readonly plain?: string; readonly alsoWhenMessaging?: boolean }>
> = {
  "tenancy.model": { words: B2B_MULTI_TENANT_SIGNAL_RE },
  "time.jobs_and_zones": {
    words: new RegExp(String.raw`\b(?:schedul\w*|remind\w*|deadlines?|due|cut-?offs?|time ?zones?|calendar|appointments?|bookings?|daily|weekly|monthly|cron|notif\w*|expir\w*|recurring|timers?|alarms?|shifts?|`.concat(BOOK_VERB, String.raw`)\b`), "i"),
    plain: "no_clock_rules",
  },
  "audit.history": {
    words: /\b(?:history|audit\w*|undo|versions?|approv\w*|complian\w*|restore|revisions?|track changes)\b/i,
    plain: "no_history",
  },
  "integrations.external": {
    words: /\b(?:integrat\w*|apis?|google|slack|sms|whatsapp|stripe|paypal|online payments?|pay(?:s|ing)? online|card payments?|sync\w*|webhooks?|third[- ]party|openai|firebase|supabase|google maps|weather|calendar)\b/i,
    alsoWhenMessaging: true,
  },
  "privacy.class": {
    words: /\b(?:names?|e-?mails?|phones?|address\w*|health|medical|patients?|students?|child\w*|kids?|personal|customers?|clients?|members?|guests?|sign[- ]?(?:up|in)|log[- ]?in|accounts?|gdpr|hipaa|passwords?|profiles?)\b/i,
    plain: "no_personal_data",
  },
  "deploy.target": {
    words: /\b(?:host\w*|deploy\w*|online|cloud|domain|public|website|server|vercel|netlify|internet|anyone|customers?|visitors?)\b/i,
  },
  "actors.roles": {
    words: /\b(?:admins?|owners?|staff|managers?|roles?|permissions?|customers?|clients?|members?|teams?|employees?|sign[- ]?(?:up|in)|log[- ]?in|accounts?|users)\b/i,
  },
  // Signing in: asked when the words name it, or people who see or do different things. A model's guess is not enough.
  "auth.needed": {
    words: new RegExp(`${AUTH_RE.source}|\\b(?:members?|clients?|students?|trainers?|staff|employees?|patients?|parents?|their own|pay(?:s|ing)? (?:online|in the app)|online payments?)\\b`, "i"),
    plain: "public_anonymous",
  },
  // Stopping a regular payment only matters where there is one.
  "billing.lifecycle": { words: /\b(?:subscri\w*|monthly|yearly|every (?:month|week|year)|memberships?|recurring)\b/i, plain: "cancel_at_period_end" },
  // What the app costs to run: a shop that sells things has not raised it, paying online or naming a budget has.
  "constraints.deadline_budget": {
    words: /\b(?:budget|running costs?|cost(?:s|ing)? (?:me|us|nothing|money)|(?:for|keep it|stay) free|free to (?:use|run)|cheap(?:ly|er)?|paid (?:services?|plans?|apis?)|monthly (?:fees?|charges?|bill)|online payments?|pay(?:s|ing|ment)? online|card payments?|stripe|paypal)\b/i,
    plain: "local_only",
  },
  "data.storage.engine": { words: /\b(?:database|sqlite|postgres\w*|mysql|mongo\w*|firebase|supabase|sql)\b/i },
  "data.concurrency": {
    words: /\b(?:same time|concurren\w*|collaborat\w*|multiple users|multi[- ]?user|shared?|teams?|staff|bookings?|booking|inventory|stock|tickets?|seats?)\b/i,
    plain: "last_save_wins",
  },
  "data.backup": { words: /\b(?:back(?:s|ed)?[- ]?up\w*|restore|recovery|migrat\w*)\b/i, plain: "copy_the_file" },
};

/**
 * Whether the owner's words raise a gated point, and the plain answer to take when they do not. Null for a point that
 * is not gated. A small local app's list of names and phone numbers needs no privacy question: only data a law treats
 * specially does.
 */
export function raisedGate(
  criterionId: string,
  said: string,
): { readonly raised: boolean; readonly plain?: string | undefined } | null {
  const gate = ASKED_ONLY_WHEN_RAISED[criterionId];
  if (gate === undefined) return null;
  if (criterionId === "privacy.class" && isSmallLocalApp(said)) {
    return {
      raised: REGULATED_DATA_RE.test(said),
      plain: PERSONAL_DETAILS_RE.test(said) ? "basic_contact_data" : "no_personal_data",
    };
  }
  if (criterionId === "time.jobs_and_zones" && runsOnOneClock(said)) {
    return { raised: false, plain: gate.words.test(said) ? "one_zone_cutoffs" : "no_clock_rules" };
  }
  if (criterionId === "auth.needed" && authStance(said) === "denied") {
    return { raised: false, plain: gate.plain };
  }
  const probe =
    criterionId === "actors.roles"
      ? said.replace(new RegExp(NO_AUTH_RE.source, "gi"), " ")
      : said;
  const raised = gate.words.test(probe) || (gate.alsoWhenMessaging === true && messagingStance(said) === "raised");
  return { raised, plain: gate.plain };
}

/** What the owner typed or picked, without EF's own criterion ids and self-chosen option ids. */
function ownerText(transcript: string, decisions: readonly DecisionRecord[]): string {
  return ownWords(
    [
      transcript,
      ...decisions.filter((d) => d.fields.basis === "explicit").map((d) => String(d.fields.value ?? "")),
    ].join("\n"),
  );
}

const OTHER_LANGUAGE_WORDS_RE = /\b(?:una|voglio|vorrei|ik|een|mijn|tienda|negocio|istiyorum|para|que|quiero|necesito|pour|avec|je|une|und|mit|eine|ich|uma|preciso)\b/i;

/** The words above are English. A description in another language is asked every point, as none could be noticed. */
export function writtenInAnotherLanguage(text: string): boolean {
  const letters = text.match(/\p{L}/gu) ?? [];
  const otherScript = letters.filter((letter) => !/[A-Za-z]/.test(letter)).length;
  return otherScript > letters.length * 0.2 || OTHER_LANGUAGE_WORDS_RE.test(text);
}

/** The same point under two names: the built-in question is asked, not both. */
const SAME_POINT: Readonly<Record<string, string>> = { "delivery.platforms": "delivery.platform", "auth.roles": "actors.roles" };

export function shouldReevaluateDiscoveryForAnswer(freeText: string): boolean {
  const trimmed = freeText.trim();
  if (trimmed.length >= 60) return true;
  return trimmed.length >= 10 && DOMAIN_RETRIGGER_KEYWORD_RE.test(trimmed);
}

function corpusAppliesWhenMatches(
  question: LoadedQuestion,
  activatedPacks: ReadonlySet<string>,
  combinedContext: string,
  denyPayments: boolean,
): boolean {
  const billingActive = !denyPayments && activatedPacks.has("payments");
  const isB2B = B2B_MULTI_TENANT_SIGNAL_RE.test(combinedContext);

  for (const clause of question.applies_when) {
    const criterion = clause.criterion;
    const expected = clause.equals?.toLowerCase() ?? "";
    if (!expected) continue;
    if (criterion === "billing.activation") {
      const expectsActive = expected === "active" || expected === "yes" || expected === "true";
      if (expectsActive && !billingActive) return false;
    }
    if (
      criterion === "auth.mode" &&
      /\b(?:no auth|public only|without login)\b/i.test(combinedContext)
    ) {
      if (expected !== "none" && expected !== "public") return false;
    }
  }
  if (
    (question.id === "Q-AUTH-05" || question.criteria.includes("auth.tenant_isolation")) &&
    !isB2B
  ) {
    return false;
  }
  return true;
}

export function selectHighSignalCorpusQuestions(
  questions: readonly LoadedQuestion[],
  activatedPacks: readonly string[],
  existingCriteria: ReadonlySet<string>,
  negativeConstraints: readonly string[],
  transcript: string,
  decisions: readonly DecisionRecord[],
  limit: number,
): LoadedQuestion[] {
  const packSet = new Set(activatedPacks);
  const denyPayments = negativeConstraints.includes("no_payments");
  const combinedContext = ownerText(transcript, decisions);
  const denyMessaging = negativeConstraints.includes("no_messaging") || messagingStance(combinedContext) === "denied";

  const score = (item: LoadedQuestion): number => {
    const criterion = item.criteria[0] ?? "";
    const pack = packIdFromSourceFile(item.source_file);
    const domainBoost =
      pack === "payments" || /^(?:payments|billing)\./i.test(criterion)
        ? 4
        : pack === "web" || /^(?:product|web)\./i.test(criterion)
          ? 3
          : 0;
    return (
      (item.must_ask ? 10 : 0) +
      (item.risk_tier === "critical" ? 5 : item.risk_tier === "high" ? 2 : 0) +
      domainBoost
    );
  };

  const candidatesByPack = new Map<string, LoadedQuestion[]>();
  const seenCriteria = new Set<string>(existingCriteria);
  const technical: LoadedQuestion[] = [];

  for (const q of questions) {
    if (q.status !== "active") continue;
    const pack = packIdFromSourceFile(q.source_file);
    if (!packSet.has(pack)) continue;
    const primaryCriterion = q.criteria[0];
    if (!primaryCriterion || seenCriteria.has(primaryCriterion)) continue;
    if (seenCriteria.has(SAME_POINT[primaryCriterion] ?? "")) continue;
    if (denyMessaging && /^messaging\./.test(primaryCriterion)) continue;
    if (isUpkeepPointNotRaised(primaryCriterion, combinedContext)) continue;
    if (
      denyPayments &&
      (pack === "payments" || /^(?:payments|billing|subscription)\b/i.test(primaryCriterion))
    ) {
      continue;
    }
    if (!corpusAppliesWhenMatches(q, packSet, combinedContext, denyPayments)) continue;
    if (!q.must_ask && q.risk_tier !== "critical" && q.risk_tier !== "high") continue;
    seenCriteria.add(primaryCriterion);
    // A technical point is chosen, not asked: it takes no place among the questions.
    if (PROGRAMMER_POINTS.has(primaryCriterion)) {
      technical.push(q);
      continue;
    }
    const list = candidatesByPack.get(pack) ?? [];
    list.push(q);
    candidatesByPack.set(pack, list);
  }

  for (const list of candidatesByPack.values()) {
    list.sort((a, b) => score(b) - score(a));
  }

  const perPackQuota = new Map<string, number>([
    ["payments", 4],
    ["web", 2],
    ["auth", 2],
    ["data", 1],
    ["privacy-scale-obs", 1],
    ["notifications", 1],
    ["api", 1],
    ["core", 1],
  ]);
  const selected: LoadedQuestion[] = [];
  const selectedIds = new Set<string>();
  const packOrder = [
    "payments",
    "web",
    "auth",
    "notifications",
    "api",
    "privacy-scale-obs",
    "data",
    "core",
    ...packSet,
  ];

  for (const pack of packOrder) {
    if (selected.length >= limit) break;
    const pool = candidatesByPack.get(pack);
    if (!pool || pool.length === 0) continue;
    const quota = perPackQuota.get(pack) ?? 1;
    let taken = 0;
    for (const q of pool) {
      if (selected.length >= limit || taken >= quota) break;
      if (selectedIds.has(q.id)) continue;
      selected.push(q);
      selectedIds.add(q.id);
      taken += 1;
    }
  }

  if (selected.length < limit) {
    const remaining = [...candidatesByPack.values()]
      .flat()
      .filter((q) => !selectedIds.has(q.id))
      .sort((a, b) => score(b) - score(a));
    for (const q of remaining) {
      if (selected.length >= limit) break;
      selected.push(q);
      selectedIds.add(q.id);
    }
  }
  return [...selected, ...technical];
}

export function selectActiveSeams(
  seams: readonly {
    readonly id: string;
    readonly title: string;
    readonly activates_when: readonly string[];
    readonly rules_activated: readonly string[];
  }[],
  activatedPacks: readonly string[],
  transcript: string,
) {
  const tokens = new Set<string>([...activatedPacks]);
  if (/\b(?:auth|login|otp|signup|session)\b/i.test(transcript)) tokens.add("auth");
  if (/\b(?:auth|login|signup|session)\b/i.test(transcript)) tokens.add("authn");
  if (/\b(?:photo|image|upload|media|file)\b/i.test(transcript)) tokens.add("storage");
  if (/\b(?:db|sqlite|sql|profile|match|product)\b/i.test(transcript)) tokens.add("data");
  if (/\b(?:web|page|form|swipe|react|next\.?js|ui)\b/i.test(transcript)) tokens.add("route");
  if (/\b(?:payment|checkout|stripe|buy now)\b/i.test(transcript) && tokens.has("payments")) tokens.add("payment");
  return seams.filter((seam) => {
    const hay = `${seam.title} ${seam.activates_when.join(" ")}`.toLowerCase();
    return [...tokens].some((tok) => new RegExp(`\\b${tok}\\b`).test(hay));
  });
}
