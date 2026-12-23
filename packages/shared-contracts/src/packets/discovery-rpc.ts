import { z } from "zod";
import { OpeningRubricIdSchema } from "../prompts/common.js";
import {
  idSchema,
  nonNegativeIntSchema,
  noteSchema,
  pathSchema,
  shortTextSchema,
} from "./bounds.js";

/** RPC parameter schema for `project.open` against a workspace directory. */
export const ProjectOpenParamsSchema = z
  .object({
    workspaceDir: pathSchema.refine((value) => value.trim().length > 0, {
      message: "workspaceDir must not be empty",
    }),
  })
  .strict();
export type ProjectOpenParams = z.infer<typeof ProjectOpenParamsSchema>;

/** RPC parameter schema for `project.create`. */
export const ProjectCreateParamsSchema = z
  .object({
    workspaceDir: pathSchema.refine((value) => value.trim().length > 0, {
      message: "workspaceDir must not be empty",
    }),
    title: shortTextSchema.refine((value) => value.trim().length > 0, {
      message: "title must not be empty",
    }),
    workItemId: idSchema.optional(),
    separate: z.boolean().optional(),
    inPlace: z.boolean().optional(),
  })
  .strict();
export type ProjectCreateParams = z.infer<typeof ProjectCreateParamsSchema>;

/** Bounded file or image attachment payload ingested into CAS by `@ef-harness/intake`. */
export const IntakeAttachmentSchema = z
  .object({
    fileName: shortTextSchema.refine((value) => value.trim().length > 0, {
      message: "fileName must not be empty",
    }),
    mimeType: shortTextSchema.optional(),
    base64Data: z.string().min(1).max(10_000_000),
  })
  .strict();
export type IntakeAttachment = z.infer<typeof IntakeAttachmentSchema>;

/** RPC parameter schema for `discovery.answer`. */
export const DiscoveryAnswerParamsSchema = z
  .object({
    workItemId: idSchema.optional(),
    /** The chat thread (OpenCode session) answering. Scopes the transcript the answer's model reads and labels the turn. */
    threadId: idSchema.optional(),
    questionId: idSchema,
    optionsVersion: nonNegativeIntSchema.optional(),
    selectedOptionIds: z.array(idSchema).max(32).optional(),
    freeText: noteSchema.optional(),
    attachments: z.array(IntakeAttachmentSchema).max(10).optional(),
  })
  .strict()
  .refine(
    (value) =>
      (value.selectedOptionIds !== undefined && value.selectedOptionIds.length > 0) ||
      (typeof value.freeText === "string" && value.freeText.trim().length > 0) ||
      (value.attachments !== undefined && value.attachments.length > 0),
    { message: "selectedOptionIds, non-empty freeText, or attachments is required" },
  );
export type DiscoveryAnswerParams = z.infer<typeof DiscoveryAnswerParamsSchema>;

/** RPC parameter schema for `discovery.acceptRecommended`. */
export const DiscoveryAcceptRecommendedParamsSchema = z
  .object({
    workItemId: idSchema.optional(),
    /** The chat thread asking. Scopes the transcript the must-ask floor reads. */
    threadId: idSchema.optional(),
    batchId: idSchema.optional(),
    scope: z.enum(["batch", "open"]).optional(),
    includeMustAsk: z.boolean().optional(),
  })
  .strict();
export type DiscoveryAcceptRecommendedParams = z.infer<typeof DiscoveryAcceptRecommendedParamsSchema>;

/** RPC parameter schema for `discovery.autopilot`. */
export const DiscoveryAutopilotParamsSchema = z
  .object({
    workItemId: idSchema.optional(),
    threadId: idSchema.optional(),
    enabled: z.boolean().optional(),
    cancelAfter: nonNegativeIntSchema.optional(),
  })
  .strict();
export type DiscoveryAutopilotParams = z.infer<typeof DiscoveryAutopilotParamsSchema>;

/** RPC parameter schema for `discovery.skipOrDefer`. */
export const DiscoverySkipOrDeferParamsSchema = z
  .object({
    workItemId: idSchema.optional(),
    threadId: idSchema.optional(),
    questionId: idSchema,
    reason: shortTextSchema.optional(),
    revisitWave: shortTextSchema.optional(),
  })
  .strict();
export type DiscoverySkipOrDeferParams = z.infer<typeof DiscoverySkipOrDeferParamsSchema>;

/** RPC parameter schema for `discovery.rephrase`. */
export const DiscoveryRephraseParamsSchema = z
  .object({
    workItemId: idSchema.optional(),
    questionId: idSchema,
  })
  .strict();
export type DiscoveryRephraseParams = z.infer<typeof DiscoveryRephraseParamsSchema>;

export const DiscoveryQuestionOptionSchema = z
  .object({
    id: idSchema,
    label: shortTextSchema,
    recommended: z.boolean(),
  })
  .strict();
export type DiscoveryQuestionOption = z.infer<typeof DiscoveryQuestionOptionSchema>;

export const DiscoveryQuestionItemSchema = z
  .object({
    decisionId: idSchema,
    questionId: idSchema,
    criterionId: idSchema,
    text: noteSchema,
    whyAsking: shortTextSchema.nullable(),
    status: shortTextSchema,
    options: z.array(DiscoveryQuestionOptionSchema),
    optionsVersion: nonNegativeIntSchema,
    rephrased: z.boolean().optional(),
    offerDefaultOrDefer: z.boolean().optional(),
    mustAsk: z.boolean().optional(),
  })
  .strict();
export type DiscoveryQuestionItem = z.infer<typeof DiscoveryQuestionItemSchema>;

export const DiscoveryQuestionCardSchema = z
  .object({
    batchId: idSchema,
    cursor: nonNegativeIntSchema,
    status: z.enum(["open", "answered", "superseded"]),
    questions: z.array(DiscoveryQuestionItemSchema),
  })
  .strict();
export type DiscoveryQuestionCard = z.infer<typeof DiscoveryQuestionCardSchema>;

export const DiscoveryReadinessKnownSchema = z
  .object({
    settledTotal: nonNegativeIntSchema,
    activeDenominator: nonNegativeIntSchema,
    explicitCount: nonNegativeIntSchema,
    derivedCount: nonNegativeIntSchema,
    delegatedCount: nonNegativeIntSchema,
    defaultedCount: nonNegativeIntSchema,
    observedCount: nonNegativeIntSchema,
    deferredCount: nonNegativeIntSchema,
    openMustAsk: nonNegativeIntSchema,
    openStandard: nonNegativeIntSchema,
    partial: nonNegativeIntSchema,
    missing: nonNegativeIntSchema,
    conflict: nonNegativeIntSchema,
    pendingVerification: nonNegativeIntSchema,
    blockingCount: nonNegativeIntSchema,
  })
  .strict();
export type DiscoveryReadinessKnown = z.infer<typeof DiscoveryReadinessKnownSchema>;

export const DiscoveryReadinessBlockerSchema = z
  .object({
    decisionId: idSchema,
    criterionId: idSchema,
    label: shortTextSchema,
    kind: z.enum([
      "conflict",
      "must_ask",
      "open_standard",
      "pending_verification",
      "partial",
      "missing",
      "prereq",
    ]),
  })
  .strict();
export type DiscoveryReadinessBlocker = z.infer<typeof DiscoveryReadinessBlockerSchema>;

export const DiscoveryReadinessCanStartSchema = z
  .object({
    ready: z.boolean(),
    disposition: z.enum(["active", "not_applicable", "awaiting_definition"]),
    headline: shortTextSchema,
    blockers: z.array(DiscoveryReadinessBlockerSchema),
  })
  .strict();
export type DiscoveryReadinessCanStart = z.infer<typeof DiscoveryReadinessCanStartSchema>;

export const DiscoveryReadinessSchema = z
  .object({
    known: DiscoveryReadinessKnownSchema,
    canStart: DiscoveryReadinessCanStartSchema,
  })
  .strict();
export type DiscoveryReadiness = z.infer<typeof DiscoveryReadinessSchema>;

export const ChosenForYouEntrySchema = z
  .object({
    criterionId: idSchema,
    criterionLabel: shortTextSchema,
    decisionId: idSchema,
    basis: z.enum(["delegated", "defaulted"]),
    value: shortTextSchema,
    rationale: noteSchema,
    limits: z.array(shortTextSchema).optional(),
  })
  .strict();
export type ChosenForYouEntry = z.infer<typeof ChosenForYouEntrySchema>;

export const AutopilotStateSchema = z
  .object({
    enabled: z.boolean(),
    halted: z.boolean(),
    haltReason: z.string().nullable(),
    haltCriterionId: z.string().nullable(),
    badge: z.string().nullable(),
    settledCriterionIds: z.array(idSchema),
    remainingBlockers: z.array(idSchema),
    reachedReadinessGate: z.boolean(),
  })
  .strict();
export type AutopilotState = z.infer<typeof AutopilotStateSchema>;

export const OpeningReviewSnapshotSchema = z
  .object({
    rubricsCovered: z.array(OpeningRubricIdSchema),
    rubricsOpen: z.array(OpeningRubricIdSchema),
    followUp: z
      .object({
        rubricId: OpeningRubricIdSchema,
        prompt: noteSchema,
      })
      .strict()
      .nullable(),
    creditsCount: nonNegativeIntSchema,
    rejectedClaimsCount: nonNegativeIntSchema,
  })
  .strict();
export type OpeningReviewSnapshot = z.infer<typeof OpeningReviewSnapshotSchema>;

export const DiscoveryHistorySummarySchema = z
  .object({
    turnCount: nonNegativeIntSchema,
    lastUpdatedAt: nonNegativeIntSchema.nullable(),
    settledCriteria: z.array(idSchema),
    deferredCriteria: z.array(idSchema),
  })
  .strict();
export type DiscoveryHistorySummary = z.infer<typeof DiscoveryHistorySummarySchema>;

/** An answer read out of the owner's long text or documents. Changed like any other, by `discovery.answer`. */
export const TakenFromTextEntrySchema = z
  .object({
    criterionId: idSchema,
    criterionLabel: shortTextSchema,
    decisionId: idSchema,
    value: shortTextSchema,
    from: shortTextSchema,
    quote: noteSchema,
  })
  .strict();
export type TakenFromTextEntry = z.infer<typeof TakenFromTextEntrySchema>;

/** A change asked for while planning: waiting until a finished plan has it. */
export const PlanChangeEntrySchema = z
  .object({
    id: idSchema,
    text: noteSchema,
    state: z.enum(["waiting", "used"]),
  })
  .strict();

/** Snapshot section for `sections.discovery`. */
export const DiscoverySnapshotSectionSchema = z
  .object({
    phase: shortTextSchema,
    readiness: DiscoveryReadinessSchema,
    currentCard: DiscoveryQuestionCardSchema.nullable(),
    chosenForYou: z.array(ChosenForYouEntrySchema),
    takenFromText: z.array(TakenFromTextEntrySchema).optional(),
    planChanges: z.array(PlanChangeEntrySchema).optional(),
    /** The owner asked for a plan and no code, and has not started a build. */
    planOnly: z.boolean().optional(),
    autopilotState: AutopilotStateSchema,
    openingReview: OpeningReviewSnapshotSchema.nullable(),
    historySummary: DiscoveryHistorySummarySchema,
  })
  .strict();
export type DiscoverySnapshotSection = z.infer<typeof DiscoverySnapshotSectionSchema>;

/** Snapshot section for `sections.project`. */
export const ProjectSnapshotInfoSchema = z
  .object({
    projectId: idSchema,
    workItemId: idSchema,
    workspaceDir: pathSchema,
    title: shortTextSchema,
    phase: shortTextSchema,
    stateDbPath: pathSchema.optional(),
    turnCount: nonNegativeIntSchema.optional(),
    hasActiveCard: z.boolean().optional(),
    /** The folder was deleted or moved after the project was made. */
    folderMissing: z.boolean().optional(),
  })
  .strict();
export type ProjectSnapshotInfo = z.infer<typeof ProjectSnapshotInfoSchema>;

/**
 * Every harnessd role that takes a model (the EF settings page assigns one per role). This is the single list:
 * the daemon's model gateway, the role-model settings store and the role schema below all read it.
 */
export const GATEWAY_ROLES = [
  "discoveryPrimary",
  "discoveryStrongerReviewer",
  "planner",
  "worker",
  "architect",
  "featurePlanner",
  "taskAuthor",
  "narrativeWriter",
] as const;

export type GatewayRole = (typeof GATEWAY_ROLES)[number];

type GatewayRoleModelsShape = {
  readonly [R in GatewayRole]: z.ZodOptional<typeof shortTextSchema>;
};

/**
 * A role left out uses the provider's default model, so every key is optional. Unknown keys are refused
 * (`.strict()`), which catches typos. A payload from an older app version carrying only the original four
 * roles still parses.
 */
export const GatewayRoleModelsSchema = z
  .object(
    Object.fromEntries(GATEWAY_ROLES.map((role) => [role, shortTextSchema.optional()])) as GatewayRoleModelsShape,
  )
  .strict();
export type GatewayRoleModels = z.infer<typeof GatewayRoleModelsSchema>;

/** Snapshot section for `sections.models`. */
export const ModelRoutingSnapshotSectionSchema = z
  .object({
    activeProvider: z.string().nullable(),
    configured: z.boolean(),
    roles: GatewayRoleModelsSchema,
    spentMicroUsd: nonNegativeIntSchema,
    reservedMicroUsd: nonNegativeIntSchema,
    capMicroUsd: nonNegativeIntSchema,
    /** Roles the person routed to a chosen backend in Connections; that model is used instead of `roles[role]`. */
    routes: z
      .record(z.string().max(64), z.object({ kind: z.string().max(16), id: z.string().max(64), model: z.string().max(200) }).strict())
      .optional(),
  })
  .strict();
export type ModelRoutingSnapshotSection = z.infer<typeof ModelRoutingSnapshotSectionSchema>;
