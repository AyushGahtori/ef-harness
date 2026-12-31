import { z } from "zod";
import { CrewPresetSchema, normalizeCrewPreset } from "../vocabularies/runtime.js";
import {
  SNAPSHOT_SECTION_MAX_BYTES,
  createJsonValueSchema,
  idSchema,
  nonNegativeIntSchema,
  noteSchema,
  pathSchema,
  shortTextSchema,
} from "./bounds.js";

/** RPC parameter schema for `plan.get`. */
export const PlanGetParamsSchema = z
  .object({
    project: idSchema.optional(),
    workItemId: idSchema.optional(),
  })
  .strict();
export type PlanGetParams = z.infer<typeof PlanGetParamsSchema>;

/** RPC parameter schema for `plan.retry`. */
export const PlanRetryParamsSchema = z
  .object({
    project: idSchema.optional(),
    workItemId: idSchema.optional(),
    wait: z.boolean().optional(),
  })
  .strict();
export type PlanRetryParams = z.infer<typeof PlanRetryParamsSchema>;

/** RPC parameter schema for `plan.approveStart`. */
export const PlanApproveStartParamsSchema = z
  .object({
    project: idSchema.optional(),
    workItemId: idSchema.optional(),
    planId: idSchema.optional(),
    planEpoch: nonNegativeIntSchema.optional(),
    // Accepts planner/lower-case aliases (`balanced`, `budget`, `thorough`, ...) and normalizes them
    // to canonical `CREW_PRESETS` values, so a plan preview's own preset label can be sent straight back.
    preset: z
      .preprocess(
        (value) => (typeof value === "string" ? (normalizeCrewPreset(value) ?? value) : value),
        CrewPresetSchema,
      )
      .optional(),
    explicitStartBuildClick: z.boolean().default(true),
  })
  .strict();
export type PlanApproveStartParams = z.infer<typeof PlanApproveStartParamsSchema>;

/** RPC parameter schema for `build.resume`. */
export const BuildResumeParamsSchema = z
  .object({
    project: idSchema.optional(),
    workItemId: idSchema.optional(),
    action: z.enum(["Resume", "Stay Paused", "Review changes first"]).default("Resume"),
    resolvedActionIds: z.array(idSchema).max(64).optional(),
  })
  .strict();
export type BuildResumeParams = z.infer<typeof BuildResumeParamsSchema>;

/** RPC parameter schema for `connections.runtimeProbe`. */
export const ConnectionsRuntimeProbeParamsSchema = z
  .object({
    project: idSchema.optional(),
    binaryPath: pathSchema.optional(),
    runtime: z.enum(["opencode"]).optional(),
  })
  .strict();
export type ConnectionsRuntimeProbeParams = z.infer<typeof ConnectionsRuntimeProbeParamsSchema>;

export const PlanFeatureSummarySchema = z
  .object({
    id: idSchema,
    title: shortTextSchema,
    dependsOn: z.array(idSchema),
  })
  .strict();
export type PlanFeatureSummary = z.infer<typeof PlanFeatureSummarySchema>;

export const PlanTaskSummarySchema = z
  .object({
    taskId: idSchema,
    featureId: idSchema,
    title: shortTextSchema,
    band: z.enum(["phase0", "wave1"]),
    level: shortTextSchema,
    writeScope: z.array(pathSchema),
    dependsOn: z.array(idSchema),
    implementsRequirementIds: z.array(idSchema),
    sliceSha256: shortTextSchema,
  })
  .strict();
export type PlanTaskSummary = z.infer<typeof PlanTaskSummarySchema>;

/** Snapshot section for `sections.plan`. */
export const PlanSnapshotSectionSchema = z
  .object({
    status: z.enum(["idle", "running", "ready", "reopen_discovery", "rejected"]),
    planId: idSchema.nullable(),
    workItemId: idSchema.nullable(),
    projectKind: shortTextSchema.nullable(),
    approved: z.boolean(),
    approvedAt: nonNegativeIntSchema.nullable(),
    stage: shortTextSchema,
    features: z.array(PlanFeatureSummarySchema),
    tasks: z.array(PlanTaskSummarySchema),
    traceabilityPassed: z.boolean().nullable(),
    exportedFiles: z.array(pathSchema),
    error: noteSchema.nullable(),
    updatedAt: nonNegativeIntSchema.nullable(),
    failurePacketPath: pathSchema.nullable().optional(),
    /** Set only when planning stopped on warnings the owner may accept. */
    acceptWarnings: z.array(noteSchema).optional(),
  })
  .strict();
export type PlanSnapshotSection = z.infer<typeof PlanSnapshotSectionSchema>;

/** What the product plan decided, for a person to correct before the build. */
export const PlanProductSummarySchema = z
  .object({
    version1: z.array(noteSchema).max(60),
    later: z.array(z.object({ title: noteSchema, reason: noteSchema }).strict()).max(60),
    assumptions: z.array(z.object({ text: noteSchema, ifWrong: noteSchema }).strict()).max(60),
    /** What the checks still found wrong in the plan. */
    openPoints: z.array(noteSchema).max(60),
    /** After a change: what is new, changed, taken out and what stays. */
    changes: z.array(noteSchema).max(10).optional(),
  })
  .strict();
export type PlanProductSummary = z.infer<typeof PlanProductSummarySchema>;

/** Snapshot section for `sections.planPreview`. */
export const PlanPreviewSnapshotSectionSchema = z
  .object({
    available: z.boolean(),
    approved: z.boolean(),
    waitingForExplicitStart: z.boolean(),
    isFirstBuild: z.boolean(),
    message: noteSchema,
    preset: shortTextSchema.nullable(),
    peakWorkers: nonNegativeIntSchema.nullable(),
    plannedCostLabel: shortTextSchema.nullable(),
    projectedCostLabel: shortTextSchema.nullable().optional(),
    wallClockLabel: shortTextSchema.nullable(),
    criticalPathMinutes: nonNegativeIntSchema.nullable(),
    sequentialMinutes: nonNegativeIntSchema.nullable(),
    parallelSpeedupFactor: z.number().nonnegative().nullable(),
    paperworkCapPercent: nonNegativeIntSchema.nullable(),
    estimatedCrewCounts: z.record(shortTextSchema, nonNegativeIntSchema),
    taskCount: nonNegativeIntSchema,
    estimatedCostMicroUsd: shortTextSchema,
    preview: createJsonValueSchema(SNAPSHOT_SECTION_MAX_BYTES).nullable().optional(),
    product: PlanProductSummarySchema.optional(),
    /** What the walk-throughs of the plan still found, or that one did not run. */
    reviewNotes: z.array(noteSchema).max(60).optional(),
  })
  .strict();
export type PlanPreviewSnapshotSection = z.infer<typeof PlanPreviewSnapshotSectionSchema>;

export const RuntimeProbeSummarySchema = z
  .object({
    installed: z.boolean(),
    version: shortTextSchema.nullable(),
    supportsAcp: z.boolean(),
    trust: z.enum(["conformance_verified", "disabled"]),
    status: z.enum(["ready", "missing", "version_too_old", "non_compliant"]),
    compliant: z.boolean(),
    gateReason: z.enum(["ok", "missing", "below_minimum", "unknown_runtime"]),
    message: noteSchema,
  })
  .strict();
export type RuntimeProbeSummary = z.infer<typeof RuntimeProbeSummarySchema>;

export const RuntimeAuthSummarySchema = z
  .object({
    signedIn: z.boolean(),
    provider: shortTextSchema.nullable(),
    source: z.enum(["injected", "none"]),
  })
  .strict();
export type RuntimeAuthSummary = z.infer<typeof RuntimeAuthSummarySchema>;

export const RuntimeSessionSummarySchema = z
  .object({
    sessionId: idSchema,
    taskId: idSchema,
    attemptId: idSchema,
    mode: z.enum(["wrapped", "stripped"]),
    status: shortTextSchema,
    pid: nonNegativeIntSchema,
  })
  .strict();
export type RuntimeSessionSummary = z.infer<typeof RuntimeSessionSummarySchema>;

/** Snapshot section for `sections.runtime`. */
export const RuntimeSnapshotSectionSchema = z
  .object({
    // Every runtime the backend can pick. Reporting a foreign tool as "worker-loop" told people EF was coding itself.
    activeRuntime: z.enum(["opencode", "codex", "copilot", "cursor", "claude-code", "gemini", "antigravity", "worker-loop", "none"]),
    fallbackActive: z.boolean(),
    fallbackNotice: noteSchema.nullable(),
    binaryPath: pathSchema.nullable(),
    probe: RuntimeProbeSummarySchema.nullable(),
    auth: RuntimeAuthSummarySchema.nullable(),
    activeSessions: z.array(RuntimeSessionSummarySchema),
    paused: z.boolean(),
    stopped: z.boolean(),
    lastProbedAt: nonNegativeIntSchema.nullable(),
  })
  .strict();
export type RuntimeSnapshotSection = z.infer<typeof RuntimeSnapshotSectionSchema>;

export const SteeringHoldSummarySchema = z
  .object({
    taskId: idSchema,
    reason: shortTextSchema,
    source: shortTextSchema,
    summary: noteSchema,
  })
  .strict();
export type SteeringHoldSummary = z.infer<typeof SteeringHoldSummarySchema>;

export const SteeringRouteSummarySchema = z
  .object({
    messageId: idSchema,
    msgSeq: nonNegativeIntSchema,
    text: noteSchema,
    status: shortTextSchema,
    fastPath: z.boolean(),
    intents: z.array(shortTextSchema),
    targetIds: z.array(idSchema),
    reply: noteSchema.nullable(),
    createdAt: nonNegativeIntSchema,
  })
  .strict();
export type SteeringRouteSummary = z.infer<typeof SteeringRouteSummarySchema>;

/** Snapshot section for `sections.steering`. */
export const SteeringSnapshotSectionSchema = z
  .object({
    activeHolds: z.array(SteeringHoldSummarySchema),
    pendingClarifications: z.array(createJsonValueSchema(65_536)),
    recentRoutes: z.array(SteeringRouteSummarySchema),
    pausedBySteering: z.boolean(),
    stoppedBySteering: z.boolean(),
    /** Where the build stands, in plain words. Absent before there is one. */
    statusLine: z.string().max(1_000).optional(),
  })
  .strict();
export type SteeringSnapshotSection = z.infer<typeof SteeringSnapshotSectionSchema>;

/** Snapshot section for `sections.welcomeBack`. */
export const WelcomeBackSnapshotSectionSchema = z
  .object({
    showWelcome: z.boolean(),
    blockedUntilResume: z.boolean(),
    gatePhase: z.enum(["OPEN", "REENTRY_AWAITING_RESUME", "REVIEWING_DRIFT", "STAY_PAUSED", "RESUMED"]),
    projectName: shortTextSchema,
    lastActiveLabel: shortTextSchema,
    whereWeLeftOff: z.array(noteSchema),
    whatChanged: z.array(noteSchema),
    readyLines: z.array(noteSchema),
    folderMissing: z.boolean(),
    interruptedTaskIds: z.array(idSchema),
    activeBuildWork: z.boolean(),
    resumedAt: nonNegativeIntSchema.nullable(),
  })
  .strict();
export type WelcomeBackSnapshotSection = z.infer<typeof WelcomeBackSnapshotSectionSchema>;
