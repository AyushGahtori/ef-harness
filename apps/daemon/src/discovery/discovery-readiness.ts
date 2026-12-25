/** Discovery readiness: built-in criteria, criterion states and delegated contradiction rules. */

import type { ProjectStateDb } from "@ef-harness/db";
import {
  type CatalogQuestion,
  type CriterionState,
  type DecisionRecord,
  type DepthCatalogEntry,
  type ProjectStage,
  type ReadinessReport,
} from "@ef-harness/discovery";
import type {
  DiscoveryReadiness,
  DiscoveryReadinessBlocker,
  DiscoverySnapshotSection,
} from "@ef-harness/shared-contracts";
import {
  DEFAULT_AUTOPILOT_STATE,
  isDecisionMustAsk,
  readNodeFieldsRaw,
} from "./discovery-controller-support.js";
import { toSelectorStatus } from "./discovery-depth-store.js";

interface BuiltinCriterionDef {
  readonly questionId: string;
  readonly label: string;
  readonly questionText: string;
  readonly whyAsking: string;
  readonly riskTier: DepthCatalogEntry["riskTier"];
  readonly reworkCost: DepthCatalogEntry["reworkCost"];
  readonly downstreamTaskCount: number;
  readonly mustAsk: boolean;
  readonly mustAskClass: DepthCatalogEntry["mustAskClass"];
  readonly domain: DepthCatalogEntry["domain"];
  readonly deploymentObvious: boolean;
  readonly touches: CatalogQuestion["touches"];
  readonly priority: number;
  readonly stageApplicability: Readonly<Record<ProjectStage, boolean>>;
  readonly options: readonly { readonly id: string; readonly label: string }[];
  readonly recommendations: DepthCatalogEntry["recommendations"];
}

export const BUILTIN_CRITERIA: Readonly<Record<string, BuiltinCriterionDef>> = {
  "product.purpose": {
    questionId: "Q-CORE-PURPOSE",
    label: "Main product goal",
    questionText: "What is the main outcome a user should accomplish in the first version?",
    whyAsking: "Decides the core product goal so every screen and check supports it.",
    riskTier: "critical",
    reworkCost: "hard",
    downstreamTaskCount: 5,
    mustAsk: true,
    mustAskClass: "core_workflow",
    domain: "general",
    deploymentObvious: false,
    touches: ["user_content"],
    priority: 1,
    stageApplicability: { prototype: true, mvp: true, production: true },
    options: [
      { id: "manage_entries", label: "Create, view, and update their own items" },
      { id: "browse_content", label: "Find and read information that is already there" },
    ],
    recommendations: [
      {
        stage: "prototype",
        optionId: "manage_entries",
        rationale: "Focuses on the primary user action.",
        safeForLowerStage: true,
      },
      {
        stage: "mvp",
        optionId: "manage_entries",
        rationale: "Keeps the first MVP tightly scoped.",
        safeForLowerStage: true,
      },
      {
        stage: "production",
        optionId: "manage_entries",
        rationale: "Matches the stated goal.",
        safeForLowerStage: false,
      },
    ],
  },
  "product.audience": {
    questionId: "Q-CORE-AUDIENCE",
    label: "First users",
    questionText: "Who will use this first: a known group or anyone who opens the link?",
    whyAsking: "Decides whether sign-up, onboarding, or public access rules are needed.",
    riskTier: "critical",
    reworkCost: "hard",
    downstreamTaskCount: 4,
    mustAsk: true,
    mustAskClass: "core_workflow",
    domain: "general",
    deploymentObvious: false,
    touches: ["user_content"],
    priority: 2,
    stageApplicability: { prototype: true, mvp: true, production: true },
    options: [
      { id: "known_group", label: "A known group of owners or team members" },
      { id: "public_users", label: "Any visitor on the web" },
    ],
    recommendations: [
      {
        stage: "prototype",
        optionId: "known_group",
        rationale: "Avoids complex public onboarding.",
        safeForLowerStage: true,
      },
      {
        stage: "mvp",
        optionId: "known_group",
        rationale: "Serves the named users directly.",
        safeForLowerStage: true,
      },
      {
        stage: "production",
        optionId: "known_group",
        rationale: "Requires explicit expansion before opening publicly.",
        safeForLowerStage: false,
      },
    ],
  },
  "workflows.primary": {
    questionId: "Q-CORE-WORKFLOW",
    label: "Core workflow and completion state",
    questionText: "When a user finishes the main workflow, what should happen next on screen?",
    whyAsking: "Defines the end-to-end user flow and acceptance check.",
    riskTier: "critical",
    reworkCost: "hard",
    downstreamTaskCount: 5,
    mustAsk: true,
    mustAskClass: "core_workflow",
    domain: "workflow",
    deploymentObvious: false,
    touches: ["interactive_ui"],
    priority: 3,
    stageApplicability: { prototype: true, mvp: true, production: true },
    options: [
      { id: "show_saved_result", label: "Save it and show it in their list" },
      { id: "start_next", label: "Save it and let them start the next one" },
    ],
    recommendations: [
      {
        stage: "prototype",
        optionId: "show_saved_result",
        rationale: "Gives an immediate visible result.",
        safeForLowerStage: true,
      },
      {
        stage: "mvp",
        optionId: "show_saved_result",
        rationale: "Provides clear feedback after actions.",
        safeForLowerStage: true,
      },
      {
        stage: "production",
        optionId: "show_saved_result",
        rationale: "Keeps state transitions predictable.",
        safeForLowerStage: false,
      },
    ],
  },
  "delivery.platform": {
    questionId: "Q-CORE-PLATFORM",
    label: "Delivery platform",
    questionText: "Which browser or device experience should we prioritize first?",
    whyAsking: "Sets layout defaults and responsive breakpoints.",
    riskTier: "medium",
    reworkCost: "moderate",
    downstreamTaskCount: 2,
    mustAsk: false,
    mustAskClass: null,
    domain: "deployment",
    deploymentObvious: true,
    touches: ["interactive_ui"],
    priority: 4,
    stageApplicability: { prototype: true, mvp: true, production: true },
    options: [
      { id: "mobile_first_web", label: "Mobile-first web app in a browser" },
      { id: "desktop_web", label: "Desktop-first web app" },
    ],
    recommendations: [
      {
        stage: "prototype",
        optionId: "mobile_first_web",
        rationale: "Works across phones and desktop browsers.",
        safeForLowerStage: true,
      },
      {
        stage: "mvp",
        optionId: "mobile_first_web",
        rationale: "Matches responsive web delivery.",
        safeForLowerStage: true,
      },
      {
        stage: "production",
        optionId: "mobile_first_web",
        rationale: "Covers mobile and desktop users.",
        safeForLowerStage: false,
      },
    ],
  },
  "actors.roles": {
    questionId: "Q-CORE-ROLES",
    label: "User roles and permissions",
    questionText:
      "Should everyone have the same view, or do owners and admins need separate roles?",
    whyAsking: "Decides whether role checks and separate navigation are required.",
    riskTier: "medium",
    reworkCost: "moderate",
    downstreamTaskCount: 2,
    mustAsk: false,
    mustAskClass: null,
    domain: "authentication",
    deploymentObvious: false,
    touches: ["authn", "authz"],
    priority: 5,
    stageApplicability: { prototype: false, mvp: true, production: true },
    options: [
      { id: "single_role", label: "Single shared user role (no login wall)" },
      { id: "owner_and_admin", label: "Separate owner accounts and admin role" },
    ],
    recommendations: [
      {
        stage: "prototype",
        optionId: "single_role",
        rationale: "Keeps the first demo frictionless.",
        safeForLowerStage: true,
      },
      {
        stage: "mvp",
        optionId: "single_role",
        rationale: "Avoids unnecessary auth setup for local demos.",
        safeForLowerStage: true,
      },
      {
        stage: "production",
        optionId: "owner_and_admin",
        rationale: "Protects user data in production.",
        safeForLowerStage: false,
      },
    ],
  },
  "data.entities": {
    questionId: "Q-CORE-ENTITIES",
    label: "Saved items and sample data",
    questionText: "Should people be able to add and change their own entries?",
    whyAsking: "Determines whether create and edit forms are needed in addition to browsing.",
    riskTier: "medium",
    reworkCost: "moderate",
    downstreamTaskCount: 2,
    mustAsk: false,
    mustAskClass: null,
    domain: "data_model",
    deploymentObvious: false,
    touches: ["form_input"],
    priority: 6,
    stageApplicability: { prototype: true, mvp: true, production: true },
    options: [
      { id: "sample_plus_add", label: "Yes, they add and change entries, with a few examples to start" },
      { id: "sample_only", label: "No, they only look at the examples" },
    ],
    recommendations: [
      {
        stage: "prototype",
        optionId: "sample_only",
        rationale: "Fastest path to a working demo deck.",
        safeForLowerStage: true,
      },
      {
        stage: "mvp",
        optionId: "sample_plus_add",
        rationale: "Lets users test with real data after trying the sample deck.",
        safeForLowerStage: true,
      },
      {
        stage: "production",
        optionId: "sample_plus_add",
        rationale: "Supports user-created records.",
        safeForLowerStage: false,
      },
    ],
  },
  "product.stage": {
    questionId: "Q-CORE-STAGE",
    label: "Release quality level",
    questionText: "What quality target should this build aim for?",
    whyAsking: "Sets verification depth and default safeguards.",
    riskTier: "low",
    reworkCost: "easy",
    downstreamTaskCount: 1,
    mustAsk: false,
    mustAskClass: null,
    domain: "general",
    deploymentObvious: false,
    touches: ["interactive_ui"],
    priority: 7,
    stageApplicability: { prototype: false, mvp: false, production: true },
    options: [
      { id: "mvp", label: "Clean local MVP" },
      { id: "prototype", label: "Quick interactive prototype" },
    ],
    recommendations: [
      {
        stage: "prototype",
        optionId: "prototype",
        rationale: "Fastest demo iteration.",
        safeForLowerStage: true,
      },
      {
        stage: "mvp",
        optionId: "mvp",
        rationale: "Balanced reliability and speed.",
        safeForLowerStage: true,
      },
      {
        stage: "production",
        optionId: "mvp",
        rationale: "Hardened MVP baseline.",
        safeForLowerStage: false,
      },
    ],
  },
  "constraints.stack_preferences": {
    questionId: "Q-CORE-STACK",
    label: "Tech stack and local storage",
    questionText: "Which stack and local storage should we use?",
    whyAsking: "Selects the framework and local persistence layer.",
    riskTier: "low",
    reworkCost: "moderate",
    downstreamTaskCount: 3,
    mustAsk: false,
    mustAskClass: null,
    domain: "general",
    deploymentObvious: false,
    touches: ["form_input"],
    priority: 8,
    stageApplicability: { prototype: false, mvp: true, production: true },
    options: [
      { id: "sqlite", label: "Static web UI + local SQLite / browser storage" },
      { id: "custom_stack", label: "Custom backend stack" },
    ],
    recommendations: [
      {
        stage: "prototype",
        optionId: "sqlite",
        rationale: "Free local storage with zero external setup.",
        safeForLowerStage: true,
      },
      {
        stage: "mvp",
        optionId: "sqlite",
        rationale: "Simple local persistence suitable for browser opening.",
        safeForLowerStage: true,
      },
      {
        stage: "production",
        optionId: "sqlite",
        rationale: "Self-contained local storage.",
        safeForLowerStage: false,
      },
    ],
  },
  "deploy.target": {
    questionId: "Q-CORE-DEPLOY",
    label: "Deployment target",
    questionText: "Where should this app run when ready?",
    whyAsking: "Determines build packaging and server requirements.",
    riskTier: "medium",
    reworkCost: "moderate",
    downstreamTaskCount: 2,
    mustAsk: false,
    mustAskClass: "deployment_target",
    domain: "deployment",
    deploymentObvious: true,
    touches: ["config_env"],
    priority: 9,
    stageApplicability: { prototype: false, mvp: true, production: true },
    options: [
      { id: "local_browser", label: "Open directly in a local browser" },
      { id: "hosted_cloud", label: "Deploy to a hosted web URL" },
    ],
    recommendations: [
      {
        stage: "prototype",
        optionId: "local_browser",
        rationale: "Runs locally with no hosting setup.",
        safeForLowerStage: true,
      },
      {
        stage: "mvp",
        optionId: "local_browser",
        rationale: "Matches local browser usage.",
        safeForLowerStage: true,
      },
      {
        stage: "production",
        optionId: "hosted_cloud",
        rationale: "Accessible remotely for production users.",
        safeForLowerStage: false,
      },
    ],
  },
  "money.how_paid": {
    questionId: "Q-MONEY-HOW-PAID",
    label: "How people pay",
    questionText: "How do people pay?",
    whyAsking: "Taking money inside the app needs much more work and an account with a payment company.",
    riskTier: "critical",
    reworkCost: "hard",
    downstreamTaskCount: 5,
    mustAsk: true,
    mustAskClass: "core_workflow",
    domain: "payments",
    deploymentObvious: false,
    touches: ["money"],
    priority: 4,
    stageApplicability: { prototype: true, mvp: true, production: true },
    options: [
      { id: "in_person", label: "They pay in person, for example when they pick it up" },
      { id: "online", label: "They pay online, in the app" },
      { id: "nothing_paid", label: "Nothing is paid" },
    ],
    recommendations: (["prototype", "mvp", "production"] as const).map((stage) => ({
      stage,
      optionId: "in_person",
      rationale: "Taking money inside the app needs much more work and an account with a payment company.",
      safeForLowerStage: true,
    })),
  },
  "time.opening_hours": {
    questionId: "Q-TIME-OPENING-HOURS",
    label: "When people can book",
    questionText: "When can people book?",
    whyAsking: "It decides which times are offered, and whether you need a screen to set them.",
    riskTier: "high",
    reworkCost: "moderate",
    downstreamTaskCount: 3,
    mustAsk: true,
    mustAskClass: "core_workflow",
    domain: "workflow",
    deploymentObvious: false,
    touches: ["interactive_ui"],
    priority: 6,
    stageApplicability: { prototype: true, mvp: true, production: true },
    options: [
      { id: "opening_hours", label: "Only in my opening hours, which I set myself" },
      { id: "own_slots", label: "Only at the free times I add one by one" },
      { id: "any_time", label: "At any time" },
    ],
    recommendations: (["prototype", "mvp", "production"] as const).map((stage) => ({
      stage,
      optionId: "opening_hours",
      rationale: "It decides which times are offered, and whether you need a screen to set them.",
      safeForLowerStage: true,
    })),
  },
  "constraints.deadline_budget": {
    questionId: "Q-CORE-BUDGET",
    label: "Budget and external service limits",
    questionText: "Should we keep everything free and local with no paid external services?",
    whyAsking: "Prevents adding paid APIs or cloud dependencies.",
    riskTier: "low",
    reworkCost: "easy",
    downstreamTaskCount: 1,
    mustAsk: false,
    mustAskClass: null,
    domain: "general",
    deploymentObvious: false,
    touches: ["form_input"],
    priority: 10,
    stageApplicability: { prototype: false, mvp: false, production: true },
    options: [
      { id: "local_only", label: "Free and local only (no paid services)" },
      { id: "managed_services", label: "External paid services allowed" },
    ],
    recommendations: [
      {
        stage: "prototype",
        optionId: "local_only",
        rationale: "Zero cost and offline friendly.",
        safeForLowerStage: true,
      },
      {
        stage: "mvp",
        optionId: "local_only",
        rationale: "Keeps local demo free of paid dependencies.",
        safeForLowerStage: true,
      },
      {
        stage: "production",
        optionId: "local_only",
        rationale: "Avoids unexpected recurring service bills.",
        safeForLowerStage: false,
      },
    ],
  },
};

export function buildCriterionStates(
  stateDb: ProjectStateDb,
  decisions: readonly DecisionRecord[],
  catalog: readonly DepthCatalogEntry[],
): CriterionState[] {
  return decisions.map((decision) => {
    const raw = readNodeFieldsRaw(stateDb, decision.id);
    const entry = catalog.find((item) => item.criterionId === decision.fields.criterion);
    const skipCount = typeof raw.skip_count === "number" ? raw.skip_count : 0;
    const askCount = typeof raw.ask_count === "number" ? raw.ask_count : 0;
    const mustAsk =
      decision.fields.must_ask === true ||
      raw.must_ask === true ||
      entry?.mustAskClass !== null ||
      isDecisionMustAsk(stateDb, decision.id);

    return {
      id: decision.fields.criterion,
      decisionId: decision.id,
      label: entry?.label ?? decision.title,
      status: toSelectorStatus(decision.fields.status),
      mustAsk,
      scope: "leaf",
      askCount,
      lastAskedTurn: null,
      skipCount,
      ambiguous: decision.fields.needs_confirmation === true,
      requiresSettled: [],
    };
  });
}

export function findCatalogQuestion(
  questions: readonly CatalogQuestion[],
  questionId: string,
  criterionId: string,
): CatalogQuestion | undefined {
  return (
    questions.find((q) => q.id === questionId) ??
    questions.find((q) => q.targetCriteria.includes(criterionId))
  );
}

export function toDiscoveryReadiness(
  report: ReadinessReport,
  stateDb: ProjectStateDb,
): DiscoveryReadiness {
  const blockers: DiscoveryReadinessBlocker[] = [];
  for (const item of report.drilldown.conflicts) {
    blockers.push({
      decisionId: item.decisionId,
      criterionId: item.criterionId,
      label: item.label,
      kind: "conflict",
    });
  }
  for (const item of report.drilldown.mustAsk) {
    blockers.push({
      decisionId: item.decisionId,
      criterionId: item.criterionId,
      label: item.label,
      kind: "must_ask",
    });
  }
  for (const item of report.drilldown.openStandard) {
    blockers.push({
      decisionId: item.decisionId,
      criterionId: item.criterionId,
      label: item.label,
      kind: "open_standard",
    });
  }
  for (const item of report.drilldown.pendingVerification) {
    blockers.push({
      decisionId: item.decisionId,
      criterionId: item.criterionId,
      label: item.label,
      kind: "pending_verification",
    });
  }
  for (const item of report.drilldown.blockedByPrereqScope) {
    blockers.push({
      decisionId: item.decisionId,
      criterionId: item.criterionId,
      label: item.label,
      kind: "prereq",
    });
  }
  void stateDb;
  const { counts } = report;
  return {
    known: {
      settledTotal: counts.settledTotal,
      activeDenominator: counts.activeDenominator,
      explicitCount: counts.settledExplicit,
      derivedCount: counts.settledDerived,
      delegatedCount: counts.settledDelegated,
      defaultedCount: counts.settledDefaulted,
      observedCount: counts.settledObserved,
      deferredCount: counts.deferred,
      openMustAsk: counts.openMustAsk,
      openStandard: counts.openStandard,
      partial: counts.partial,
      missing: counts.missing,
      conflict: counts.conflict,
      pendingVerification: counts.pendingVerification,
      blockingCount: counts.blockingCount,
    },
    canStart: {
      ready: report.isReadyToPlan && counts.activeDenominator > 0,
      disposition: report.disposition,
      headline: report.headline,
      blockers,
    },
  };
}

export function emptySnapshotSection(): DiscoverySnapshotSection {
  return {
    phase: "discovering",
    readiness: {
      known: {
        settledTotal: 0,
        activeDenominator: 0,
        explicitCount: 0,
        derivedCount: 0,
        delegatedCount: 0,
        defaultedCount: 0,
        observedCount: 0,
        deferredCount: 0,
        openMustAsk: 0,
        openStandard: 0,
        partial: 0,
        missing: 0,
        conflict: 0,
        pendingVerification: 0,
        blockingCount: 0,
      },
      canStart: {
        ready: false,
        disposition: "awaiting_definition",
        headline: "Awaiting project definition",
        blockers: [],
      },
    },
    currentCard: null,
    chosenForYou: [],
    autopilotState: { ...DEFAULT_AUTOPILOT_STATE },
    openingReview: null,
    historySummary: {
      turnCount: 0,
      lastUpdatedAt: null,
      settledCriteria: [],
      deferredCriteria: [],
    },
  };
}

interface DelegatedContradictionRule {
  readonly criterionId: string;
  readonly expectedDelegatedPattern: RegExp;
  readonly contradictingPattern: RegExp;
  readonly negationPattern?: RegExp;
  readonly conflictReason: string;
}

export const DELEGATED_CONTRADICTION_RULES: readonly DelegatedContradictionRule[] = [
  {
    criterionId: "actors.roles",
    expectedDelegatedPattern: /single_role|single_user|no login wall|same view/i,
    contradictingPattern:
      /\b(signups?|sign[\s-]?ups?|login|accounts?|multi[\s-]?user|admin|roles?|permissions?|auth(?:entication|orization)?)\b/i,
    negationPattern:
      /\b(no login|no signup|no sign[\s-]?up|no accounts?|without login|single shared user)\b/i,
    conflictReason:
      "Your message mentions accounts, signups, or roles, which conflicts with the single-role (no login wall) default.",
  },
  {
    criterionId: "deploy.target",
    expectedDelegatedPattern: /local_browser|local browser/i,
    contradictingPattern:
      /\b(hosted|cloud|vercel|netlify|heroku|render|fly\.io|public url|custom domain|production server|aws|gcp|azure)\b/i,
    negationPattern: /\b(local[\s-]?(?:only|browser)|no cloud|no hosting)\b/i,
    conflictReason:
      "Your message mentions hosted or cloud deployment, which conflicts with the local-browser default.",
  },
  {
    criterionId: "constraints.deadline_budget",
    expectedDelegatedPattern: /local_only|free and local/i,
    contradictingPattern:
      /\b(stripe|openai|anthropic|sendgrid|twilio|cloudinary|s3|paid api|third[\s-]?party api|external service|managed service)\b/i,
    negationPattern: /\b(no paid|free only|local only|no external)\b/i,
    conflictReason:
      "Your message mentions external or paid services, which conflicts with the free/local-only default.",
  },
  {
    criterionId: "constraints.stack_preferences",
    expectedDelegatedPattern: /sqlite|browser storage/i,
    contradictingPattern:
      /\b(postgres|postgresql|supabase|firebase|mysql|mongodb|redis|express|fastapi|django)\b/i,
    negationPattern: /\b(no backend|no postgres|local sqlite)\b/i,
    conflictReason:
      "Your message specifies another stack or database, which conflicts with the local SQLite default.",
  },
];
