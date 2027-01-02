import { z } from "zod";
import { backupWithCode } from "../durable/code-record.js";
import { noteBuildEvent, claimBuildEnd, holdBuildEnd, settleBuildEnd } from "../execution/build-end-record.js";
import { leaveOutList, leaveOutTask, retryTask, waitingState } from "../execution/held-tasks.js";
import { BUILD_CREW_SETTING, buildCrewFrom, parseBuildCrew, readBuildCrew } from "../execution/build-crew.js";
import { answerQuestion, ownerQuestions } from "../pipeline/owner-answers.js";
import { META_PACKAGE_INSTALL } from "../execution/project-setup.js";
import { parsePermissionAnswer, type PermissionAnswerParams } from "../execution/permission-relay.js";
import crypto from "node:crypto";
import dns from "node:dns";
import { readAttemptDiff } from "./attempt-diff.js";
import { fitSectionsToBudget } from "./snapshot-frame-fit.js";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { resolveOwnProcessStartTime, resolveProjectPaths, seedProcessIdentity, type ProjectStateDb, type SqlValue, type TelemetryDb } from "@ef-harness/db";
import { FeatureUndoEngine } from "@ef-harness/integrator";
import { broker as portabilityBroker } from "@ef-harness/portability";
import {
  BuildResumeParamsSchema,
  ChatSendParamsSchema,
  IntakeAttachmentSchema,
  ConnectionsRuntimeProbeParamsSchema,
  ConnectionsSaveKeyParamsSchema,
  ConnectionsUsageParamsSchema,
  DiscoveryAcceptRecommendedParamsSchema,
  DiscoveryAnswerParamsSchema,
  DiscoveryAutopilotParamsSchema,
  DiscoveryRephraseParamsSchema,
  DiscoverySkipOrDeferParamsSchema,
  PlanApproveStartParamsSchema,
  PlanGetParamsSchema,
  PlanRetryParamsSchema,
  ProjectCreateParamsSchema,
  ProjectOpenParamsSchema,
  type UsageReceiptInput,
} from "@ef-harness/shared-contracts";
import { ZodError } from "zod";
import { FlightRecorder } from "../diagnostics/flight-recorder.js";
import { inspectPlace, setUpGit } from "../project/workspace-inspect.js";
import { execGit } from "@ef-harness/git-engine";
import { createGitSectionReader } from "./git-section.js";
import { classifyWorkspace } from "../project/workspace-choice.js";
import { asksPlanOnly, isPlanOnly, META_PLAN_ONLY, PLAN_ONLY_NOTED, saysOnlyPlanOnly } from "../discovery/plan-only.js";
import { answerDocumentOffer, documentQuestionForCards, documentQuestionOpen, findUserDocuments, offerUserDocuments } from "../discovery/user-documents.js";
import { frontDesk, isExistingUnplanned, takeRoute, type FrontDeskDeps } from "../chat/front-desk.js";
import { META_EXISTING_CODE_SUMMARY, META_USER_DOCUMENTS, recordExistingCodeChoice } from "../discovery/discovery-existing-code.js";
import { isPlanningResumeText } from "@ef-harness/discovery";
import { readPersistedPlan } from "../pipeline/pipeline-plan-snapshot.js";
import { chatPromptMessages, statusNote, parseResumeWithChange, resumeLead } from "../resume/resume-reply.js";
import { GREETING, greetingReply, triageMessage, type TriageInput } from "../chat/intake-triage.js";
import { ResumeController, type ConnectivityStatus } from "../resume/resume-controller.js";
import { readConnectionRouting } from "../connections/routing-settings.js";
import type { ResumeStage } from "../resume/checkpoint-store.js";
import { dispatchLiveActivity, LiveActivityBuffer, type LiveActivityEvent } from "../diagnostics/live-activity.js";
import { openResourceTelemetry, type ResourceTelemetryFeed } from "../diagnostics/live-telemetry.js";
import {
  BINARY_CHUNK_BYTES,
  CURRENT_PROTOCOL,
  INITIAL_STREAM_CREDITS,
  JSON_IPC_MAX_BYTES,
  JSON_RPC_CHANNEL,
  MAX_CREDIT_GRANT,
  MAX_OUTSTANDING_CREDITS,
  M1_PROJECT_ID,
  RPC_AUTH_FAILED,
  RPC_INTERNAL_ERROR,
  RPC_INVALID_REQUEST,
  RPC_METHOD_NOT_FOUND,
  RPC_OP_CONFLICT,
  RPC_PROTOCOL_MISMATCH,
  RPC_SLOW_MS,
  SNAPSHOT_SECTION_MAX_BYTES,
  SUPPORTED_PROTOCOLS,
} from "./constants.js";
import {
  checkpointTruncate,
  openHarnessDatabases,
  type OpenDatabases,
  type SqlDb,
  type WalCheckpoint,
} from "./databases.js";
import { createDaemonLockExclusive, daemonLockHeld, readDaemonLock } from "./process-lock.js";
import { removeStaleReadyFile } from "./ready-file.js";
import { FrameCodec } from "./frame-codec.js";
import { DaemonAlreadyRunningError, FrameTooLargeError, PipeInUseError } from "./errors.js";
import {
  globalDatabasePath,
  lockFilePath,
  logFilePath,
  readyFilePath,
  sessionTokenPath,
  shutdownReceiptPath,
  stateDatabasePath,
} from "./paths.js";
import { startupTrace } from "./startup-trace.js";
import { generateSessionToken, timingSafeTokenEqual, writeSessionToken } from "./session-token.js";
import { explainCockpit } from "../cockpit/explain.js";
import { readBoardProjection } from "../cockpit/board-projection.js";
import { ACTIVITY_ITEM_EVENT, PATCH_SECTIONS, STATE_PATCH_EVENT, type PatchSection } from "@ef-harness/shared-contracts";
import { SectionPublisher, sectionsForEvent } from "./section-publisher.js";
import { assumptionsSection, auditProofSection, buildPatchSection, governorSection, META_LAST_CHANGE_FAILED, needsSection, projectSection, workSection, type SectionSources } from "./snapshot-sections.js";
import { readCombinationSnapshot } from "../rpc/combination-snapshot.js";
import { ActivityFeed } from "../diagnostics/activity-feed.js";
import {
  InspectorInboxError,
  fetchDiffRange,
  fetchLogChunk,
  fetchScreenshot,
  locateLineWindow,
  readResult,
  reconcileQuestion,
  runProbe,
  sliceForTask,
  storeSecret,
  type InspectorInboxContext,
} from "../cockpit/inspector-inbox.js";
import { recordHealthMetric } from "../cockpit/telemetry.js";
import { redactChatText, safeChatFailure, type ChatTransport } from "../chat/send-chat.js";
import { readSelectTarget, withSelectTarget } from "../chat/select-target.js";
import { DiscoveryController, type DiscoveryBusEvent } from "../discovery/discovery-controller.js";
import { chatNoReplyError, isNoReplyCause } from "../discovery/discovery-controller-support.js";
import { insertUsageReceipts, listConnections, loadUsageLedger, saveConnectionKey } from "../connections/usage-and-keys.js";
import { saveKeyFailure } from "../connections/save-key-failure.js";
import {
  cancelOAuthFlowRpc,
  getConnectionsCatalogRpc,
  getOAuthStatusRpc,
  launchCliInstallRpc,
  launchCliLoginRpc,
  probeAllSubscriptionClis,
  removeConnectionRpc,
  runCliSmokeTestRpc,
  runTargetSmokeTestRpc,
  setConnectionRoutingRpc,
  setGeminiOptInRpc,
  startBrowserOAuthRpc,
  toggleConnectionRpc,
} from "../connections/connections-hub-rpc.js";
import { sharedCliOutputLog } from "../connections/cli-output-log.js";
import { SUBSCRIPTION_CLI_IDS, type SubscriptionCliId } from "../connections/cli-command-catalog.js";
import { createModelGateway, defaultEffortForRole, GATEWAY_ROLES, type ModelGateway } from "../models/model-gateway.js";
import { settledDecisionsSnapshot } from "../discovery/settled-snapshot.js";
import { BuildCoordinator, type BuildRunOptions } from "../execution/build-coordinator.js";
import { projectDataDirOf } from "../execution/build-coordinator-support.js";
import { META_NETWORK_ALLOWED, networkBlockedBy, networkRefusal, openEnforcingSelector } from "../execution/host-sandbox.js";
import {
  SandboxTierDetector,
  type SandboxTierDetection,
  type TierAvailabilityProbe,
} from "@ef-harness/sandbox";
import type { HealedM1 } from "./startup-probe-job.js";
import { prestartStartupWorker, runStartupProbeJob, startupOpenCodeCommandRunner, startupSandboxProbe, type PrestartedWorker } from "./startup-probe-runner.js";
import { ApprovalGateStore } from "../pipeline/approval-gate.js";
import { PipelineOrchestrator } from "../pipeline/pipeline-orchestrator.js";
import { ProjectRuntimeManager, type ActiveProjectRuntime } from "../project/project-runtime.js";
import { SteeringHandler } from "../steering/steering-handler.js";
import { NO_PROJECT_CONTEXT, ProjectContextRegistry } from "../project/project-context-registry.js";
import { runInProject, scopedProjectId, scopedTo } from "../project/project-scope.js";
import { PROJECT_SUMMARY_TTL_MS, summarizeProjects, type CachedProjectSummary } from "../project/projects-summary.js";
import { openProjectFolder } from "../project/open-folder.js";
import { flushCheckpointWrites } from "../resume/checkpoint-store.js";
import { readRoleModels, writeRoleModels } from "../models/role-model-settings.js";
import {
  PLANNING_EFFORT_LEVELS,
  PLANNING_EFFORT_STAGES,
  readPlanningEffort,
  REPRESENTATIVE_ROLE,
  writePlanningEffort,
} from "../models/planning-effort-settings.js";
import { readWebLookUp, writeWebLookUp } from "../models/web-lookup-settings.js";
import { setVolatileTextSink } from "../models/prompt-layout.js";
import {
  allowancePctFromTelemetry,
  AllowanceReadingCache,
  BUDGET_CAP_SETTING,
  BUDGET_DAILY_CAP_SETTING,
  budgetStatusBody,
  parseBudgetCapRequest,
  readBudgetCap,
  readDailyCap,
} from "../models/budget-status.js";
import { HostBridge, type HostConnection } from "../host/host-bridge.js";
import { handleIntegratedMethod, handleLifecycleMethod } from "../server.js";
import { pipeRoundTrip } from "./pipe-probe.js";
import { quickChangeRunning, quickState, undoKept } from "../chat/quick-change.js";
import { logTail, saveBundle, selfCheck, type DiagnosticsContext } from "../diagnostics/diagnostics-rpc.js";
import { readCheckLog, readTaskDetail } from "../rpc/task-detail.js";
import { handleCombinationMethod, type CombinationDispatch, type CombinationRpcContext } from "../rpc/combination-handlers.js";
import { SwarmHub, artifactBytesOf, discoveryPurposeOf, handleSwarmMethod } from "../swarm/index.js";
import { openCanvasDaemonSession, type CanvasDaemonSession } from "../canvas/session.js";
import { createLivePreviewDaemonRunner, type LivePreviewDaemonRunner } from "../preview/index.js";
import { devTargetOf, ProjectDevServer } from "../preview/project-dev-server.js";
import { handleLandingMethod } from "../rpc/landing-rpc.js";
import { BrownfieldServiceHost } from "../brownfield/brownfield-service-host.js";
import { readBrownfieldXray } from "../brownfield/xray-service.js";
import { readDiscoveryControls, setDiscoveryStage, type DiscoveryControlsPort } from "../discovery/discovery-controls.js";
import { readDiscoveryQa } from "../discovery/discovery-qa.js";
import { scanExistingCodeFolder } from "../discovery/discovery-existing-code.js";
import { listUndoableFeatures, previewFeatureUndo, undoChoiceFor, undoOutcome, type UndoRpcPort, removedAlready } from "../rpc/undo-rpc.js";
import { claimOffer, readOfferKind } from "../rpc/offer-claims.js";
import { runHumanFixStart, runHumanFixStatus, unconnectedCleanVerifier, type HumanFixVerifier } from "../rpc/human-fix-rpc.js";

const HUMAN_FIX_NOT_READY = "Checking your own edits is not ready yet, so nothing was committed. Your files are as you left them.";
import { defaultShipGitPorts, shipReadiness, type ShipGitPorts } from "../rpc/ship-readiness.js";
import { ingestAttachmentsToCas } from "./m5-wiring.js";
import { runWorkspaceScan } from "./workspace-scan.js";
import { applyResumeOffset, deriveApprovals, parseResumeFrom, type ChatEnvelope, type ResumeFromOffset } from "../durable/chat-envelope.js";
import { DailyBackupHelper } from "../durable/daily-backup.js";
import { isNewerData, listReadableCopies, listRestorePoints, restoreOverNewerData, restorePoint } from "../durable/restore-point.js";
import { linksDelete, linksGet, linksPut } from "../durable/links-rpc.js";
import { dedupableOpId, isCounterStyleOpId, OpDeduper, requestHash } from "../durable/op-dedupe.js";
import { StartupRecovery, type ChatTurnReplay } from "../durable/recovery.js";
import { RunClaimStore, type RunClaim } from "../durable/run-claims.js";
import { writeBoot } from "../lifecycle/beacon.js";
import { fitMessage, MESSAGE_LIMIT } from "../chat/fit-message.js";
import { keepLongMessage, META_LONG_MESSAGES } from "../chat/long-message.js";
import { FULL_LIMITS, keepAttachedFiles, META_ATTACHED_FILES, META_ATTACHED_FILES_FULL } from "../chat/attached-files.js";
import { plainError, plainZodError } from "./plain-error.js";
import { looksLikeCodeQuestion, lookNote } from "../lanes/look.js";
import type { Classification } from "../chat/classify-message.js";
import { answersAskedChange, HOW_TO_START, asksOnly, onlyAcknowledges, planIsRevisable, planningNote, revisePlan, START_BUILD_WORDS } from "../chat/plan-revision.js";
import { noModelReason } from "../execution/model-ready.js";
import { BuildBlockedError, preflightBuild } from "../execution/build-preflight.js";
import { preflightPorts } from "../execution/build-coordinator.js";
import { ThinkingCheckpointer } from "../durable/thinking-checkpoint.js";
import { isM1View, sha256, SimulatedTask, type M1View } from "./task-run.js";

/** Copies a value without the named keys: the client gets the receipt, not the payload it was made from. */
function withoutKeys<T extends object, K extends keyof T>(value: T, keys: readonly K[]): Omit<T, K> {
  const copy: Partial<T> = { ...value };
  for (const key of keys) delete copy[key];
  return copy as Omit<T, K>;
}

/** How long the startup sandbox probe may run before every tier reads as timed out. The isolation stays the worktree either way. */
export const DEFAULT_SANDBOX_PROBE_TIMEOUT_MS = 10_000;
/** The longest a UI request (a snapshot, a build start) waits for the startup probes before it answers with what is stored. */
const STARTUP_PROBE_WAIT_MS = 2_000;

export interface HarnessdOptions {
  readonly profileDir: string;
  readonly pipePath: string;
  readonly daemonVersion: string;
  /**
   * Overrides the tier label the simulated task reports. Unset, the label follows the startup detection (the hardening
   * tier, or "worktree" when none is available). Detection always runs; this only changes what the simulated task shows.
   */
  readonly sandboxTier?: string;
  /** Probes the A/B/C/D tiers. Unset, the host probe is used. Tests inject a fake here. */
  readonly sandboxProbe?: TierAvailabilityProbe;
  readonly sandboxProbeTimeoutMs?: number;
  /** Awaited after the pipe answers hello and before the databases are served. Tests inject a slow open here. */
  readonly beforeDatabasesServed?: () => Promise<void>;
  readonly idleMs: number;
  /** Idle wait before the first authenticated client connects. Unset, it is idleMs. A pre-started daemon sets it so it waits for its window. */
  readonly initialIdleMs?: number;
  readonly handshakeMs: number;
  readonly simTask: boolean;
  readonly simStepMs: number;
  readonly diffNote: string;
  readonly largeDiffBytes: number;
  readonly modelGateway?: ModelGateway;
  /** The clean verifier for `humanFix.start`. Until one is connected, the unconnected verifier checks nothing and says so. */
  readonly humanFixVerifier?: HumanFixVerifier;
  readonly transport?: ChatTransport;
  readonly defaultProjectsRoot?: string;
  readonly openCodeBinaryPath?: string;
  readonly probeOnStartup?: boolean;
  readonly autoTriggerPipeline?: boolean;
  readonly buildRunOptions?: BuildRunOptions;
  readonly globalDailySpendCapMicroUsd?: number;
  readonly idleContextEvictMs?: number;
  /**
   * Invoked after an idle shutdown finishes. The harnessd process passes `process.exit`;
   * in-process tests leave it unset so a idle timer cannot kill the runner.
   */
  readonly exitProcess?: (code: number) => void;
}

export interface ShutdownReceipt {
  readonly reason: string;
  readonly wal: { readonly global: WalCheckpoint; readonly state: WalCheckpoint };
  readonly readersClosed: number;
  readonly parked: boolean;
  readonly closed: readonly string[];
}

interface StoredEvent {
  readonly seq: number;
  readonly id: string;
  readonly type: string;
  readonly payload: M1View | Record<string, unknown>;
  readonly ephemeral?: boolean;
  /** The EF project the event belongs to, or null for daemon-wide events. */
  readonly projectId?: string | null;
}

interface StreamState {
  readonly id: number;
  readonly data: Uint8Array;
  offset: number;
  credits: number;
  readonly sha256: string;
  ended: boolean;
}

interface Conn {
  readonly socket: net.Socket;
  readonly codec: FrameCodec;
  authed: boolean;
  handshake: ReturnType<typeof setTimeout> | null;
  readonly control: Buffer[];
  readonly binary: Buffer[];
  pumping: boolean;
  subscribed: boolean;
  capturing: boolean;
  readonly buffered: StoredEvent[];
  readonly streams: Map<number, StreamState>;
  dead: boolean;
  readonly hostConn: HostConnection;
  /** `events.subscribe {projectIds}`: only these projects' events (daemon-wide events always pass). Null = all. */
  projectFilter: ReadonlySet<string> | null;
}

/**
 * Planned `events.batch` chunks stay under this size. Measured as the UTF-8 length of the JSON-RPC
 * notification, accumulated from each event's `JSON.stringify` size before any chunk is encoded.
 */
export const EVENT_BATCH_MAX_BYTES = 1024 * 1024;

/**
 * Reconnect catch-up keeps this many newest events per project, plus one `events.resync` marker when
 * anything older is left out. The 2,294-event / 4.36 MB batch averaged ~1.9 KB per event, so 200 events
 * is about 380 KB: under {@link EVENT_BATCH_MAX_BYTES} for a normal event, with room if a few are larger.
 */
export const CATCHUP_REPLAY_MAX_EVENTS = 200;

/** Resync marker inside an `events.batch` envelope. Same row shape as every other stored event. */
export const EVENTS_RESYNC_TYPE = "events.resync";

export interface BatchEvent {
  readonly seq: number;
  readonly id: string;
  readonly type: string;
  readonly payload: unknown;
  readonly projectId?: string | null;
  readonly ephemeral?: boolean;
}

export interface PlannedBatch {
  readonly from_seq: number;
  readonly to_seq: number;
  readonly events: readonly BatchEvent[];
}

const BATCH_NOTICE_OVERHEAD = Buffer.byteLength(
  JSON.stringify({ jsonrpc: "2.0", method: "events.batch", params: { from_seq: 0, to_seq: 0, events: [] } }),
  "utf8",
);

function eventPassesFilter(event: BatchEvent, filter: ReadonlySet<string> | null | undefined): boolean {
  if (filter == null) return true;
  return event.projectId === null || event.projectId === undefined || filter.has(event.projectId);
}

/**
 * Split `all` into contiguous seq spans whose encoded `events.batch` notifications stay under `maxBytes`.
 * A project filter omits other projects' rows from `events` but the span still covers them, so a client
 * cursor does not see a gap. One event larger than the cap is its own chunk.
 */
export function planEventBatches(
  all: readonly BatchEvent[],
  filter: ReadonlySet<string> | null | undefined = null,
  maxBytes: number = EVENT_BATCH_MAX_BYTES,
): PlannedBatch[] {
  if (all.length === 0) return [];
  const chunks: PlannedBatch[] = [];
  let included: BatchEvent[] = [];
  let bytes = BATCH_NOTICE_OVERHEAD;
  let spanFrom = 0;
  let spanTo = 0;
  let open = false;
  const flush = (): void => {
    if (!open) return;
    chunks.push({ from_seq: spanFrom, to_seq: spanTo, events: included.slice() });
    included = [];
    bytes = BATCH_NOTICE_OVERHEAD;
    open = false;
  };
  for (const event of all) {
    const passes = eventPassesFilter(event, filter);
    // +1 for the comma between JSON array elements. The first element has no comma, so this stays under the cap.
    const size = passes ? Buffer.byteLength(JSON.stringify(event), "utf8") + 1 : 0;
    if (open && passes && included.length > 0 && bytes + size > maxBytes) flush();
    if (!open) {
      spanFrom = event.seq;
      open = true;
    }
    spanTo = event.seq;
    if (!passes) continue;
    included.push(event);
    bytes += size;
    if (bytes > maxBytes) flush();
  }
  flush();
  return chunks;
}

/**
 * Keep the newest `maxPerProject` events of each project. When older rows are dropped, the result
 * still starts at the original first seq: one `events.resync` marker occupies the earliest omitted
 * seq and names the omitted range. Nothing is dropped without that marker.
 *
 * Marker shape (a normal batch row, `projectId: null` so every subscriber sees it):
 * `{ seq, id: "events-resync-<from>-<to>", type: "events.resync", projectId: null,
 *    payload: { reason: "catchup_capped", omitted, maxPerProject, fromSeq, toSeq } }`
 */
export function capCatchupReplay<T extends BatchEvent>(
  rows: readonly T[],
  maxPerProject: number = CATCHUP_REPLAY_MAX_EVENTS,
): T[] {
  if (rows.length === 0 || maxPerProject < 1) return [];
  const groups = new Map<string, T[]>();
  for (const event of rows) {
    const key = event.projectId ?? "";
    const list = groups.get(key);
    if (list) list.push(event);
    else groups.set(key, [event]);
  }
  const omitted: T[] = [];
  const kept: T[] = [];
  for (const list of groups.values()) {
    const drop = Math.max(0, list.length - maxPerProject);
    omitted.push(...list.slice(0, drop));
    kept.push(...list.slice(drop));
  }
  if (omitted.length === 0) return rows.slice();
  kept.sort((left, right) => left.seq - right.seq);
  const earliest = omitted.reduce((min, event) => (event.seq < min.seq ? event : min));
  const latest = omitted.reduce((max, event) => (event.seq > max.seq ? event : max));
  const marker = {
    seq: earliest.seq,
    id: `events-resync-${String(earliest.seq)}-${String(latest.seq)}`,
    type: EVENTS_RESYNC_TYPE,
    projectId: null,
    payload: {
      reason: "catchup_capped",
      omitted: omitted.length,
      maxPerProject,
      fromSeq: earliest.seq,
      toSeq: latest.seq,
    },
  } as T;
  return [...kept, marker].sort((left, right) => left.seq - right.seq);
}

/** When no client has said hello by then, the startup probes run anyway so the cached results still get filled. */
const STARTUP_PROBE_FALLBACK_MS = 15_000;
/** With no client, the registry check and the reopening of the last project start after this long. */
const RECOVERY_FALLBACK_MS = 3_000;
const MUTATING = new Set(["build.stop", "build.start", "build.pauseAll", "daemon.parkAndExit", "daemon.shutdown"]);
/** A shutdown that has not finished by then exits anyway (plan 24 add-on: exit within 15 s). */
export const SHUTDOWN_EXIT_DEADLINE_MS = 15_000;
/**
 * Calls an OpenCode retry or a flaky pipe can repeat. Each is made safe to repeat by op id (see durable/op-dedupe.ts);
 * the op id stays optional because the renderer sends per-launch counters.
 */
const DEDUPED = new Set([
  "chat.send",
  "discovery.answer",
  "discovery.acceptRecommended",
  "discovery.skipOrDefer",
  "plan.approveStart",
]);
/** Methods that must wait until startup recovery has registered the work it restarted. */
const WAITS_FOR_RECOVERY = new Set([...DEDUPED, "project.open", "project.create", "build.start", "build.resume", "build.takeEnd", "build.holdEnd", "build.endPosted", "build.retryTask", "build.leaveOutTask", "budget.raiseAndResume", "quick.answer", "quick.undo", "plan.retry", "plan.acceptWarnings", "plan.leaveOutFeature", "plan.changeModel", "backups.restore", "backups.restoreNewer"]);
const DEFERRED = Symbol("deferred");

const PROJECT_SCOPED_PREFIXES = ["chat.", "discovery.", "plan.", "build.", "preview.", "canvas.", "resume.", "dev.", "budget.", "undo.", "brownfield.", "offer.", "humanFix.", "inbox.", "landing.", "activity.", "task.", "quick."];
const PROJECT_SCOPED_METHODS = new Set([
  "snapshot.get",
  "pipeline.stop",
  "backups.list",
  "backups.restore",
  "project.writeState",
  "project.useHere",
  "project.resetSession",
  "project.setSandboxOptIn",
  "project.continue",
  "project.continuationAudit",
  "diff.get",
  "ship.readiness",
]);

/** Calls that act on one project and accept an optional `projectId` (plan section 15.4 B). */
function isProjectScoped(method: string): boolean {
  return PROJECT_SCOPED_METHODS.has(method) || PROJECT_SCOPED_PREFIXES.some((prefix) => method.startsWith(prefix));
}

/** One project's controllers (fusion M1). */
interface ProjectContext {
  readonly projectId: string;
  readonly discovery: DiscoveryController;
  readonly pipeline: PipelineOrchestrator;
  readonly build: BuildCoordinator;
  readonly steering: SteeringHandler;
  close(): Promise<void>;
}

function buildApproved(runtime: ActiveProjectRuntime): boolean {
  try {
    return new ApprovalGateStore(runtime.stateDb).readState().approved;
  } catch {
    return false;
  }
}

/** Approving or building means something only when there is a plan to build. */
function requirePlanTasks(stateDb: ProjectStateDb): void {
  if (stateDb.writer.get("SELECT 1 AS found FROM nodes WHERE kind = 'task' AND status = 'active' LIMIT 1") !== undefined) return;
  throw new RpcError(RPC_INVALID_REQUEST, "There is no plan to build yet. Tell EF in the chat what to build, answer its questions, and start the build when the plan is ready.");
}

/** The `path` of a folder request, absolute. */
function requiredFolder(method: string, params: Record<string, unknown>): string {
  const requested = typeof params.path === "string" ? params.path.trim() : "";
  if (requested.length === 0) throw new RpcError(RPC_INVALID_REQUEST, `${method} requires a path`);
  return path.resolve(requested);
}

export class HarnessDaemon {
  private readonly task: SimulatedTask;
  /** Probes the sandbox tiers once at startup and keeps the result; `sandbox.reprobe` probes again. */
  private readonly sandboxDetector: SandboxTierDetector;
  /** Set at start when the startup probes are enabled; they are then scheduled by the first hello (or the fallback). */
  private deferStartupProbes = false;
  private startupProbesScheduled = false;
  /** Settles when the startup runtime probe and sandbox detection have stored their results. */
  private startupProbesDone: Promise<void> | null = null;
  private server: net.Server | null = null;
  private bundle: OpenDatabases | null = null;
  /** Set when m1 could not be repaired. Projects still open; the status body carries this for the header. */
  private m1DegradedMessage: string | null = null;
  private readonly summaryCache = new Map<string, CachedProjectSummary>();
  private readonly summaryInvalidated = new Set<string>();
  private token = "";
  private epoch = 1;
  private rev = 1;
  private nextStream = 1;
  private readonly clients = new Set<Conn>();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private everAuthed = false;
  private stopped = false;
  private shutdownPromise: Promise<ShutdownReceipt> | null = null;
  private telemetryOverride: TelemetryDb | null = null;
  private modelGateway: ModelGateway | null = null;
  /** Reef swarm log: maps real bus events and builder tool calls into `swarm_events` (see ../swarm). */
  private readonly swarm = new SwarmHub({
    resolveProject: () => {
      const active = this.projectRuntime?.activeProject();
      if (!active) return null;
      return {
        projectId: active.projectId,
        stateDb: active.stateDb,
        // A project that is not open for writing never gets swarm rows written to its state database.
        readOnly: this.bundle?.project.mode !== "readwrite",
        projectName: active.title,
        purpose: () => discoveryPurposeOf(active.discovery.repo),
        measureArtifact: artifactBytesOf,
      };
    },
    publish: this.brownfieldEmit(),
    log: (level, message, fields) => this.log(level, message, fields),
    openStateDb: (projectId) => this.projectRuntime?.openStateDb(projectId) ?? null,
  });
  private projectRuntime: ProjectRuntimeManager | null = null;
  /** Per-project controllers (fusion M1); see project/project-context-registry.ts. */
  private contexts: ProjectContextRegistry<ProjectContext> | null = null;
  /** The allowance reading per connection, refreshed in the background at most every 30 s (budget.status). */
  private readonly allowanceReadings = new AllowanceReadingCache(30_000);
  private multiProjectBroker: portabilityBroker.GlobalMultiProjectBroker | null = null;
  private resourceTelemetry: ResourceTelemetryFeed | null = null;
  private resourceTelemetryPromise: Promise<ResourceTelemetryFeed> | null = null;
  private readonly projectCanvasSessions = new Map<string, CanvasDaemonSession>();
  private readonly previewRunners = new Map<string, LivePreviewDaemonRunner | ProjectDevServer>();
  private readonly brownfieldServices = new BrownfieldServiceHost();
  private readonly liveActivity = new LiveActivityBuffer();
  private opDeduper: OpDeduper | null = null;
  private thinkingCheckpointer: ThinkingCheckpointer | null = null;
  private recovery: StartupRecovery | null = null;
  /** Resolves once startup recovery has registered the runs it restarted (not when they finish). */
  private recoveryGate: Promise<void> = Promise.resolve();
  private releaseRecovery: () => void = () => {};
  /** Ops this process is running right now (live requests and recovery runs). */
  private readonly liveOps = new Set<string>();
  /** Writes the running-build count the desktop updater reads to park an install (F21). */
  private buildActivityTimer: NodeJS.Timeout | null = null;
  private buildActivityLast = 0;
  private readonly recoveredProjects = new Set<string>();
  private readonly hostBridge = new HostBridge();
  private dailyBackupHelper: DailyBackupHelper | null = null;

  constructor(private readonly opts: HarnessdOptions) {
    this.sandboxDetector = new SandboxTierDetector({
      // The default probe runs its synchronous spawns on a worker thread, so they do not freeze the event loop.
      probe: opts.sandboxProbe ?? startupSandboxProbe(),
      timeoutMs: opts.sandboxProbeTimeoutMs ?? DEFAULT_SANDBOX_PROBE_TIMEOUT_MS,
      onDetected: (detection) => this.onSandboxDetected(detection),
    });
    this.task = new SimulatedTask(opts.sandboxTier ?? "none", opts.diffNote, opts.largeDiffBytes);
    // Stream live redacted CLI terminal chunks to subscribed UI panels (EF Center -> Connections / Diagnostics).
    const emitCli = this.brownfieldEmit();
    sharedCliOutputLog.subscribe((ev) => emitCli(ev.type, ev.payload));
  }

  /**
   * Logs every probe result (the startup one and each `sandbox.reprobe`). The verdict is `detection.enforcing`: isolation
   * is the worktree, with the Tier C guard when available and a hardening tier when present. Nothing is held.
   */
  private onSandboxDetected(detection: SandboxTierDetection): void {
    const verdict = detection.enforcing;
    if (this.opts.sandboxTier === undefined) this.task.setSandboxTier(verdict.tier === "none" ? "worktree" : verdict.tier);
    const fields = {
      isolation: verdict.isolation,
      guard: verdict.guard,
      hardening: verdict.tier,
      label: verdict.label,
      note: verdict.note,
      timedOut: detection.timedOut,
      durationMs: detection.durationMs,
      tiers: detection.outcomes.map((outcome) => ({
        tier: outcome.tier,
        available: outcome.available,
        reason: outcome.reason,
      })),
    };
    this.log("info", `sandbox isolation: ${verdict.label}`, fields);
  }

  private startSandboxDetection(): Promise<void> {
    return this.sandboxDetector
      .detect()
      .then(
        () => undefined,
        (error: unknown) => {
          this.log("warn", "sandbox tier detection failed", {
            cause: error instanceof Error ? error.message : "unknown",
          });
        },
      );
  }

  /**
   * `sandbox.status` and `sandbox.reprobe`. The top-level fields are the verdict that applies to every checkout: isolation
   * is the worktree, `guard` is "C" (low integrity, best-effort) or "none", `tier` is the optional hardening tier, and `note`
   * says in plain language what is and is not protected. `detail` carries the raw per-tier probe outcomes.
   */
  private sandboxStatusRpc(detection: SandboxTierDetection): unknown {
    const verdict = detection.enforcing;
    return {
      isolation: verdict.isolation,
      guard: verdict.guard,
      tier: verdict.tier,
      networkBlocked: networkBlockedBy(verdict.tier),
      label: verdict.label,
      note: verdict.note,
      protects: verdict.protects,
      notProtected: verdict.notProtected,
      taskTier: this.opts.sandboxTier ?? (verdict.tier === "none" ? "worktree" : verdict.tier),
      detail: {
        timedOut: detection.timedOut,
        probedAt: detection.probedAt,
        durationMs: detection.durationMs,
        tiers: detection.outcomes.map((outcome) => ({
          tier: outcome.tier,
          available: outcome.available,
          reason: outcome.reason,
          timedOut: outcome.timedOut,
        })),
      },
    };
  }

  /**
   * Starts the daemon. A start that fails after this process took daemon.lock (the pipe or a database is held by another
   * daemon) gives the lock back: a dead owner's lock must not hide the daemon that still holds the pipe.
   */
  async start(): Promise<void> {
    // While starting, say where it is every 5 s, so a slow migration or recovery is never a silent hang.
    const startedAt = Date.now();
    this.startupPhase = "begin";
    this.startupProgress = setInterval(() => {
      this.log("info", "startup.progress", { phase: this.startupPhase, elapsedMs: Date.now() - startedAt });
      writeBoot(this.opts.profileDir, this.startupPhase);
    }, 5_000);
    writeBoot(this.opts.profileDir, this.startupPhase);
    this.startupProgress.unref();
    try {
      await this.startUnguarded();
    } catch (error) {
      this.closeEarlyListener();
      this.releaseOwnLock();
      throw error;
    } finally {
      // Unused when the lock was refused or the start failed before its job was sent.
      this.startupWorker?.dispose();
      this.startupWorker = undefined;
      if (this.startupProgress) clearInterval(this.startupProgress);
      this.startupProgress = undefined;
      this.startupPhase = "listening";
    }
  }

  /** The step a starting daemon is in (for `startup.progress`). */
  private startupPhase = "idle";
  private startupProgress: ReturnType<typeof setInterval> | undefined;
  private startupWorker: PrestartedWorker | undefined;

  /**
   * Set while the pipe answers but the databases are not ready: only session.hello is served, and every other call waits
   * here, so a half-opened database is never served (S2 step 4).
   */
  private startupGate: Promise<void> | null = null;

  /** A start that failed after listening drops the waiting clients and gives its pipe back. */
  private closeEarlyListener(): void {
    if (this.startupGate === null) return;
    for (const conn of [...this.clients]) this.drop(conn);
    this.server?.close();
    this.server = null;
  }

  private releaseOwnLock(): void {
    try {
      const file = lockFilePath(this.opts.profileDir);
      if (readDaemonLock(file)?.pid === process.pid) fs.rmSync(file, { force: true });
    } catch {
      // Best effort: the next start reads a dead pid as a free lock anyway.
    }
  }

  private async startUnguarded(): Promise<void> {
    fs.mkdirSync(this.opts.profileDir, { recursive: true });
    // The first line of harnessd.jsonl for every start, so a silent hang after this point is visible.
    this.log("info", "startup.begin", { pid: process.pid, profile: this.opts.profileDir, pipe: this.opts.pipePath });
    // The database worker takes about half a second to load: load it while the lock and the pipe are taken. It does no
    // work until it is sent its job, below, under the lock. A new profile has no database and starts none.
    if (fs.existsSync(stateDatabasePath(this.opts.profileDir)) || fs.existsSync(globalDatabasePath(this.opts.profileDir))) {
      this.startupWorker = prestartStartupWorker();
    }
    this.startupPhase = "acquire_lock";
    this.acquireLock();
    startupTrace(this.opts.profileDir, "lock taken");
    // The pipe answers hello before any database work, so a slow open or migration never looks like a dead backend.
    let openGate = (): void => {};
    this.startupGate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    this.token = generateSessionToken();
    this.server = net.createServer((socket) => this.onSocket(socket));
    this.startupPhase = "listen";
    // Before the pipe listens: a client reads the file and then connects, and the last run's token is refused.
    const tokenFile = sessionTokenPath(this.opts.profileDir);
    const before = fs.existsSync(tokenFile) ? fs.readFileSync(tokenFile, "utf8") : null;
    writeSessionToken(tokenFile, this.token);
    try {
      await this.listenWithRetry();
      startupTrace(this.opts.profileDir, "pipe listening");
    } catch (error) {
      // The pipe is another backend's: it keeps the token its clients read.
      if (before !== null) writeSessionToken(tokenFile, before);
      throw error;
    }
    this.startupPhase = "open_databases";
    writeBoot(this.opts.profileDir, this.startupPhase);
    await this.opts.beforeDatabasesServed?.();
    // We hold the exclusive daemon lock, so a ready file whose pid is dead belongs to a daemon that crashed.
    const staleReady = removeStaleReadyFile(this.opts.profileDir);
    if (staleReady === "removed") this.log("warn", "removed ready file left by a daemon that is no longer running");
    const m1Path = stateDatabasePath(this.opts.profileDir);
    // On a worker: the check reads the whole file, and the 5 s "still starting" lines must go on meanwhile (S2).
    // Migrations of existing data run on that worker too; the open below then finds current files. A new profile has none.
    const globalPath = globalDatabasePath(this.opts.profileDir);
    const prepare = fs.existsSync(globalPath) ? { globalPath, appVersion: this.opts.daemonVersion } : undefined;
    // Writing an owner row needs this process's start time. It was asked for when the backend began to load; when the OS
    // could not answer, the open below asks again itself, as it always has.
    const startTime = await resolveOwnProcessStartTime();
    startupTrace(this.opts.profileDir, "own start time answered");
    if (this.stopped) return; // A stop during the wait gave the lock back: no job may be sent.
    const identity = startTime === null ? undefined : { pid: process.pid, processStartTime: startTime };
    if (identity !== undefined) seedProcessIdentity(identity);
    // Without a database file there is nothing to check, so a first launch does not wait for a worker.
    let prepared: HealedM1 = { degraded: null, logs: [] };
    if (fs.existsSync(m1Path) || prepare !== undefined) {
      const job = { job: "heal-m1" as const, databasePath: m1Path, ...(prepare === undefined ? {} : { prepare }), ...(identity === undefined ? {} : { identity }) };
      const options = { timeoutMs: 600_000 };
      prepared = await (this.startupWorker ? this.startupWorker.run<HealedM1>(job, options) : runStartupProbeJob<HealedM1>(job, options));
    }
    for (const line of prepared.logs) this.log(line.level, line.message, line.fields);
    this.m1DegradedMessage = prepared.degraded;
    if (this.stopped) return;
    let opened: OpenDatabases;
    try {
      opened = openHarnessDatabases(globalDatabasePath(this.opts.profileDir), m1Path, this.opts.daemonVersion);
    } catch (error) {
      if (this.m1DegradedMessage === null) {
        this.m1DegradedMessage = `The m1 database could not be opened (${error instanceof Error ? error.message : "unknown"}). Projects still open. Features that use m1 are off.`;
        this.log("error", "startup.m1_degraded", { cause: error instanceof Error ? error.message : "unknown" });
      }
      opened = openHarnessDatabases(globalDatabasePath(this.opts.profileDir), m1Path, this.opts.daemonVersion);
    }
    // If a prior parked daemon (already recorded in harnessd.shutdown.json with no ready lock)
    // lingered in the OS process table without releasing meta.owner, reclaim m1/state.db now that
    // daemon.lock has been acquired exclusively.
    if (
      opened.project.mode !== "readwrite" &&
      fs.existsSync(shutdownReceiptPath(this.opts.profileDir)) &&
      !fs.existsSync(readyFilePath(this.opts.profileDir))
    ) {
      this.log("warn", "reclaiming stale m1 state.db owner after clean shutdown receipt", {
        owner: opened.project.getOwner(),
      });
      await opened.queue.drainAndClose();
      opened.readers.closeAll();
      opened.broker.close();
      opened.project.close();
      opened.telemetry.close();
      try {
        const repair = new DatabaseSync(stateDatabasePath(this.opts.profileDir), { timeout: 5_000 });
        try {
          repair.exec("DELETE FROM meta WHERE key = 'owner'");
        } finally {
          repair.close();
        }
      } catch (err) {
        this.log("warn", "failed to clear stale m1 state.db owner", {
          cause: err instanceof Error ? err.message : "unknown",
        });
      }
      opened = openHarnessDatabases(
        globalDatabasePath(this.opts.profileDir),
        stateDatabasePath(this.opts.profileDir),
        this.opts.daemonVersion,
      );
    }
    this.bundle = opened;
    const flightRecorder = new FlightRecorder(this.opts.profileDir);
    this.projectRuntime = new ProjectRuntimeManager({
      profileDir: this.opts.profileDir,
      appVersion: this.opts.daemonVersion,
      broker: opened.broker,
      telemetry: opened.telemetry,
      onLog: (level, msg, fields) => this.log(level, msg, fields),
    });
    if (opened.broker.startupNotice) this.log("warn", opened.broker.startupNotice, {});
    const storedBudgetCap = readBudgetCap(opened.broker);
    this.modelGateway =
      this.opts.modelGateway ??
      createModelGateway({
        connectionsCtx: {
          broker: opened.broker,
          project: opened.project,
          profileDir: this.opts.profileDir,
        },
        telemetry: opened.telemetry,
        ...(storedBudgetCap !== undefined ? { budgetCapMicroUsd: storedBudgetCap } : {}),
        projectId: M1_PROJECT_ID,
        // Role models chosen on the EF settings page in OpenCode (fusion D5); read on every call.
        roleModelSettings: () => readRoleModels(opened.broker),
        planningEffortSettings: () => readPlanningEffort(opened.broker),
        webLookUpSetting: () => readWebLookUp(opened.broker),
        hostBridge: {
          hasHost: (capability?: string) => this.hostBridge.hasHost(capability),
          requestModel: (payload, options) =>
            this.hostBridge.request("models.generate", payload, {
              capability: "models",
              ...(options?.signal ? { signal: options.signal } : {}),
              ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
            }),
        },
        resolveTelemetry: () => this.telemetryOverride ?? this.projectRuntime?.activeProject()?.telemetryDb ?? opened.telemetry,
        resolveProjectId: () => this.projectRuntime?.activeProject()?.projectId ?? M1_PROJECT_ID,
        // The settled decisions are the project tier of discovery and chat prompts. Later decisions
        // reach the model as appended deltas, so a new answer does not invalidate the cached prefix.
        resolveProjectSnapshot: () =>
          settledDecisionsSnapshot(
            this.projectRuntime?.activeProject()?.discovery.repo,
            this.projectRuntime?.activeProject()?.stateDb.getMeta(META_ATTACHED_FILES),
          ),
        onUsageRecorded: () => {
          const gateway = this.modelGateway;
          if (!gateway || this.stopped || !this.bundle) return;
          const summary = gateway.routingSummary();
          const entry = {
            kind: "api" as const,
            connectionLabel: summary.activeProvider ?? "API",
            spentUsd: summary.spentMicroUsd / 1_000_000,
            capUsd: summary.capMicroUsd / 1_000_000,
          };
          this.publishBusEvents([
            {
              type: "spend.updated",
              payload: {
                active: entry,
                breakdown: [entry],
              },
            },
          ]);
        },
        onLog: (level, msg, fields) => this.log(level, msg, fields),
        flightRecorder,
        onActivity: (event, opts) => this.publishActivityEvent(event, opts),
        ...(this.opts.transport ? { transport: this.opts.transport } : {}),
      });
    const totalRamGb = Math.max(8, Math.round(os.totalmem() / (1024 * 1024 * 1024)));
    this.multiProjectBroker = new portabilityBroker.GlobalMultiProjectBroker(
      // No pool is ever set per connection, so an unset pool must not refuse work: the daily cap and project budget limit spending.
      new portabilityBroker.InMemoryGlobalGrantStore(Number.MAX_SAFE_INTEGER),
      { getCwnd: () => 4 },
      {
        pool2WarmSlots: Math.max(2, Math.min(8, Math.floor(totalRamGb / 4))),
        heavyLanePermits: 1,
        sessionProcessCap: 16,
      },
    );
    const defaultProjectsRoot =
      this.opts.defaultProjectsRoot ?? path.join(this.opts.profileDir, "workspaces");
    this.contexts = new ProjectContextRegistry(
      (projectId) => this.createProjectContext(projectId, defaultProjectsRoot, flightRecorder),
      { isActive: (context) => context.build.isRunning },
    );
    this.opDeduper = new OpDeduper(
      {
        read: (opId) => this.readOp(opId),
        write: (opId, method, hash, result) => this.writeOp(opId, method, hash, result),
      },
      () => new RpcError(RPC_OP_CONFLICT, "op_id conflict"),
    );
    const projectRuntimeForCheckpoints = this.projectRuntime;
    this.thinkingCheckpointer = new ThinkingCheckpointer({
      checkpoint: (opId, patch) => projectRuntimeForCheckpoints.checkpointAssistantTurn(opId, patch),
    });
    this.recovery = this.createStartupRecovery();
    this.dailyBackupHelper = new DailyBackupHelper({
      globalDbPath: globalDatabasePath(this.opts.profileDir),
      globalBackupsDir: path.join(this.opts.profileDir, "backups", "global"),
      listActiveStateDbs: () =>
        (this.projectRuntime?.listOpenProjects() ?? []).map((p) => ({
          projectId: p.projectId,
          stateDbPath: resolveProjectPaths(p.projectId, this.opts.profileDir).databasePath,
          workspaceDir: p.workspaceDir,
        })),
      log: (level, msg, fields) => this.log(level, msg, fields),
    });
    opened.globalDb
      .prepare(
        "INSERT INTO meta(key, value) VALUES ('owner_pid', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(String(process.pid));
    this.epoch = this.readEpoch();
    this.restoreTask();
    // S2: reading every project and reopening the last one is slow, synchronous work. It runs only after the first
    // session.hello is answered (or after a short wait with no client); dispatch waits for it (recoveryGate).
    this.recoveryGate = new Promise<void>((resolve) => {
      this.releaseRecovery = resolve;
    }).then(() => this.reconcileAndRecover());
    setTimeout(() => this.releaseRecovery(), RECOVERY_FALLBACK_MS).unref();
    this.dailyBackupHelper?.start();
    if (this.opts.simTask && (!this.task.wasRestored() || this.task.isActive())) {
      this.task.begin(this.opts.simStepMs, () => this.publish("task.state"));
    }
    this.resourceTelemetryPromise = openResourceTelemetry().then((feed) => {
      if (this.stopped) {
        void feed.close();
        return feed;
      }
      this.resourceTelemetry = feed;
      return feed;
    });
    this.writeReady();
    this.startBuildActivity();
    this.log("info", "harnessd listening");
    this.touchIdle();
    if (!this.opts.simTask && this.opts.probeOnStartup !== false) {
      // The startup probes run after the first session.hello is answered (see scheduleStartupProbes), so a client's
      // handshake is never queued behind their synchronous work. If no client connects, they run on a fallback timer.
      this.deferStartupProbes = true;
      const fallback = setTimeout(() => this.scheduleStartupProbes(), STARTUP_PROBE_FALLBACK_MS);
      fallback.unref();
    }
    // Everything is open: the calls that waited run now, in the order they arrived.
    this.startupGate = null;
    openGate();
    // The idle wait is not armed while the gate is shut.
    this.touchIdle();
    if (this.everAuthed) {
      setImmediate(this.releaseRecovery);
      this.scheduleStartupProbes();
    }
  }

  /**
   * Starts the runtime probe and sandbox detection once, on the next turn of the event loop. Their synchronous spawns run
   * on worker threads (see startup-probe-runner.ts), so clients' RPCs are answered meanwhile. Their results are cached;
   * `startupProbesDone` settles when both are stored, and every reader that needs them awaits it.
   */
  /**
   * Waits for the startup probes, but no longer than STARTUP_PROBE_WAIT_MS, so a UI request is never held for the whole
   * probe. A reader past the bound sees the probe result as it stands (the build starts its own probe regardless).
   */
  private async awaitStartupProbesBounded(): Promise<void> {
    const done = this.startupProbesDone;
    if (!done) return;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      done,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, STARTUP_PROBE_WAIT_MS);
      }),
    ]);
    if (timer) clearTimeout(timer);
  }

  private scheduleStartupProbes(): void {
    if (!this.deferStartupProbes || this.startupProbesScheduled || this.server === null) return;
    this.startupProbesScheduled = true;
    setImmediate(() => {
      const runtimeProbe = Promise.resolve(
        this.currentContext()?.build.probeRuntime(undefined, undefined, {
          prefetchOpenCode: startupOpenCodeCommandRunner,
        }),
      ).then(
        () => undefined,
        (err: unknown) => {
          this.log("warn", "startup runtime probe failed", {
            cause: err instanceof Error ? err.message : "unknown",
          });
        },
      );
      this.startupProbesDone = Promise.all([runtimeProbe, this.startSandboxDetection()]).then(() => undefined);
    });
  }

  /**
   * Builds one project's controllers (fusion M1). They see the shared project runtime through a view pinned to
   * their project, and their events are tagged with it, so nothing they do can land in another project.
   */
  private createProjectContext(projectId: string, defaultProjectsRoot: string, flightRecorder: FlightRecorder): ProjectContext {
    const shared = this.requireProjectRuntime();
    const projectRuntime = projectId === NO_PROJECT_CONTEXT ? shared : scopedTo(shared, projectId);
    const modelGateway = this.requireModelGateway();
    const inProject = <T>(fn: () => T): T => (projectId === NO_PROJECT_CONTEXT ? fn() : runInProject(projectId, fn));
    const discovery = new DiscoveryController({
      projectRuntime,
      modelGateway,
      defaultProjectsRoot,
      onEvents: (events) => inProject(() => this.publishDiscoveryEvents(events)),
      onLog: (level, msg, fields) => this.log(level, msg, fields),
      flightRecorder,
      // E7: "read my existing code" runs the same bounded read as `workspace.scan`, once, for the chosen folder.
      scanExistingCode: async (scanPath) => {
        const runtime = await projectRuntime.ensureActiveProject({ defaultRootDir: defaultProjectsRoot });
        offerUserDocuments(runtime.stateDb, findUserDocuments(scanPath));
        return scanExistingCodeFolder({
          scanPath,
          run: (target) =>
            runWorkspaceScan({
              runtime,
              canvasSession: this.canvasSessionForProject(runtime),
              emit: this.brownfieldEmit(),
              scanPath: target,
            }),
        });
      },
    });
    const pipeline = new PipelineOrchestrator({
      projectRuntime,
      modelGateway,
      maxAutoRetries: 3,
      canvasSessionFor: (runtime) => this.canvasSessionForProject(runtime),
      onEvents: (events) => inProject(() => this.publishBusEvents(events)),
      onActivity: (event, opts) => inProject(() => this.publishActivityEvent(event, opts)),
      onLog: (level, msg, fields) => this.log(level, msg, fields),
      flightRecorder,
      runClaims: {
        begin: (runtime) => {
          const claims = new RunClaimStore(runtime.stateDb);
          const existing = claims.listOpen(runtime.projectId).find((claim) => claim.kind === "pipeline_stage");
          if (existing) return existing.id;
          return claims.open({ projectId: runtime.projectId, kind: "pipeline_stage", opId: null }).id;
        },
        end: (token, outcome) => {
          const runtime = projectRuntime.activeProject();
          if (!token || !runtime) return;
          new RunClaimStore(runtime.stateDb).release(token, outcome);
        },
        keep: (token) => {
          const runtime = projectRuntime.activeProject();
          if (token && runtime) new RunClaimStore(runtime.stateDb).keepForNextStart(token);
        },
      },
    });
    // A prompt-layout volatile part is logged to the daemon log (it is not fatal: the call still goes out).
    setVolatileTextSink((event) => this.log("warn", event.event, { part: event.part, name: event.name, excerpt: event.excerpt }));
    // A daily cap the user set (budget.setDailyCap) survives a restart; the option is the fallback.
    const storedDailyCap = this.bundle ? readDailyCap(this.bundle.broker) : undefined;
    const dailyCap = storedDailyCap ?? this.opts.globalDailySpendCapMicroUsd;
    const build: BuildCoordinator = new BuildCoordinator({
      projectRuntime,
      modelGateway,
      pipelineOrchestrator: pipeline,
      profileDir: this.opts.profileDir,
      getBroker: () => this.bundle?.broker ?? null,
      getTelemetry: () => this.telemetryOverride ?? this.bundle?.telemetry ?? null,
      hostBridge: {
        hasHost: (capability?: string) => this.hostBridge.hasHost(capability),
        requestModel: (payload, options) =>
          this.hostBridge.request("models.generate", payload, {
            ...(options?.signal ? { signal: options.signal } : {}),
            ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
          }),
      },
      ...(this.multiProjectBroker ? { multiProjectBroker: this.multiProjectBroker } : {}),
      ...(dailyCap !== undefined ? { globalDailySpendCapMicroUsd: dailyCap } : {}),
      ...(this.opts.openCodeBinaryPath !== undefined ? { openCodeBinaryPath: this.opts.openCodeBinaryPath } : {}),
      modelCheck: (runtime): Promise<string | null> => noModelReason(build, runtime),
      networkCheck: async (runtime) =>
        networkRefusal((await this.sandboxDetector.detect()).enforcing.tier, runtime.stateDb.getMeta(META_NETWORK_ALLOWED) === "true"),
      onEvents: (events) => inProject(() => this.publishBusEvents(events)),
      onActivity: (event, opts) => inProject(() => this.publishActivityEvent(event, opts)),
      onToolCall: (call) => this.swarm.observeToolCall(call),
      onKnowledgeCall: {
        onRequest: (notice) => this.swarm.observeKnowledgeRequest(notice),
        onDeliver: (notice) => this.swarm.observeKnowledgeDeliver(notice),
      },
    });
    modelGateway.dailyLimitReached = () => !build.checkGlobalDailySpendCap().allowed;
    const steering = new SteeringHandler({
      projectRuntime,
      modelGateway,
      buildCoordinator: build,
      onEvents: (events) => inProject(() => this.publishBusEvents(events)),
    });
    return {
      projectId,
      discovery,
      pipeline,
      build,
      steering,
      close: async () => {
        await inProject(async () => {
          await pipeline.abortAndAwait();
          // Closing is not stopping: a project with no build must not come back as "Stopped".
          if (build.isRunning) await build.stop(null, "daemon_shutdown");
          steering.close();
        });
      },
    };
  }

  /** The context of the current scope's project, else the foreground project's, else the no-project context. */
  private currentContext(): ProjectContext | null {
    const contexts = this.contexts;
    const runtime = this.projectRuntime;
    if (!contexts || !runtime || this.stopped) return null;
    const projectId = scopedProjectId() ?? runtime.foregroundProjectId() ?? NO_PROJECT_CONTEXT;
    return contexts.get(projectId);
  }

  private get discoveryController(): DiscoveryController | null {
    return this.currentContext()?.discovery ?? null;
  }

  private get pipelineOrchestrator(): PipelineOrchestrator | null {
    return this.currentContext()?.pipeline ?? null;
  }

  private get buildCoordinator(): BuildCoordinator | null {
    return this.currentContext()?.build ?? null;
  }

  private get steeringHandler(): SteeringHandler | null {
    return this.currentContext()?.steering ?? null;
  }

  /**
   * Runs the shutdown and then exits. If it has not finished within SHUTDOWN_EXIT_DEADLINE_MS, the process exits anyway: the
   * stopped run's checkpoint is already saved, and recovery resumes on the next start.
   */
  private exitAfterShutdown(reason: string, exitProcess: ((code: number) => void) | undefined): void {
    const deadline = setTimeout(() => {
      this.log("warn", "shutdown.deadline", { reason, deadlineMs: SHUTDOWN_EXIT_DEADLINE_MS });
      exitProcess?.(0);
    }, SHUTDOWN_EXIT_DEADLINE_MS);
    void this.shutdown(reason).then(
      () => {
        clearTimeout(deadline);
        exitProcess?.(0);
      },
      () => {
        clearTimeout(deadline);
        exitProcess?.(1);
      },
    );
  }

  async shutdown(reason: string): Promise<ShutdownReceipt> {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.shutdownPromise = this.finishShutdown(reason);
    return this.shutdownPromise;
  }

  private async finishShutdown(reason: string): Promise<ShutdownReceipt> {
    this.stopped = true;
    this.sectionPublisher.dispose();
    this.dailyBackupHelper?.stop();
    this.dailyBackupHelper = null;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.stopBuildActivity();
    this.task.clear();
    let parked = false;
    if (this.task.isActive()) {
      parked = this.task.parkIfActive();
      this.insertEvent("task.parked");
    }
    for (const conn of [...this.clients]) this.drop(conn);
    this.hostBridge.dispose();
    this.projectRuntime?.leaveOpenRepliesForNextStart();
    // Every project's pipeline and build is told to stop, not only the foreground one, and only then are the model calls
    // still in flight cut off: a run that does not know it is stopping takes a cut call for a bad line and tries again.
    const closing = (this.contexts?.all() ?? []).map((context) =>
      context.close().catch((err: unknown) => {
        this.log("warn", "project context close failed", {
          projectId: context.projectId,
          cause: err instanceof Error ? err.message : "unknown",
        });
      }),
    );
    this.modelGateway?.abortAllInFlight("daemon shutdown");
    await Promise.all(closing);
    const telemetry = this.resourceTelemetry ?? (this.resourceTelemetryPromise ? await this.resourceTelemetryPromise : null);
    await telemetry?.close();
    this.resourceTelemetry = null;
    for (const runner of this.previewRunners.values()) {
      await runner.quitHarness().catch(() => undefined);
    }
    this.previewRunners.clear();
    await this.brownfieldServices.settle();
    for (const session of this.projectCanvasSessions.values()) {
      await session.close();
    }
    this.projectCanvasSessions.clear();
    if (this.canvasSessionValue) {
      await this.canvasSessionValue.close();
      this.canvasSessionValue = null;
    }
    // Reef: write any throttled worker actions still pending, while the project state databases are open.
    this.swarm.flushPending();
    this.swarm.dispose();
    // Checkpoint notes are debounced. Flush before the process drops them, and do not hold a lock across that wait.
    flushCheckpointWrites();
    const bundle = this.bundle;
    if (bundle) await bundle.queue.drainAndClose();
    const readersClosed = bundle ? bundle.readers.closeAll() : 0;
    const wal = {
      global: bundle ? checkpointTruncate(bundle.globalWriter) : { busy: -1, log: -1, checkpointed: -1 },
      state: bundle ? checkpointTruncate(bundle.stateWriter) : { busy: -1, log: -1, checkpointed: -1 },
    };
    const closed: string[] = [];
    if (this.projectRuntime) {
      this.projectRuntime.close();
      this.projectRuntime = null;
    }
    if (this.contexts) {
      await this.contexts.closeAll();
      this.contexts = null;
    }
    this.modelGateway = null;
    if (bundle) {
      bundle.broker.close();
      closed.push("global.db");
      bundle.project.close();
      closed.push("state.db");
      if (this.telemetryOverride) {
        this.telemetryOverride.close();
        this.telemetryOverride = null;
      }
      bundle.telemetry.close();
      this.bundle = null;
    }
    const receipt: ShutdownReceipt = { reason, wal, readersClosed, parked, closed };
    fs.mkdirSync(this.opts.profileDir, { recursive: true });
    fs.writeFileSync(shutdownReceiptPath(this.opts.profileDir), JSON.stringify(receipt, null, 2));
    fs.rmSync(readyFilePath(this.opts.profileDir), { force: true });
    fs.rmSync(lockFilePath(this.opts.profileDir), { force: true });
    const server = this.server;
    this.server = null;
    if (server) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        // The app connects again while this runs, and a server waits for every open connection before it is closed.
        for (const conn of [...this.clients]) this.drop(conn);
      });
    }
    this.log("info", "harnessd stopped", { reason });
    return receipt;
  }

  /**
   * The single-writer lock, taken before any database opens. It is created atomically (O_EXCL), so two daemons starting at
   * once cannot both win. A holder that is alive refuses this start with its pid; a holder that is gone leaves a stale lock,
   * which is replaced.
   */
  private acquireLock(): void {
    const file = lockFilePath(this.opts.profileDir);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (createDaemonLockExclusive(file)) return;
      if (daemonLockHeld(file)) {
        throw new DaemonAlreadyRunningError(readDaemonLock(file)?.pid ?? null, this.opts.profileDir, this.opts.pipePath);
      }
      fs.rmSync(file, { force: true });
    }
    throw new DaemonAlreadyRunningError(readDaemonLock(file)?.pid ?? null, this.opts.profileDir, this.opts.pipePath);
  }

  private async listenWithRetry(): Promise<void> {
    const server = this.server;
    if (!server) throw new Error("server was not created");
    for (let attempt = 0; attempt < 60; attempt += 1) {
      if (process.platform !== "win32") {
        try {
          await clearStalePipe(this.opts.pipePath);
        } catch (error) {
          if (!(error instanceof PipeInUseError) || attempt === 59) throw error;
          await delay(250);
          continue;
        }
      }
      try {
        await new Promise<void>((resolve, reject) => {
          const onError = (error: Error) => {
            server.off("listening", onListening);
            reject(error);
          };
          const onListening = () => {
            server.off("error", onError);
            resolve();
          };
          server.once("error", onError);
          server.once("listening", onListening);
          server.listen(this.opts.pipePath);
        });
        return;
      } catch (error) {
        if (errorCode(error) !== "EADDRINUSE" || attempt === 59) {
          if (errorCode(error) === "EADDRINUSE") throw new PipeInUseError(this.opts.pipePath);
          throw error;
        }
        await delay(250);
      }
    }
  }

  private onSocket(socket: net.Socket): void {
    if (this.server === null) {
      socket.destroy();
      return;
    }
    socket.setNoDelay(true);
    const conn: Conn = {
      socket,
      codec: new FrameCodec(),
      authed: false,
      handshake: null,
      control: [],
      binary: [],
      pumping: false,
      subscribed: false,
      projectFilter: null,
      capturing: false,
      buffered: [],
      streams: new Map(),
      dead: false,
      hostConn: {
        id: crypto.randomUUID(),
        isAlive: () => !conn.dead && !socket.destroyed,
        sendNotification: (method: string, params: unknown) => {
          this.notify(conn, method, params);
        },
      },
    };
    this.clients.add(conn);
    conn.handshake = setTimeout(() => {
      if (!conn.authed) this.drop(conn);
    }, this.opts.handshakeMs);
    socket.on("data", (chunk: Buffer) => {
      if (conn.dead) return;
      try {
        const frames = conn.codec.push(chunk);
        for (const frame of frames) {
          if (frame.channel !== JSON_RPC_CHANNEL) {
            this.fail(conn, null, RPC_INVALID_REQUEST, "binary frames are server-to-client");
            return;
          }
          this.onJson(conn, frame.payload);
        }
      } catch (error) {
        this.log("warn", "frame rejected", { message: error instanceof Error ? error.message : "frame error" });
        this.drop(conn);
      }
    });
    socket.on("close", () => {
      conn.dead = true;
      if (conn.handshake) clearTimeout(conn.handshake);
      conn.handshake = null;
      this.hostBridge.unregister(conn.hostConn);
      this.clients.delete(conn);
      this.touchIdle();
    });
    socket.on("error", () => {
      this.drop(conn);
    });
  }

  private onJson(conn: Conn, payload: Uint8Array): void {
    let message: unknown;
    try {
      message = JSON.parse(Buffer.from(payload).toString("utf8"));
    } catch {
      this.fail(conn, null, RPC_INVALID_REQUEST, "invalid json");
      return;
    }
    if (!message || typeof message !== "object") {
      this.fail(conn, null, RPC_INVALID_REQUEST, "invalid request");
      return;
    }
    const record = message as Record<string, unknown>;
    const method = typeof record.method === "string" ? record.method : "";
    const id = record.id ?? null;
    if (!conn.authed) {
      if (method !== "session.hello") {
        this.fail(conn, id, RPC_AUTH_FAILED, "unauthorized");
        return;
      }
      this.hello(conn, id, record.params);
      return;
    }
    if (method.length === 0) {
      this.fail(conn, id, RPC_INVALID_REQUEST, "method required");
      return;
    }
    if (this.startupGate !== null && method === "session.ping") {
      // A heartbeat that waited would make the client drop its link in the middle of a long migration.
      this.reply(conn, id, { ok: true });
      return;
    }
    if (this.startupGate !== null) {
      const waiting = Uint8Array.from(payload);
      void this.startupGate.then(() => {
        if (!conn.dead && !this.stopped) this.onJson(conn, waiting);
      });
      return;
    }
    try {
      // Timing: the synchronous part of a handler blocks the loop, so it is measured on its own (rpc.slow_sync).
      const startedAt = performance.now();
      // Only with EF_STARTUP_TRACE: what came in and what was answered, for a start that stops answering.
      startupTrace(this.opts.profileDir, `rpc in ${method} ${String(id)}`);
      const result = this.dispatch(conn, method, paramsWithOperation(record), id);
      this.noteRpcTiming(method, startedAt, "sync");
      if (isPromise(result)) {
        void result
          .then(
            (value) => {
              this.noteRpcTiming(method, startedAt, "total");
              startupTrace(this.opts.profileDir, `rpc out ${method} ${String(id)}`);
              if (value === DEFERRED) return;
              try {
                this.reply(conn, id, value);
              } catch (replyError) {
                this.replyFailure(conn, id, replyError);
              }
            },
            (error: unknown) => {
              this.replyFailure(conn, id, error);
            },
          )
          .catch((err: unknown) => {
            this.log("error", "rpc.reply_unhandled", {
              method,
              error: err instanceof Error ? err.message : String(err),
            });
          });
        return;
      }
      if (result === DEFERRED) return;
      this.reply(conn, id, result);
    } catch (error) {
      this.replyFailure(conn, id, error);
    }
  }

  private hello(conn: Conn, id: unknown, params: unknown): void {
    const record = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
    const token = typeof record.token === "string" ? record.token : "";
    const protocol = typeof record.protocol === "string" ? record.protocol : "";
    if (!timingSafeTokenEqual(token, this.token)) {
      this.fail(conn, id, RPC_AUTH_FAILED, "unauthorized");
      return;
    }
    if (!isProtocol(protocol)) {
      this.fail(conn, id, RPC_PROTOCOL_MISMATCH, "protocol mismatch");
      return;
    }
    conn.authed = true;
    this.everAuthed = true;
    if (conn.handshake) clearTimeout(conn.handshake);
    conn.handshake = null;
    this.reply(conn, id, {
      daemonVersion: this.opts.daemonVersion,
      protocol: CURRENT_PROTOCOL,
      pid: process.pid,
      // The profile this daemon serves, absolute and normalized. A client compares it with its own profile before using the pipe.
      profile: path.resolve(this.opts.profileDir),
      capabilities: ["m1", "events", "diff", "build.stop", "host"],
      // The databases are still opening, so this start can still fail. A launcher keeps waiting for the outcome.
      ...(this.startupGate === null ? {} : { starting: true }),
    });
    startupTrace(this.opts.profileDir, "hello answered");
    this.touchIdle();
    this.scheduleStartupProbes();
    setImmediate(this.releaseRecovery);
  }

  /**
   * Routes a call to its project (fusion M1, plan section 15.4 B). A project-scoped call may name `projectId`; without
   * one it means the foreground project. The whole call, and any work it leaves running, then runs in that project's
   * scope, so a later switch of the foreground cannot redirect it.
   */
  private async dispatch(conn: Conn, method: string, params: unknown, id: unknown): Promise<unknown> {
    const record = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
    const result = await this.dispatchCall(conn, method, record, id);
    // A command can change state without publishing an event (answering, pausing). Unchanged sections send nothing.
    if (!READ_ONLY_METHOD.test(method)) {
      const projectId = this.eventProjectId(record);
      if (projectId !== null) this.sectionPublisher.mark(projectId, PATCH_SECTIONS);
    }
    return result;
  }

  private async dispatchCall(conn: Conn, method: string, record: Record<string, unknown>, id: unknown): Promise<unknown> {
    if (method === "projects.summary") return this.projectsSummaryRpc();
    if (method === "projects.setForeground") return this.setForegroundRpc(record);
    // Handled before project scoping: it names one project and must never fall back to the foreground one.
    if (method === "build.pauseProject") return this.pauseProjectRpc(record);
    if (method === "models.roles.get") return { roles: readRoleModels(this.requireBundle().broker), available: [...GATEWAY_ROLES] };
    if (method === "crew.get") return { crew: readBuildCrew(this.requireBundle().broker) };
    if (method === "crew.set") {
      const broker = this.requireBundle().broker;
      broker.setSetting(BUILD_CREW_SETTING, JSON.stringify(buildCrewFrom(record.crew)));
      return { crew: readBuildCrew(broker) };
    }
    if (method === "planning.effort.get") return this.planningEffortBody();
    if (method === "planning.web.set") {
      try {
        writeWebLookUp(this.requireBundle().broker, record.on);
      } catch (error) {
        throw new RpcError(RPC_INVALID_REQUEST, error instanceof Error ? error.message : "invalid switch");
      }
      return this.planningEffortBody();
    }
    if (method === "planning.effort.set") {
      try {
        writePlanningEffort(this.requireBundle().broker, withoutOperation(record));
      } catch (error) {
        throw new RpcError(RPC_INVALID_REQUEST, error instanceof Error ? error.message : "invalid effort");
      }
      return this.planningEffortBody();
    }
    if (method === "models.roles.set") {
      try {
        return { roles: writeRoleModels(this.requireBundle().broker, withoutOperation(record)) };
      } catch (error) {
        throw new RpcError(RPC_INVALID_REQUEST, error instanceof Error ? error.message : "invalid roles");
      }
    }
    // Handled before project scoping: a cancel names a project but must never open one or fail for an unknown one.
    if (method === "brownfield.cancel") return this.brownfieldCancelRpc(record);
    if (!isProjectScoped(method)) return this.dispatchInProject(conn, method, record, id);
    const named = typeof record.projectId === "string" && record.projectId.length > 0 ? record.projectId : null;
    const rest = { ...record };
    delete rest.projectId;
    const projectId = await this.resolveCallProject(method, named);
    if (projectId === null) return this.dispatchInProject(conn, method, rest, id);
    return runInProject(projectId, async () => {
      if (this.opts.idleContextEvictMs !== undefined && this.contexts) {
        await this.contexts.evictIdle(this.opts.idleContextEvictMs);
      }
      return this.dispatchInProject(conn, method, rest, id);
    });
  }

  /** The project a scoped call runs in: the named one (opened in the background if needed), else the foreground. */
  private async resolveCallProject(method: string, named: string | null): Promise<string | null> {
    const runtime = this.requireProjectRuntime();
    if (named !== null) {
      if (WAITS_FOR_RECOVERY.has(method)) await this.recoveryGate;
      try {
        const opened = await runtime.openProjectById(named);
        if (!this.recoveredProjects.has(opened.projectId)) {
          runInProject(opened.projectId, () => this.recoverProject(opened));
        }
        return opened.projectId;
      } catch (error) {
        throw new RpcError(RPC_INVALID_REQUEST, error instanceof Error ? error.message : "unknown project");
      }
    }
    const foreground = runtime.foregroundProjectId();
    if (foreground !== null) return foreground;
    // Nothing open yet. Chat, discovery and the snapshot opened the last project (or the default one) before M1, so
    // they still do, now before the call so it runs in that project's scope. Everything else keeps its old meaning.
    if (!(method.startsWith("chat.") || method.startsWith("discovery.") || method === "snapshot.get")) return null;
    if (WAITS_FOR_RECOVERY.has(method)) await this.recoveryGate;
    try {
      const opened = await this.requireDiscoveryController().ensureProject();
      return opened.projectId;
    } catch {
      return null;
    }
  }

  /** Evicts idle, non-running project contexts beyond `idleMs`. */
  async evictIdleContexts(idleMs = this.opts.idleContextEvictMs ?? 15 * 60_000): Promise<readonly string[]> {
    if (!this.contexts) return [];
    return this.contexts.evictIdle(idleMs);
  }

  private async dispatchInProject(conn: Conn, method: string, record: Record<string, unknown>, id: unknown): Promise<unknown> {
    if (WAITS_FOR_RECOVERY.has(method)) await this.recoveryGate;
    if (MUTATING.has(method)) {
      const op = typeof record.op_id === "string" ? record.op_id : "";
      if (op.length === 0) throw new RpcError(RPC_INVALID_REQUEST, "op_id required");
      const hash = requestHash(method, record);
      const stored = this.readOp(op);
      if (stored) {
        if (stored.hash !== hash) throw new RpcError(RPC_OP_CONFLICT, "op_id conflict");
        return stored.result;
      }
      const detach = method === "daemon.shutdown" && record.mode === "detach_ui_keep_running";
      const result = detach
        ? { accepted: true, pid: process.pid, daemonKeptRunning: true, mode: "detach_ui_keep_running" }
        : await this.mutate(method, record);
      this.writeOp(op, method, hash, result);
      if ((method === "daemon.parkAndExit" || method === "daemon.shutdown") && !detach) {
        this.reply(conn, id, result);
        const reason = method === "daemon.parkAndExit" ? "version-mismatch" : "rpc";
        const exitProcess = this.opts.exitProcess;
        setImmediate(() => this.exitAfterShutdown(reason, exitProcess));
        return DEFERRED;
      }
      if (detach) {
        void handleLifecycleMethod("daemon.shutdown", record, this.integrationContext());
      }
      return result;
    }
    if (method === "links.put") return linksPut(this.requireBundle().broker, withoutOperation(record));
    if (method === "links.get") return linksGet(this.requireBundle().broker, withoutOperation(record));
    if (method === "links.delete") return linksDelete(this.requireBundle().broker, withoutOperation(record));
    if (method === "portability.export") return this.portabilityExportRpc(record);
    if (method === "portability.import") return this.portabilityImportRpc(record);
    if (DEDUPED.has(method) && method !== "chat.send") {
      return this.requireOpDeduper().run(method, record, () => this.dispatchDeduped(method, record));
    }
    if (method === "run.pause" || method === "lifecycle.power") {
      return handleLifecycleMethod(method, record, this.integrationContext());
    }
    if (method === "ship.readiness") return this.shipReadinessRpc(record);
    if (method === "task.detail") return this.taskDetailRpc(record);
    if (method === "task.log") return this.taskLogRpc(record);
    if (method === "diagnostics.selfCheck") return selfCheck(this.diagnosticsContext());
    if (method === "diagnostics.logTail") return logTail(this.diagnosticsContext(), record);
    if (method === "diagnostics.bundle") return saveBundle(this.diagnosticsContext(), record);
    const integrated = handleIntegratedMethod(method, record, this.integrationContext());
    if (integrated.handled) return integrated.result;
    if (method.startsWith("combination.")) {
      const combination = await this.combinationRpc(method, record);
      if (combination.handled) return combination.result;
    }
    const swarm = handleSwarmMethod(method, record, this.swarm.rpcContext());
    if (swarm.handled) return swarm.result;
    const landing = handleLandingMethod(method, record, {
      project: () => this.requireDiscoveryController().ensureProject(),
      publish: (events) => this.publishBusEvents([...events]),
      building: () => this.buildCoordinator?.isRunning ?? false,
    });
    if (landing.handled) return landing.result;
    if (method === "session.ping") return { ok: true };
    if (method === "host.register") return this.hostBridge.register(conn.hostConn, record);
    if (method === "host.respond") return this.hostBridge.respond(record);
    if (method === "daemon.status") return this.statusBody();
    if (method === "snapshot.get") return this.snapshot();
    if (method === "activity.since") {
      const projectId = this.eventProjectId(record);
      if (projectId === null) return { items: [], latest: 0 };
      return this.activityFeed.since(projectId, Number(record.after) || 0, Number(record.limit) || 500);
    }
    if (method === "cockpit.explain") return this.explain(record);
    if (method === "telemetry.metric") return this.recordMetric(record);
    if (method === "events.subscribe") return this.subscribe(conn, record);
    if (method === "diff.get") return this.diffGet(conn, record);
    if (method === "stream.credit") return this.credit(conn, record);
    if (method === "fetchDiffRange") return fetchDiffRange(await this.inspectorContext(), record);
    if (method === "fetchLogChunk") return fetchLogChunk(await this.inspectorContext(), record);
    if (method === "fetchScreenshot") return fetchScreenshot(await this.inspectorContext(), record);
    if (method === "locateLineWindow") return locateLineWindow(await this.inspectorContext(), record);
    if (method === "sliceForTask") return sliceForTask(await this.inspectorContext(), record);
    if (method === "readResult") return readResult(await this.inspectorContext(), record);
    if (method === "reconcile") return reconcileQuestion(await this.inspectorContext(), record);
    if (method === "storeSecret") return storeSecret(await this.inspectorContext(), record);
    if (method === "connections.saveKey") return this.saveKeyRpc(record);
    if (method === "project.open") return this.openProjectRpc(record);
    if (method === "project.create") return this.createProjectRpc(record);
    if (method === "project.archive") return this.archiveProjectRpc(record, true);
    if (method === "project.unarchive") return this.archiveProjectRpc(record, false);
    if (method === "project.delete") return this.deleteProjectRpc(record);
    if (method === "project.openFolder") return openProjectFolder(this.requireBundle().broker.listProjects(), record);
    if (method === "project.resetSession") return this.resetSessionRpc();
    if (method === "project.continuationAudit") return this.projectContinuationAuditRpc();
    if (method === "project.continue") return this.projectContinueRpc(record);
    if (method === "project.setSandboxOptIn") return this.setSandboxOptInRpc(record);
    if (method === "sandbox.status") return this.sandboxStatusRpc(await this.sandboxDetector.detect());
    if (method === "sandbox.reprobe") {
      this.enforcingProbe = null;
      return this.sandboxStatusRpc(await this.sandboxDetector.reprobe());
    }
    if (method === "undo.execute") return this.undoExecuteRpc(record);
    if (method === "undo.list") return listUndoableFeatures(await this.undoRpcPort());
    if (method === "undo.preview") return this.undoPreviewRpc(record);
    if (method === "discovery.controls") return readDiscoveryControls(this.discoveryControlsPort(), readChatThreadId(record.threadId));
    if (method === "discovery.setStage")
      return setDiscoveryStage(this.discoveryControlsPort(), record.stage, readChatThreadId(record.threadId));
    if (method === "discovery.qa") return readDiscoveryQa(this.discoveryControlsPort());
    if (method === "brownfield.rescan") return this.brownfieldRescanRpc();
    if (method === "discovery.autopilot") return this.discoveryAutopilotRpc(record);
    if (method === "discovery.rephrase") return this.discoveryRephraseRpc(record);
    if (method === "plan.get") return this.planGetRpc(record);
    if (method === "plan.retry") return this.planRetryRpc(record);
    if (method === "pipeline.stop") {
      await this.requireDiscoveryController().ensureProject();
      return this.requirePipelineOrchestrator().stop();
    }
    if (method === "backups.list" || method === "backups.restore") return this.backupsRpc(method, record);
    if (method === "backups.newer" || method === "backups.restoreNewer") return this.newerDataRpc(method, record);
    if (method === "project.writeState" || method === "project.useHere") {
      await this.requireDiscoveryController().ensureProject();
      const runtimes = this.requireProjectRuntime();
      const projectId = runtimes.activeProjectId();
      if (!projectId) throw new RpcError(RPC_INVALID_REQUEST, "Open a project first.");
      return method === "project.useHere" ? runtimes.useHere(projectId) : runtimes.writeState(projectId);
    }
    if (method === "plan.acceptWarnings") return this.planAcceptWarningsRpc(record);
    if (method === "plan.leaveOutFeature" || method === "plan.changeModel") return this.planChoiceRpc(method, record);
    // Resume is a product feature: checkpoints are always kept and the person can resume interrupted planning.
    if (method === "resume.status") return this.devResumeStatusRpc();
    if (method === "resume.run") return this.devResumeRpc(record);
    if (method === "resume.exportContextBundle") return this.devExportBundleRpc();
    // The old dev.* names and the checkpoint reset stay behind the developer setting.
    if (method.startsWith("dev.") && this.developerModeEnabled()) {
      if (method === "dev.resumeStatus") return this.devResumeStatusRpc();
      if (method === "dev.resume") return this.devResumeRpc(record);
      if (method === "dev.exportContextBundle") return this.devExportBundleRpc();
      if (method === "dev.clearCheckpoints") return this.devClearCheckpointsRpc(record);
    }
    if (method === "build.resume") return this.buildResumeRpc(record);
    if (method === "build.takeEnd") return { end: claimBuildEnd((await this.requireDiscoveryController().ensureProject()).stateDb, conn, Date.now()) };
    if (method === "build.holdEnd") {
      holdBuildEnd((await this.requireDiscoveryController().ensureProject()).stateDb, conn, String(record.id), Date.now());
      return {};
    }
    if (method === "build.endPosted") {
      settleBuildEnd((await this.requireDiscoveryController().ensureProject()).stateDb, String(record.id));
      return { ok: true };
    }
    if (method === "build.waiting" || method === "build.retryTask" || method === "build.leaveOutTask") return this.heldTaskRpc(method, record);
    if (method === "budget.raiseAndResume") return this.raiseCapAndResumeRpc(record);
    if (method === "build.permissionAnswer") return this.buildPermissionAnswerRpc(record);
    if (method === "connections.runtimeProbe") return this.connectionsRuntimeProbeRpc(record);
    if (method === "sweeps.run") return this.sweepsRunRpc(record);
    if (method === "chat.send") return this.sendChat(record);
    if (method.startsWith("quick.")) return this.quickRpc(method, record);
    // Not under "chat.": this answers before the chat has any project.
    if (method === "intake.triage") {
      const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item) => typeof item === "string") : []);
      const history = (Array.isArray(record.history) ? record.history : []) as TriageInput["history"];
      return triageMessage(this.requireModelGateway(), {
        text: typeof record.text === "string" ? record.text : "",
        pending: list(record.pending),
        atCard: record.atCard === true,
        history: history.filter((item) => (item?.role === "user" || item?.role === "assistant") && typeof item.text === "string"),
      });
    }
    if (method === "workspace.scan") return this.workspaceScanRpc(record);
    if (method === "workspace.inspect") {
      const folder = requiredFolder(method, record);
      return inspectPlace(folder, this.requireProjectRuntime().isProject(folder));
    }
    if (method === "workspace.setupGit") {
      const folder = requiredFolder(method, record);
      const found = await inspectPlace(folder, this.requireProjectRuntime().isProject(folder));
      if (found.kind !== "needs_git") throw new RpcError(RPC_INVALID_REQUEST, `workspace.setupGit: nothing to set up in ${folder}`);
      const result = await setUpGit(folder);
      this.gitSection.forget(folder);
      return result;
    }
    if (method === "chat.preview") return this.chatPreviewRpc(record);
    if (method === "offer.claim") return this.offerClaimRpc(record);
    if (method === "humanFix.start") return this.humanFixStartRpc(record);
    if (method === "humanFix.status") return this.humanFixStatusRpc(record);
    if (method === "preview.url") return this.previewUrlRpc();
    if (method === "preview.start") return this.previewStartRpc(record);
    if (method === "preview.pointToFix") return this.previewPointToFixRpc(record);
    if (method === "inbox.list" || method === "inbox.resolve") {
      const runtime = await this.requireDiscoveryController().ensureProject();
      if (method === "inbox.list") return { items: ownerQuestions(runtime.stateDb) };
      const id = typeof record.id === "string" ? record.id : "";
      const resolved =
        record.resolution === "answered"
          ? answerQuestion(runtime.stateDb, id, typeof record.answer === "string" ? record.answer : "", Date.now())
          : null;
      if (resolved === null) throw new RpcError(RPC_INVALID_REQUEST, "that question is not open");
      return { resolved: true, item: resolved };
    }
    if (method === "connections.list") return listConnections(await this.inspectorContext());
    if (method === "connections.catalog") return getConnectionsCatalogRpc(await this.inspectorContext(), record, () => {
      if (!this.stopped) this.publish("connections.updated");
    });
    if (method === "connections.toggle") {
      const res = toggleConnectionRpc(await this.inspectorContext(), record);
      this.publish("connections.updated");
      return res;
    }
    if (method === "connections.remove") {
      const res = removeConnectionRpc(await this.inspectorContext(), record);
      this.publish("connections.updated");
      return res;
    }
    if (method === "connections.setRouting") {
      const res = setConnectionRoutingRpc(await this.inspectorContext(), record);
      this.publish("connections.updated");
      return res;
    }
    if (method === "connections.setGeminiOptIn") {
      const res = setGeminiOptInRpc(await this.inspectorContext(), record);
      this.publish("connections.updated");
      return res;
    }
    if (method === "connections.cliProbe") {
      const reqId = typeof record.cliId === "string" && (SUBSCRIPTION_CLI_IDS as readonly string[]).includes(record.cliId)
        ? [record.cliId as SubscriptionCliId]
        : SUBSCRIPTION_CLI_IDS;
      const clis = await probeAllSubscriptionClis(await this.inspectorContext(), reqId);
      return { clis };
    }
    if (method === "connections.cliLaunchInstall") return launchCliInstallRpc(record);
    if (method === "connections.cliLaunchLogin") return launchCliLoginRpc(await this.inspectorContext(), record);
    if (method === "connections.cliTestTurn") return runCliSmokeTestRpc(await this.inspectorContext(), record);
    if (method === "connections.testTarget") return runTargetSmokeTestRpc(await this.inspectorContext(), record);
    if (method === "connections.cliLogs") {
      const limit = typeof record.limit === "number" ? record.limit : 40;
      return { logs: sharedCliOutputLog.list(limit) };
    }
    if (method === "connections.oauthStart") return startBrowserOAuthRpc(await this.inspectorContext(), record);
    if (method === "connections.oauthStatus") return getOAuthStatusRpc(record);
    if (method === "connections.oauthCancel") return cancelOAuthFlowRpc(record);
    if (method === "budget.status") return this.budgetStatusRpc();
    if (method === "budget.setCap") return this.budgetSetCapRpc(record);
    if (method === "budget.setDailyCap") return this.budgetSetDailyCapRpc(record);
    if (method === "connections.usage") return this.usageReceipts(record);
    if (method === "runProbe") return runProbe(await this.inspectorContext(), record);
    throw new RpcError(RPC_METHOD_NOT_FOUND, `method not found: ${method}`);
  }

  private async mutate(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (method === "build.stop") {
      if (this.opts.simTask) {
        const stopped = this.task.stop();
        if (stopped) this.publish("task.state");
        return { stopped, state: this.task.view(this.windowCount()).state };
      }
      const coordinator = this.requireBuildCoordinator();
      const active = this.projectRuntime?.activeProject() ?? null;
      const wasRunning = coordinator.isRunning || coordinator.isPaused || (active !== null && quickChangeRunning(active.projectId));
      await coordinator.stop(active, "rpc:build.stop");
      return { stopped: true, state: "STOPPED", wasRunning };
    }
    if (method === "build.start") {
      // A build's own probe runs after the startup probe has stored its result, so the two never race.
      await this.awaitStartupProbesBounded();
      if (this.opts.simTask) {
        if (this.task.current() !== "ACCEPTED" && !this.task.isActive()) {
          this.task.begin(this.opts.simStepMs, () => this.publish("task.state"));
        }
        return { started: true, state: this.task.view(this.windowCount()).state };
      }
      const runtime = await this.requireDiscoveryController().ensureProject();
      // Start build and /build are the person's Resume: a reopened project does not ask for a second one.
      if (!this.requireBuildCoordinator().isRunning) await this.requireSteeringHandler().resumeBuild(runtime, { action: "Resume" }, async () => undefined);
      this.requireSteeringHandler().assertCanStartBuild(runtime);
      const gate = new ApprovalGateStore(runtime.stateDb);
      const decision = gate.canStartBuild();
      if (!decision.allowed) {
        throw new RpcError(RPC_INVALID_REQUEST, decision.reason);
      }
      requirePlanTasks(runtime.stateDb);
      const coordinator = this.requireBuildCoordinator();
      const words = typeof params.crew === "string" ? params.crew.split(/\s+/).filter(Boolean) : [];
      if (words.includes("allow-internet")) runtime.stateDb.setMeta(META_NETWORK_ALLOWED, "true");
      const { enforcing } = await this.sandboxDetector.detect();
      const refusal = networkRefusal(enforcing.tier, runtime.stateDb.getMeta(META_NETWORK_ALLOWED) === "true");
      if (refusal !== null) throw new RpcError(RPC_INVALID_REQUEST, refusal);
      // `/build install` allows this project's packages to be downloaded; the other words choose the agents.
      if (words.includes("install")) runtime.stateDb.setMeta(META_PACKAGE_INSTALL, "allowed");
      const crew = words.filter((word) => word !== "install" && word !== "allow-internet").join(" ");
      if (crew.length > 0) {
        const broker = this.requireBundle().broker;
        try {
          broker.setSetting(BUILD_CREW_SETTING, JSON.stringify(parseBuildCrew(crew, readBuildCrew(broker))));
        } catch (error) {
          throw new RpcError(RPC_INVALID_REQUEST, error instanceof Error ? error.message : "invalid build settings");
        }
      }
      // "Started" is answered only after the checks pass (N8, N10).
      try {
        await preflightBuild(runtime.workspaceDir, preflightPorts(coordinator, runtime, this.opts.buildRunOptions));
      } catch (error) {
        if (!(error instanceof BuildBlockedError)) throw error;
        throw new RpcError(RPC_INVALID_REQUEST, error.message);
      }
      this.backupBefore(runtime, "build");
      // Write-ahead claim: a crash leaves it open, and the next start reports the build as waiting for Resume.
      const claims = new RunClaimStore(runtime.stateDb);
      const claim = claims.open({
        projectId: runtime.projectId,
        kind: "build_run",
        opId: typeof params.op_id === "string" ? params.op_id : null,
      });
      const finish = (outcome: "complete" | "failed"): void => {
        if (!this.stopped) this.releaseClaim(claims, claim, outcome);
      };
      if (params.wait === true) {
        try {
          const result = await coordinator.startBuild(runtime, this.opts.buildRunOptions);
          finish("complete");
          return result;
        } catch (error) {
          finish("failed");
          throw error;
        }
      }
      void coordinator
        .startBuild(runtime, this.opts.buildRunOptions)
        .then(() => finish("complete"))
        .catch((err) => {
          finish("failed");
          this.log("error", "build coordinator run failed", {
            cause: err instanceof Error ? err.message : "unknown",
          });
        });
      return { started: true, state: "building" };
    }
    if (method === "build.pauseAll") {
      if (this.opts.simTask) {
        const paused = this.task.pause();
        if (paused) this.publish("task.state");
        return { paused, state: this.task.view(this.windowCount()).state };
      }
      const coordinator = this.requireBuildCoordinator();
      const active = this.projectRuntime?.activeProject() ?? null;
      const wasRunning = coordinator.isRunning || (active !== null && quickChangeRunning(active.projectId));
      // With nothing going, nothing is marked paused.
      if (!wasRunning) return { paused: false, state: "IDLE", wasRunning };
      await coordinator.pauseAll(active, "rpc:build.pauseAll");
      return { paused: true, state: "PAUSED", wasRunning };
    }
    if (method === "daemon.parkAndExit" || method === "daemon.shutdown") {
      return { accepted: true, pid: process.pid };
    }
    throw new RpcError(RPC_METHOD_NOT_FOUND, `method not found: ${method}`);
  }

  private telemetryDb(): TelemetryDb {
    if (this.telemetryOverride) return this.telemetryOverride;
    const active = this.projectRuntime?.activeProject();
    if (active) return active.telemetryDb;
    return this.requireBundle().telemetry;
  }

  private canvasSessionValue: CanvasDaemonSession | null = null;

  private canvasSession(): CanvasDaemonSession {
    // The canvas belongs to the project of the call (or the foreground one); the m1 bundle is only a
    // fallback for the simulated task. Each project keeps its own session in projectCanvasSessions.
    const runtime = this.projectRuntime?.activeProject();
    if (runtime) return this.canvasSessionForProject(runtime);
    if (this.canvasSessionValue) return this.canvasSessionValue;
    const bundle = this.requireBundle();
    this.canvasSessionValue = openCanvasDaemonSession({
      state: bundle.project,
      profileDir: this.opts.profileDir,
    });
    return this.canvasSessionValue;
  }

  private async taskDetailRpc(params: Record<string, unknown>): Promise<unknown> {
    const taskId = typeof params.taskId === "string" ? params.taskId : "";
    if (taskId.length === 0) throw new RpcError(RPC_INVALID_REQUEST, "taskId required");
    const runtime = await this.requireDiscoveryController().ensureProject();
    const db = asSqlDb(runtime.stateDb);
    return readTaskDetail({ all: (sql, args) => db.prepare(sql).all(...args) as Record<string, unknown>[] }, runtime.workspaceDir, taskId);
  }

  /** `task.log {artifactId, offset}`: one part of a check's saved output, for the task drawer. */
  private async taskLogRpc(params: Record<string, unknown>): Promise<unknown> {
    const runtime = await this.requireDiscoveryController().ensureProject();
    const artifactId = typeof params.artifactId === "string" ? params.artifactId : "";
    try {
      return await readCheckLog(projectDataDirOf(runtime), artifactId, typeof params.offset === "number" ? params.offset : 0);
    } catch (error) {
      this.log("warn", "task.log_unreadable", { artifactId: artifactId.slice(0, 80), error: error instanceof Error ? error.message : "unknown" });
      throw new RpcError(RPC_INVALID_REQUEST, "That check's output is no longer saved.");
    }
  }

  private diagnosticsContext(): DiagnosticsContext {
    const paths = this.integrationContext();
    return {
      profileDir: this.opts.profileDir,
      logFile: logFilePath(this.opts.profileDir),
      stateDbPath: paths.statePath,
      globalDbPath: paths.globalPath,
      telemetryPath: this.telemetryDb().filePath,
      pipeRoundTrip: () => pipeRoundTrip(this.opts.pipePath),
      appVersion: this.opts.daemonVersion,
      token: this.token,
    };
  }

  private integrationContext() {
    const bundle = this.requireBundle();
    // Diagnostics and migration effects describe the project the user is actually in; the m1 bundle
    // path is only right when no project runtime exists.
    const active = this.projectRuntime?.activeProject() ?? null;
    return {
      profileDir: this.opts.profileDir,
      appVersion: this.opts.daemonVersion,
      statePath: active?.stateDbPath ?? bundle.statePath,
      globalPath: bundle.globalPath,
      canvasSession: () => this.canvasSession(),
      telemetry: () => this.telemetryDb(),
      replaceTelemetry: (next: TelemetryDb) => {
        this.telemetryOverride = next;
      },
      pauseBuild: () => {
        if (this.task.stop()) this.publish("task.state");
        // A real build keeps its own coordinator state; lifecycle pause must reach it too.
        void this.buildCoordinator?.pauseAll(null, "lifecycle_pause").catch(() => undefined);
      },
      resourceTelemetry: this.resourceTelemetry,
    };
  }

  /**
   * Runs a combination call in the project it names, so a panel pinned to one project never audits the one in front.
   * A name harnessd cannot open keeps the old meaning: the foreground project, with the name stored as given.
   */
  private async combinationRpc(method: string, record: Record<string, unknown>): Promise<CombinationDispatch> {
    const run = (): CombinationDispatch => handleCombinationMethod(method, record, this.combinationContext());
    const named = typeof record.projectId === "string" && record.projectId.length > 0 ? record.projectId : null;
    if (named === null) return run();
    let resolved: string | null = null;
    try {
      resolved = await this.resolveCallProject(method, named);
    } catch {
      return run();
    }
    return resolved === null ? run() : runInProject(resolved, async () => run());
  }

  private combinationContext(): CombinationRpcContext {
    const bundle = this.requireBundle();
    const active = this.projectRuntime?.activeProject() ?? null;
    return {
      profileDir: this.opts.profileDir,
      projectId: active?.projectId ?? M1_PROJECT_ID,
      ...(active?.workspaceDir ? { workspaceDir: active.workspaceDir } : {}),
      stateDb: active?.stateDb ? asSqlDb(active.stateDb) : bundle.stateDb,
      emitOutboxEvents: (events) => this.publishBusEvents(events),
    };
  }

  /** `build.pauseProject {projectId}`: pauses this project only. Its own coordinator and sessions; no fallback to the foreground project. */
  private async pauseProjectRpc(record: Record<string, unknown>): Promise<unknown> {
    const projectId = typeof record.projectId === "string" ? record.projectId.trim() : "";
    if (projectId.length === 0) throw new RpcError(RPC_INVALID_REQUEST, "projectId required: a pause names one project");
    const resolved = await this.resolveCallProject("build.pauseProject", projectId);
    if (resolved === null) throw new RpcError(RPC_INVALID_REQUEST, "project is not open");
    return runInProject(resolved, async () => {
      const build = this.buildCoordinator;
      if (!build) throw new RpcError(RPC_INTERNAL_ERROR, "build coordinator is not ready");
      await build.pauseAll(this.projectRuntime?.activeProject() ?? null, "rpc:build.pauseProject");
      return { paused: true, projectId: resolved, state: "PAUSED" };
    });
  }

  /** `planning.effort.get`: each stage's chosen level, its built-in default, and the levels on offer. */
  private planningEffortBody(): unknown {
    const chosen = readPlanningEffort(this.requireBundle().broker);
    return {
      levels: [...PLANNING_EFFORT_LEVELS],
      webLookUp: readWebLookUp(this.requireBundle().broker),
      stages: PLANNING_EFFORT_STAGES.map((stage) => ({
        stage,
        effort: chosen[stage] ?? defaultEffortForRole(REPRESENTATIVE_ROLE[stage]),
        default: defaultEffortForRole(REPRESENTATIVE_ROLE[stage]),
        chosen: chosen[stage] !== undefined,
      })),
    };
  }

  /** `budget.status`: the project's spend against its cap, whether builds are parked for budget, and the allowance. */
  private async budgetStatusRpc(): Promise<unknown> {
    const gateway = this.modelGateway;
    if (!gateway) throw new RpcError(RPC_INTERNAL_ERROR, "model gateway is not ready");
    const started = performance.now();
    const summary = gateway.routingSummary();
    const summaryMs = performance.now() - started;
    const daily = this.buildCoordinator?.checkGlobalDailySpendCap(Date.now()) ?? null;
    const dailyMs = performance.now() - started - summaryMs;
    // A slow status call names its slow step, so a stall is never a mystery again.
    if (summaryMs + dailyMs > 100) this.log("warn", "budget.status.slow_steps", { summaryMs: Math.round(summaryMs), dailyMs: Math.round(dailyMs) });
    return {
      ...budgetStatusBody({
        spentMicroUsd: summary.spentMicroUsd,
        reservedMicroUsd: summary.reservedMicroUsd,
        capMicroUsd: summary.capMicroUsd,
        daily,
        nowMs: Date.now(),
      }),
      allowancePct: this.allowancePctFor(summary.activeProvider),
    };
  }

  /** `budget.setCap {capMicroUsd}`: raises or sets the project cap and stores it, so it survives a restart. */
  private async budgetSetCapRpc(record: Record<string, unknown>): Promise<unknown> {
    const gateway = this.modelGateway;
    if (!gateway) throw new RpcError(RPC_INTERNAL_ERROR, "model gateway is not ready");
    let cap: number;
    try {
      cap = parseBudgetCapRequest(record);
    } catch (error) {
      throw new RpcError(RPC_INVALID_REQUEST, error instanceof Error ? error.message : "invalid cap");
    }
    gateway.setBudgetCapMicroUsd(cap);
    this.requireBundle().broker.setSetting(BUDGET_CAP_SETTING, cap);
    return this.budgetStatusRpc();
  }

  /** `budget.setDailyCap {capMicroUsd}`: sets the daily spend cap on every open project's coordinator, and stores it. */
  private async budgetSetDailyCapRpc(record: Record<string, unknown>): Promise<unknown> {
    let cap: number;
    try {
      cap = parseBudgetCapRequest(record);
    } catch (error) {
      throw new RpcError(RPC_INVALID_REQUEST, error instanceof Error ? error.message : "invalid cap");
    }
    for (const context of this.contexts?.all() ?? []) context.build.setGlobalDailySpendCapMicroUsd(cap);
    this.requireBundle().broker.setSetting(BUDGET_DAILY_CAP_SETTING, cap);
    return this.budgetStatusRpc();
  }

  /**
   * The allowance percentage for the connection the active provider uses (`conn-<provider>`, the id the build loop
   * paces under). Never waits: it returns the last reading at once, and refreshes it in the background at most every 30 s.
   */
  private allowancePctFor(provider: string | null): number | null {
    const build = this.buildCoordinator;
    if (!provider || !build) return null;
    const connectionId = `conn-${provider}`;
    const { pct, due } = this.allowanceReadings.peek(connectionId);
    if (due && this.allowanceReadings.markPending(connectionId)) {
      const projectId = scopedProjectId() ?? this.projectRuntime?.foregroundProjectId() ?? NO_PROJECT_CONTEXT;
      void this.refreshAllowance(build, projectId, connectionId, provider);
    }
    return pct;
  }

  private async refreshAllowance(build: BuildCoordinator, projectId: string, connectionId: string, provider: string): Promise<void> {
    let pct: number | null = null;
    try {
      const bridge = build.getAllowancePacing(projectId);
      await bridge.ensureConnection(connectionId, provider);
      pct = allowancePctFromTelemetry(await bridge.controller.telemetry(connectionId));
    } catch (error) {
      this.log("warn", "allowance reading failed", { connectionId, cause: error instanceof Error ? error.message : "unknown" });
    }
    this.allowanceReadings.settle(connectionId, pct);
  }

  /** Where the desktop updater looks for running builds. EF_BUILD_ACTIVITY_FILE overrides the default (F21). */
  private buildActivityPath(): string {
    return process.env.EF_BUILD_ACTIVITY_FILE || path.join(os.homedir(), ".local", "state", "ef-harness", "build-activity.json");
  }

  private startBuildActivity(): void {
    this.buildActivityTimer = setInterval(() => this.writeBuildActivity(), 2_000);
    this.buildActivityTimer.unref();
  }

  private stopBuildActivity(): void {
    if (this.buildActivityTimer) clearInterval(this.buildActivityTimer);
    this.buildActivityTimer = null;
    // Write idle once on the way out so the updater never reads a leftover busy count.
    if (this.buildActivityLast > 0) this.writeBuildActivity(0);
  }

  private writeBuildActivity(forced?: number): void {
    const builds = forced ?? (this.contexts?.all() ?? []).filter((context) => context.build.isRunning).length;
    // Idle is not written: a missing or stale file already reads as no builds.
    if (builds === 0 && this.buildActivityLast === 0) return;
    this.buildActivityLast = builds;
    const file = this.buildActivityPath();
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ active: builds > 0, builds, at: Date.now() }));
      fs.renameSync(tmp, file);
    } catch (error) {
      this.log("warn", "build activity write failed", { cause: error instanceof Error ? error.message : "unknown" });
    }
  }

  private statusBody(): unknown {
    const view = this.task.view(this.windowCount());
    // Fusion M1: a build in any project keeps the daemon busy, not only the foreground one.
    const anyBuild = (this.contexts?.all() ?? []).some((context) => context.build.isRunning);
    return {
      daemonVersion: this.opts.daemonVersion,
      pid: process.pid,
      pipe: this.opts.pipePath,
      sandbox: view.sandbox,
      windows: this.windowCount(),
      // Where the event stream stands, so a client can subscribe from "now" without a snapshot (which would open
      // a project when none is open yet).
      latestSeq: this.latestSeq(),
      streamEpoch: this.epoch,
      anyBuildRunning: anyBuild,
      // The simulated task is not the whole story: a real build or a running pipeline stage means the
      // daemon is busy, and the shell enables Pause/Stop from this field.
      buildRunning: this.buildCoordinator?.isRunning === true,
      pipelineRunning: (this.pipelineOrchestrator as { inFlight?: unknown } | null)?.inFlight != null,
      activeTasks:
        this.opts.simTask && this.task.isActive()
          ? 1
          : this.buildCoordinator?.isRunning === true
            ? 1
            : 0,
      state: view.live ? view.state : this.buildCoordinator?.isRunning === true ? "BUILDING" : "IDLE",
      m1Degraded: this.m1DegradedMessage,
    };
  }

  private previewSnapshotSection(runtime: ActiveProjectRuntime): Record<string, unknown> {
    const runner = this.previewRunners.get(runtime.projectId);
    if (!runner) {
      return { state: "idle", mode: null, port: null, url: null, origin: null, path: "/", pill: null, banner: null };
    }
    const snap = runner.snapshot();
    return {
      state: snap.state,
      mode: snap.mode,
      port: snap.port,
      url: snap.url,
      origin: snap.origin,
      path: snap.path,
      pill: snap.pill,
      banner: snap.banner,
      worktreePath: snap.worktreePath,
      commitSha: snap.commitSha,
    };
  }

  private async previewUrlRpc(): Promise<unknown> {
    const runtime = await this.requireDiscoveryController().ensureProject();
    return this.previewSnapshotSection(runtime);
  }

  private async previewStartRpc(params: Record<string, unknown>): Promise<unknown> {
    const runtime = await this.requireDiscoveryController().ensureProject();
    let runner = this.previewRunners.get(runtime.projectId);
    const explicit = typeof params.command === "string" && params.command.trim().length > 0;
    if (!explicit) runner = (await this.projectDevServer(runtime, runner)) ?? runner;
    if (!runner && typeof params.command === "string" && explicit) {
      const dataDir = path.join(this.opts.profileDir, "preview", runtime.projectId);
      const wtRoot = typeof params.wtRoot === "string" ? params.wtRoot : path.join(this.opts.profileDir, "wt");
      const headSha = typeof params.headSha === "string" ? params.headSha : "HEAD";
      runner = createLivePreviewDaemonRunner({
        projectId: runtime.projectId,
        dataDir,
        wtRoot,
        developerCheckoutPath: runtime.workspaceDir,
        workerSlotPath: runtime.workspaceDir,
        commits: {},
        headSha,
        target: {
          kind: "web",
          command: params.command,
          args: Array.isArray(params.args) ? params.args.filter((a): a is string => typeof a === "string") : [],
        },
      });
      this.previewRunners.set(runtime.projectId, runner);
    }
    if (!runner) {
      return { state: "idle", url: null, reason: "EF found no web app to run in this folder. If the build is not in your folder yet, put it there from the Ship tab first." };
    }
    const routePath = typeof params.path === "string" ? params.path : undefined;
    const snap = await runner.openPreview({
      reason: "tab",
      ...(routePath !== undefined ? { path: routePath } : {}),
    });
    this.publishBusEvents([{ type: "preview.updated", payload: snap as unknown as Record<string, unknown> }]);
    return snap;
  }

  /** The project's own dev server, when `.ef/project.yaml` or package.json says how to run it. */
  private async projectDevServer(
    runtime: ActiveProjectRuntime,
    current: LivePreviewDaemonRunner | ProjectDevServer | undefined,
  ): Promise<ProjectDevServer | null> {
    if (current && !(current instanceof ProjectDevServer)) return null;
    const target = await devTargetOf(runtime.workspaceDir, projectDataDirOf(runtime));
    if (target === null) return null;
    if (current?.serves(target)) return current;
    await current?.quitHarness();
    const server = new ProjectDevServer(target, path.join(this.opts.profileDir, "preview", runtime.projectId), (snapshot) =>
      this.publishBusEvents([{ type: "preview.updated", payload: { ...snapshot } }]),
    );
    this.previewRunners.set(runtime.projectId, server);
    return server;
  }

  private async previewPointToFixRpc(params: Record<string, unknown>): Promise<unknown> {
    const runtime = await this.requireDiscoveryController().ensureProject();
    const instruction = typeof params.instruction === "string" ? params.instruction.trim() : "";
    const target = typeof params.target === "string" ? params.target : "preview-element";
    if (instruction.length === 0) {
      throw new RpcError(RPC_INVALID_REQUEST, "pointToFix instruction must not be empty");
    }
    const opId =
      typeof params.op_id === "string" && params.op_id.trim().length > 0
        ? params.op_id.trim()
        : `ptf-${crypto.randomUUID()}`;
    const steering = await this.requireSteeringHandler().handleChatMessage(runtime, instruction, target, opId);
    this.publishBusEvents([
      {
        type: "preview.pointToFix.routed",
        payload: {
          projectId: runtime.projectId,
          target,
          selector: typeof params.selector === "string" ? params.selector : null,
          efSource: typeof params.efSource === "string" ? params.efSource : null,
          routed: steering.routed,
        },
      },
    ]);
    return {
      accepted: true,
      routed: steering.routed,
      reply: steering.reply,
      steering,
    };
  }

  private canvasSessionForProject(runtime: ActiveProjectRuntime): CanvasDaemonSession {
    const existing = this.projectCanvasSessions.get(runtime.projectId);
    if (existing) return existing;
    const session = openCanvasDaemonSession({
      state: runtime.stateDb,
      profileDir: this.opts.profileDir,
    });
    this.projectCanvasSessions.set(runtime.projectId, session);
    return session;
  }

  private readonly gitSection = createGitSectionReader((args, cwd) => execGit({ args: [...args], cwd, timeoutMs: 3_000 }));

  /** Sends changed parts of the screen as they happen, so the page never needs a reload to be current. */
  private readonly sectionPublisher = new SectionPublisher({
    build: (projectId, section) => this.buildSection(projectId, section),
    publish: (patch) =>
      this.broadcastEvents([
        {
          seq: this.latestSeq(),
          id: crypto.randomUUID(),
          type: STATE_PATCH_EVENT,
          payload: { ...patch },
          ephemeral: true,
          projectId: patch.projectId,
        },
      ]),
  });

  /** Plain-words history of each project, kept beside its database. */
  private readonly activityFeed = new ActivityFeed({
    namesFor: (projectId) =>
      runInProject(projectId, () => {
        const project = this.projectRuntime?.activeProject();
        if (!project || project.projectId !== projectId) return null;
        const plan = readPersistedPlan(project.stateDb);
        return {
          task: (id) => plan.tasks.find((task) => task.taskId === id)?.title,
          feature: (id) => plan.features.find((feature) => feature.id === id)?.title,
        };
      }),
    fileFor: (projectId) =>
      runInProject(projectId, () => {
        const summary = this.projectRuntime?.activeProjectSummary();
        return summary && summary.projectId === projectId ? path.join(path.dirname(summary.stateDbPath), "activity.jsonl") : null;
      }),
    publish: (projectId, item) =>
      this.broadcastEvents([
        { seq: this.latestSeq(), id: crypto.randomUUID(), type: ACTIVITY_ITEM_EVENT, payload: { projectId, item }, ephemeral: true, projectId },
      ]),
  });

  private buildSection(projectId: string, section: PatchSection): unknown {
    if (this.stopped) return undefined;
    return runInProject(projectId, () => {
      const runtime = this.projectRuntime?.activeProject();
      if (!runtime || runtime.projectId !== projectId) return undefined;
      const sources = this.sectionSources(runtime);
      return sources ? buildPatchSection(sources, section) : undefined;
    });
  }

  private sectionSources(runtime: ActiveProjectRuntime): SectionSources | null {
    const { buildCoordinator: coordinator, pipelineOrchestrator: orchestrator, steeringHandler: steering } = this;
    if (!coordinator || !orchestrator || !steering) return null;
    return {
      runtime,
      summary: this.requireProjectRuntime().activeProjectSummary(),
      boardDb: this.opts.simTask ? this.requireState() : asSqlDb(runtime.stateDb),
      sectionDb: asSqlDb(runtime.stateDb),
      coordinator,
      orchestrator,
      steering,
      models: () => this.requireModelGateway().routingSummary(),
      git: (workspaceDir) => this.gitSection.read(workspaceDir),
    };
  }

  private async snapshot(): Promise<unknown> {
    // The runtime section reads the startup probe's stored result, so wait for it rather than report an empty probe.
    await this.awaitStartupProbesBounded();
    const view = this.task.view(this.windowCount());
    if (Buffer.byteLength(JSON.stringify(view), "utf8") > SNAPSHOT_SECTION_MAX_BYTES) {
      throw new RpcError(RPC_INVALID_REQUEST, "snapshot section exceeds 2 MB");
    }
    const controller = this.requireDiscoveryController();
    const projectRuntime = this.requireProjectRuntime();
    const modelGateway = this.requireModelGateway();
    const orchestrator = this.requirePipelineOrchestrator();
    const coordinator = this.requireBuildCoordinator();
    const steering = this.requireSteeringHandler();
    const runtime = await controller.ensureProject();
    const activeProject = projectRuntime.activeProjectSummary();
    const boardDb: SqlDb = this.opts.simTask ? this.requireState() : asSqlDb(runtime.stateDb);
    const sandboxStatus = await this.probeProjectSandbox(runtime);
    const payload = {
      as_of_seq: this.latestSeq(),
      stream_epoch: this.epoch,
      sections: {
        m1: view,
        sandbox: sandboxStatus,
        board: readBoardProjection(boardDb, coordinator.boardLive(runtime.projectId)),
        chat: { messages: controller.listChatMessages() },
        project: projectSection(activeProject),
        discovery: controller.snapshotSectionSync(),
        models: modelGateway.routingSummary(),
        plan: orchestrator.planSnapshotSection(runtime),
        planPreview: orchestrator.planPreviewSnapshotSection(runtime),
        runtime: coordinator.runtimeSnapshotSection(runtime),
        work: workSection(orchestrator, coordinator, runtime.stateDb),
        governor: governorSection(coordinator),
        inbox: needsSection(runtime, coordinator),
        combination: readCombinationSnapshot(asSqlDb(runtime.stateDb), runtime.projectId),
        revs: this.sectionPublisher.revisionsFor(runtime.projectId),
        steering: steering.steeringSnapshotSection(runtime),
        welcomeBack: steering.welcomeBackSnapshotSection(runtime),
        architecture: this.canvasSessionForProject(runtime).architectureSnapshot(),
        preview: this.previewSnapshotSection(runtime),
        git: activeProject?.workspaceDir ? await this.gitSection.read(activeProject.workspaceDir) : null,
        liveActivity: (() => {
          const pid = activeProject?.projectId ?? runtime.projectId;
          if (activeProject?.workspaceDir) {
            this.liveActivity.attachProjectWorkspace(pid, activeProject.workspaceDir);
          }
          return this.liveActivity.snapshot(pid);
        })(),
        xray: readBrownfieldXray(runtime.stateDb),
        assumptions: assumptionsSection(runtime.stateDb),
        auditProof: auditProofSection(runtime.stateDb),
        devResume: new ResumeController(projectRuntime, orchestrator, coordinator).summary(
          orchestrator.isRunning() || coordinator.isRunning,
        ),
      },
      nextCursor: null,
    };
    this.compactSnapshotForFrame(payload);
    // The snapshot is one channel 0 reply: trim its largest lists until it fits the frame budget, and log what was trimmed.
    const fit = fitSectionsToBudget(payload.sections, Math.floor(JSON_IPC_MAX_BYTES * 0.85));
    if (fit.trims.length > 0) this.log("warn", "snapshot.trimmed_for_frame_budget", { trims: fit.trims, bytes: fit.bytes });
    if (!fit.fits) this.log("warn", "snapshot.over_frame_budget", { bytes: fit.bytes });
    return payload;
  }

  private compactSnapshotForFrame(payload: object): void {
    const budget = Math.floor(JSON_IPC_MAX_BYTES * 0.85);
    const live = (payload as { sections?: { liveActivity?: { thinkingBlocks?: Array<{ status?: string; reasoningText?: string }> } } }).sections
      ?.liveActivity;
    const blocks = live?.thinkingBlocks;
    if (!blocks) return;
    const measure = (): number => Buffer.byteLength(JSON.stringify(payload), "utf8");
    if (measure() <= budget) return;
    let stripped = 0;
    for (const block of blocks) {
      if (measure() <= budget) break;
      if (block.status === "thinking" || !block.reasoningText) continue;
      block.reasoningText = "";
      stripped += 1;
    }
    this.log("warn", "snapshot.compacted_for_frame_budget", { bytes: measure(), budget, stripped });
  }

  private async openProjectRpc(params: Record<string, unknown>): Promise<unknown> {
    const parsed = ProjectOpenParamsSchema.parse(withoutOperation(params));
    const runtime = await this.requireProjectRuntime().openProject(parsed);
    // The rest runs in the opened project's scope (fusion M1): it is the foreground now, but a later switch
    // must not redirect what this call started.
    return runInProject(runtime.projectId, async () => {
      if (!this.recoveredProjects.has(runtime.projectId)) this.recoverProject(runtime);
      // Opening never scans the folder or starts the brownfield services: a read runs only on `workspace.scan`.
      const welcomeBack = this.requireSteeringHandler().reconcileOnOpen(runtime);
      const controller = this.requireDiscoveryController();
      const active = this.requireProjectRuntime().activeProjectSummary();
      return {
        project: active ?? {
          projectId: runtime.projectId,
          workItemId: runtime.workItemId,
          workspaceDir: runtime.workspaceDir,
          title: runtime.title,
          phase: runtime.phase,
        },
        discovery: controller.snapshotSectionSync(),
        welcomeBack,
      };
    });
  }

  private async createProjectRpc(params: Record<string, unknown>): Promise<unknown> {
    const parsed = ProjectCreateParamsSchema.parse(withoutOperation(params));
    const runtime = await this.requireProjectRuntime().createProject({
      workspaceDir: parsed.workspaceDir,
      title: parsed.title,
      ...(parsed.workItemId !== undefined ? { workItemId: parsed.workItemId } : {}),
      ...(parsed.separate === true ? { separate: true } : {}),
      ...(parsed.inPlace === true ? { inPlace: true } : {}),
    });
    // The rest runs in the opened project's scope (fusion M1): it is the foreground now, but a later switch
    // must not redirect what this call started.
    return runInProject(runtime.projectId, async () => {
      this.liveActivity.reset(runtime.projectId);
      // Creating never scans the folder either (see openProjectRpc), except where the owner put a project on their files.
      const existingCode =
        parsed.inPlace === true && classifyWorkspace(runtime.workspaceDir) === "crowded" ? await this.readOwnCode(runtime) : undefined;
      const welcomeBack = this.requireSteeringHandler().reconcileOnOpen(runtime);
      const controller = this.requireDiscoveryController();
      const active = this.requireProjectRuntime().activeProjectSummary();
      return {
        ...(existingCode !== undefined ? { existingCode } : {}),
        project: active ?? {
          projectId: runtime.projectId,
          workItemId: runtime.workItemId,
          workspaceDir: runtime.workspaceDir,
          title: runtime.title,
          phase: runtime.phase,
        },
        discovery: controller.snapshotSectionSync(),
        welcomeBack,
      };
    });
  }

  /** Closing a project under its own build or planning would take its records away mid-step. */
  private requireIdleProject(projectId: string, what: "archive" | "remove"): void {
    const context = this.contexts?.peek(projectId);
    if (context && (context.build.isRunning || context.pipeline.isRunning())) {
      throw new RpcError(RPC_INVALID_REQUEST, `This project is still working. Stop it first, then ${what} it.`);
    }
  }

  /** A project put away must leave no preview running and no canvas holding its files. */
  private async closeProjectSessions(projectId: string): Promise<void> {
    const runner = this.previewRunners.get(projectId);
    if (runner) {
      await runner.quitHarness().catch(() => undefined);
      this.previewRunners.delete(projectId);
    }
    const canvas = this.projectCanvasSessions.get(projectId);
    if (canvas) {
      await canvas.close().catch(() => undefined);
      this.projectCanvasSessions.delete(projectId);
    }
  }

  private async archiveProjectRpc(params: Record<string, unknown>, archive: boolean): Promise<unknown> {
    const requested = typeof params.projectId === "string" && params.projectId.trim().length > 0 ? params.projectId.trim() : null;
    const projectId = requested ?? this.projectRuntime?.activeProjectId() ?? null;
    if (!projectId) throw new RpcError(RPC_INVALID_REQUEST, "projectId is required");
    const broker = this.requireBundle().broker;
    if (archive) this.requireIdleProject(projectId, "archive");
    broker.setProjectArchived(projectId, archive);
    let closedContext = false;
    if (archive) {
      closedContext = (await this.contexts?.closeProject(projectId)) ?? false;
      this.projectRuntime?.closeProject(projectId);
      await this.closeProjectSessions(projectId);
    }
    return { projectId, archived: archive, closedContext };
  }

  private async deleteProjectRpc(params: Record<string, unknown>): Promise<unknown> {
    const requested = typeof params.projectId === "string" && params.projectId.trim().length > 0 ? params.projectId.trim() : null;
    const projectId = requested ?? this.projectRuntime?.activeProjectId() ?? null;
    if (!projectId) throw new RpcError(RPC_INVALID_REQUEST, "projectId is required");
    this.requireIdleProject(projectId, "remove");
    await this.contexts?.closeProject(projectId);
    this.projectRuntime?.closeProject(projectId);
    await this.closeProjectSessions(projectId);
    const broker = this.requireBundle().broker;
    const removedLinks = broker.deleteEfLink({ efProjectId: projectId });
    broker.setProjectStatus(projectId, "removed");
    const deleteStateDb = params.deleteStateDb !== false;
    let removedStateDb = false;
    if (deleteStateDb) {
      const dbPath = resolveProjectPaths(projectId, this.opts.profileDir).databasePath;
      if (fs.existsSync(dbPath)) {
        fs.rmSync(dbPath, { force: true });
        fs.rmSync(`${dbPath}-wal`, { force: true });
        fs.rmSync(`${dbPath}-shm`, { force: true });
        removedStateDb = true;
      }
    }
    return { projectId, deleted: true, removedLinks, removedStateDb };
  }

  /** The folder's repository and state database, for the read-only undo inventory (`undo.list`, `undo.preview`). */
  private async undoRpcPort(): Promise<UndoRpcPort> {
    const runtime = await this.requireDiscoveryController().ensureProject();
    return {
      repo: runtime.workspaceDir,
      stateFile: resolveProjectPaths(runtime.projectId, this.opts.profileDir).databasePath,
    };
  }

  private async undoPreviewRpc(params: Record<string, unknown>): Promise<unknown> {
    const featureId = typeof params.featureId === "string" ? params.featureId.trim() : "";
    if (featureId.length === 0) throw new RpcError(RPC_INVALID_REQUEST, "undo.preview requires featureId");
    return previewFeatureUndo(await this.undoRpcPort(), featureId);
  }

  /** The window's discovery controls read and drive the same controller the chat uses. */
  private discoveryControlsPort(): DiscoveryControlsPort {
    const controller = this.requireDiscoveryController();
    return {
      ensureProject: () => controller.ensureProject(),
      buildDepthRuntime: (runtime, catalogData, threadId) => controller.buildDepthRuntime(runtime, catalogData, "", threadId),
      readActiveCard: () => controller.readActiveCard(),
    };
  }

  /**
   * The owner put this project on a folder that has code, which answers "read my existing code": record that answer, read
   * the folder once, and start the pass that looks for problems (its tests run only on copies, in the sandbox). A read
   * that fails leaves the project as it is, and the answer recorded.
   */
  private async readOwnCode(runtime: ActiveProjectRuntime): Promise<string | undefined> {
    recordExistingCodeChoice(runtime, { kind: "read_existing", path: runtime.workspaceDir });
    offerUserDocuments(runtime.stateDb, findUserDocuments(runtime.workspaceDir));
    try {
      const scanned = await scanExistingCodeFolder({
        scanPath: runtime.workspaceDir,
        run: (target) =>
          runWorkspaceScan({ runtime, canvasSession: this.canvasSessionForProject(runtime), emit: this.brownfieldEmit(), scanPath: target }),
      });
      if (scanned.kind !== "summary") return undefined;
      runtime.stateDb.setMeta(META_EXISTING_CODE_SUMMARY, scanned.text);
      this.brownfieldServices.start(runtime, this.brownfieldEmit());
      return scanned.text;
    } catch (error) {
      this.log("warn", "reading the chosen folder failed", { error: error instanceof Error ? error.message : String(error) });
      return undefined;
    }
  }

  /**
   * `workspace.scan {path}`: the one explicit brownfield read (the discovery question asks for it; opening never does). The
   * path must be an existing folder. See runWorkspaceScan for the bounds (skips, 20k files, 10 s, partial result).
   */
  private async workspaceScanRpc(params: Record<string, unknown>): Promise<unknown> {
    const requested = typeof params.path === "string" ? params.path.trim() : "";
    if (requested.length === 0) throw new RpcError(RPC_INVALID_REQUEST, "workspace.scan requires a path");
    const scanPath = path.resolve(requested);
    if (!fs.existsSync(scanPath) || !fs.statSync(scanPath).isDirectory()) {
      throw new RpcError(RPC_INVALID_REQUEST, `workspace.scan: not a folder: ${scanPath}`);
    }
    const runtime = await this.requireDiscoveryController().ensureProject();
    return runWorkspaceScan({
      runtime,
      canvasSession: this.canvasSessionForProject(runtime),
      emit: this.brownfieldEmit(),
      scanPath,
    });
  }

  /**
   * `brownfield.rescan`: runs the brownfield pass again for this folder's project (the X-Ray retry). A pass already
   * running is reused, and an unchanged repository is skipped by the service itself.
   */
  private async brownfieldRescanRpc(): Promise<unknown> {
    const runtime = await this.requireDiscoveryController().ensureProject();
    this.brownfieldServices.start(runtime, this.brownfieldEmit());
    return { started: true, projectId: runtime.projectId };
  }

  /**
   * `brownfield.cancel`: cooperatively cancels the active brownfield pass for the scoped (or foreground) project.
   * Idempotent when no pass is running; never starts a project or a scan.
   */
  private brownfieldCancelRpc(params: Record<string, unknown>): { readonly cancelled: boolean; readonly projectId: string | null } {
    const named = typeof params.projectId === "string" && params.projectId.length > 0 ? params.projectId : null;
    const projectId = named ?? scopedProjectId() ?? this.projectRuntime?.foregroundProjectId() ?? null;
    if (projectId === null) return { cancelled: false, projectId: null };
    return { cancelled: this.brownfieldServices.cancel(projectId), projectId };
  }

  private async undoExecuteRpc(params: Record<string, unknown>): Promise<unknown> {
    const runtime = await this.requireDiscoveryController().ensureProject();
    const featureId = typeof params.featureId === "string" && params.featureId.trim().length > 0 ? params.featureId.trim() : null;
    if (!featureId) {
      return { ok: false, undone: false, reason: "featureId is required for EF Undo" };
    }
    const stateFile = resolveProjectPaths(runtime.projectId, this.opts.profileDir).databasePath;
    // A second press: git would only say there is nothing to commit.
    if (removedAlready(await this.undoRpcPort(), featureId)) return { ok: false, undone: false, reason: "That feature was already removed." };
    const engine = new FeatureUndoEngine({ repo: runtime.workspaceDir, stateFile });
    try {
      const result = await engine.execute(
        featureId,
        undoChoiceFor({ apply: params.confirmed !== false, includeDependents: params.includeDependents === true }),
      );
      return { ...undoOutcome(result), result };
    } finally {
      engine.close();
    }
  }

  private async portabilityExportRpc(params: Record<string, unknown>): Promise<unknown> {
    const requested = typeof params.projectId === "string" && params.projectId.trim().length > 0 ? params.projectId.trim() : null;
    const runtime = requested
      ? await this.requireProjectRuntime().openProjectById(requested)
      : await this.requireDiscoveryController().ensureProject();
    const broker = this.requireBundle().broker;
    const links = broker.getEfLinks({ efProjectId: runtime.projectId });
    const turns = runtime.stateDb.writer.all(
      "SELECT id, work_item, role, target, text, created_at, status, op_id FROM chat_turns ORDER BY seq",
    );
    return {
      version: 1,
      exportedAt: Date.now(),
      project: {
        projectId: runtime.projectId,
        workItemId: runtime.workItemId,
        title: runtime.title,
        workspaceDir: runtime.workspaceDir,
        phase: runtime.phase,
      },
      links,
      chatTurns: turns,
    };
  }

  private async portabilityImportRpc(params: Record<string, unknown>): Promise<unknown> {
    const bundle = (params.bundle && typeof params.bundle === "object" ? params.bundle : params) as Record<string, unknown>;
    const project = (bundle.project && typeof bundle.project === "object" ? bundle.project : {}) as Record<string, unknown>;
    const workspaceDir =
      (typeof params.workspaceDir === "string" && params.workspaceDir.trim().length > 0 ? params.workspaceDir.trim() : null) ??
      (typeof project.workspaceDir === "string" && project.workspaceDir.trim().length > 0 ? project.workspaceDir.trim() : null);
    if (!workspaceDir) {
      throw new RpcError(RPC_INVALID_REQUEST, "portability.import requires workspaceDir");
    }
    // A folder that is new or empty has no project yet: one is made there, under the exported name.
    const fresh = !fs.existsSync(workspaceDir) || (fs.statSync(workspaceDir).isDirectory() && fs.readdirSync(workspaceDir).length === 0);
    const title = typeof project.title === "string" && project.title.trim().length > 0 ? project.title.trim() : path.basename(workspaceDir);
    const runtime = fresh
      ? await this.requireProjectRuntime().createProject({ workspaceDir, title })
      : await this.requireProjectRuntime().openProject({ workspaceDir });
    // The conversation is brought over only into a project that has none, so importing twice adds nothing.
    let restoredTurns = 0;
    if (fresh && this.requireProjectRuntime().activeProjectSummary()?.turnCount === 0) {
      for (const raw of Array.isArray(bundle.chatTurns) ? bundle.chatTurns : []) {
        const turn = (raw ?? {}) as Record<string, unknown>;
        if ((turn.role !== "user" && turn.role !== "assistant") || typeof turn.text !== "string") continue;
        this.requireProjectRuntime().appendTurn({
          role: turn.role,
          text: turn.text,
          ...(typeof turn.created_at === "number" ? { createdAt: turn.created_at } : {}),
        });
        restoredTurns += 1;
      }
    }
    const broker = this.requireBundle().broker;
    const links = Array.isArray(bundle.links) ? bundle.links : [];
    let restoredLinks = 0;
    for (const rawLink of links) {
      if (!rawLink || typeof rawLink !== "object") continue;
      const link = rawLink as Record<string, unknown>;
      if (typeof link.opencodeProjectId !== "string" || typeof link.opencodeSessionId !== "string") continue;
      const role = link.role === "thread" || link.role === "gateway" ? link.role : "primary";
      broker.putEfLink(
        {
          opencodeProjectId: link.opencodeProjectId,
          opencodeSessionId: link.opencodeSessionId,
          efProjectId: runtime.projectId,
          workItemId: typeof link.workItemId === "string" ? link.workItemId : null,
          role,
        },
        { replace: true },
      );
      restoredLinks += 1;
    }
    return {
      projectId: runtime.projectId,
      workspaceDir: runtime.workspaceDir,
      restoredLinks,
      restoredTurns,
      ...(fresh ? { message: "The conversation was brought over. The plan and the app's files are not part of this export." } : {}),
    };
  }

  private async resetSessionRpc(): Promise<unknown> {
    const controller = this.requireDiscoveryController();
    const current = await controller.ensureProject();
    if (this.buildCoordinator?.isRunning) {
      await this.buildCoordinator.stop(current, "rpc:project.resetSession");
    }
    const runner = this.previewRunners.get(current.projectId);
    if (runner) {
      await runner.quitHarness().catch(() => undefined);
      this.previewRunners.delete(current.projectId);
    }
    this.modelGateway?.abortAllInFlight("Session reset");
    await this.pipelineOrchestrator?.cancelPendingAndWait();
    await controller.clearSessionCache();
    const cachedCanvas = this.projectCanvasSessions.get(current.projectId);
    if (cachedCanvas) {
      await cachedCanvas.close();
      this.projectCanvasSessions.delete(current.projectId);
    }
    if (this.canvasSessionValue) {
      await this.canvasSessionValue.close();
      this.canvasSessionValue = null;
    }
    this.requireProjectRuntime().resetActiveSession();
    this.liveActivity.reset(current.projectId);
    this.publish("task.state");
    return this.snapshot();
  }

  private async discoveryAnswerRpc(params: Record<string, unknown>): Promise<unknown> {
    const parsed = DiscoveryAnswerParamsSchema.parse(withoutOperation(params));
    const runtime = await this.requireDiscoveryController().ensureProject();
    this.noteDiscoveryRunning();
    const receipts = await ingestAttachmentsToCas(parsed.attachments, this.bundle?.broker, runtime.projectId);
    const attachmentNote =
      receipts.length > 0 ? `\n[Attached: ${receipts.map((r) => r.summary).join("; ")}]` : "";
    const freeText =
      attachmentNote.length > 0 ? `${parsed.freeText ?? ""}${attachmentNote}`.trim() : parsed.freeText;
    const res = await this.requireDiscoveryController().answer({
      ...(parsed.workItemId !== undefined ? { workItemId: parsed.workItemId } : {}),
      ...(parsed.threadId !== undefined ? { threadId: parsed.threadId } : {}),
      questionId: parsed.questionId,
      ...(parsed.optionsVersion !== undefined ? { optionsVersion: parsed.optionsVersion } : {}),
      ...(parsed.selectedOptionIds !== undefined ? { selectedOptionIds: parsed.selectedOptionIds } : {}),
      ...(freeText !== undefined ? { freeText } : {}),
    });
    this.askAboutDocuments(runtime);
    this.maybeTriggerPipelineAfterDiscovery(parsed.threadId ?? null);
    return receipts.length > 0 ? { ...res, attachments: receipts.map((receipt) => withoutKeys(receipt, ["text", "picture"])) } : res;
  }

  /** M6: the interview may be answered through cards alone, so the documents question is put here too. */
  private askAboutDocuments(runtime: ActiveProjectRuntime): void {
    const question = documentQuestionForCards(runtime.stateDb);
    if (question) this.requireProjectRuntime().appendTurn({ role: "assistant", text: question });
  }

  private async discoveryAcceptRecommendedRpc(params: Record<string, unknown>): Promise<unknown> {
    const parsed = DiscoveryAcceptRecommendedParamsSchema.parse(withoutOperation(params));
    this.noteDiscoveryRunning();
    const res = await this.requireDiscoveryController().acceptRecommended(parsed);
    this.askAboutDocuments(await this.requireDiscoveryController().ensureProject());
    this.maybeTriggerPipelineAfterDiscovery();
    return res;
  }

  private async discoveryAutopilotRpc(params: Record<string, unknown>): Promise<unknown> {
    const parsed = DiscoveryAutopilotParamsSchema.parse(withoutOperation(params));
    this.noteDiscoveryRunning();
    const res = await this.requireDiscoveryController().autopilot(parsed);
    this.askAboutDocuments(await this.requireDiscoveryController().ensureProject());
    this.maybeTriggerPipelineAfterDiscovery();
    return res;
  }

  private async discoverySkipOrDeferRpc(params: Record<string, unknown>): Promise<unknown> {
    const parsed = DiscoverySkipOrDeferParamsSchema.parse(withoutOperation(params));
    this.noteDiscoveryRunning();
    const res = await this.requireDiscoveryController().skipOrDefer(parsed);
    this.askAboutDocuments(await this.requireDiscoveryController().ensureProject());
    this.maybeTriggerPipelineAfterDiscovery();
    return res;
  }

  private discoveryRephraseRpc(params: Record<string, unknown>): Promise<unknown> {
    const parsed = DiscoveryRephraseParamsSchema.parse(withoutOperation(params));
    return this.requireDiscoveryController().rephrase(parsed);
  }

  private async planGetRpc(params: Record<string, unknown>): Promise<unknown> {
    // `noWait` is read here, not in the shared schema: it does not change what the plan is, only whether the read waits.
    const { noWait, ...schemaParams } = withoutOperation(params);
    PlanGetParamsSchema.parse(schemaParams);
    const runtime = await this.requireDiscoveryController().ensureProject();
    const orchestrator = this.requirePipelineOrchestrator();
    const details = await orchestrator.getPlanDetails(runtime, { noWait: noWait === true });
    const { enforcing } = await this.sandboxDetector.detect();
    return {
      ...details,
      network: { blocked: networkBlockedBy(enforcing.tier), allowed: runtime.stateDb.getMeta(META_NETWORK_ALLOWED) === "true" },
    };
  }

  /**
   * `project.setSandboxOptIn {allowNetwork: true}` (the old window sends `{enabled: true}`): the developer accepts that
   * build commands can use the internet when no sandbox tier can block it. Stored per project. `unsandboxedOptIn` says
   * whether they have.
   */
  private async setSandboxOptInRpc(params: Record<string, unknown>): Promise<unknown> {
    const runtime = await this.requireDiscoveryController().ensureProject();
    if (params.allowNetwork === true || params.enabled === true) runtime.stateDb.setMeta(META_NETWORK_ALLOWED, "true");
    const probed = await this.enforcingSandbox();
    return { ok: true, tier: probed.tier, provider: probed.provider, unsandboxedOptIn: runtime.stateDb.getMeta(META_NETWORK_ALLOWED) === "true" };
  }

  /**
   * The probe runs registry and account lookups that hold the whole process for half a second, and every snapshot
   * asks: it runs once, and again only on `sandbox.reprobe`.
   */
  private enforcingSandbox(): ReturnType<typeof openEnforcingSelector> {
    this.enforcingProbe ??= openEnforcingSelector().catch((error: unknown) => {
      this.enforcingProbe = null;
      throw error;
    });
    return this.enforcingProbe;
  }

  private enforcingProbe: ReturnType<typeof openEnforcingSelector> | null = null;

  private async probeProjectSandbox(
    runtime: ActiveProjectRuntime,
  ): Promise<{ readonly tier: string; readonly provider: string | null; readonly unsandboxedOptIn: boolean }> {
    const unsandboxedOptIn = runtime.stateDb.getMeta(META_NETWORK_ALLOWED) === "true";
    try {
      const probed = await this.enforcingSandbox();
      return { tier: probed.tier, provider: probed.provider, unsandboxedOptIn };
    } catch {
      return { tier: "none", provider: null, unsandboxedOptIn };
    }
  }

  private async planApproveStartRpc(params: Record<string, unknown>): Promise<unknown> {
    const parsed = PlanApproveStartParamsSchema.parse(withoutOperation(params));
    const runtime = await this.requireDiscoveryController().ensureProject();
    requirePlanTasks(runtime.stateDb);
    const orchestrator = this.requirePipelineOrchestrator();
    return orchestrator.approveStart(runtime, parsed);
  }

  /** D2: a checked copy of the project's records before a step that rewrites them. A failed copy does not block the step. */
  private backupBefore(runtime: { readonly projectId: string; readonly stateDbPath: string; readonly workspaceDir?: string }, step: string): void {
    try {
      backupWithCode({
        dbPath: runtime.stateDbPath,
        backupsDir: path.join(path.dirname(runtime.stateDbPath), "backups"),
        step,
        ...(runtime.workspaceDir ? { planDir: path.join(runtime.workspaceDir, ".ef-harness", "plans"), workspaceDir: runtime.workspaceDir } : {}),
      });
    } catch (error) {
      this.log("warn", "backup.before_step_failed", { projectId: runtime.projectId, step, error: error instanceof Error ? error.message : String(error) });
    }
  }

  /** D2: `backups.list` and `backups.restore {id}` for the open project. */
  private async backupsRpc(method: string, params: Record<string, unknown>): Promise<unknown> {
    await this.requireDiscoveryController().ensureProject();
    const runtimes = this.requireProjectRuntime();
    const runtime = runtimes.activeProject();
    if (!runtime) throw new RpcError(RPC_INVALID_REQUEST, "Open a project first.");
    const { projectId, stateDbPath, workspaceDir } = runtime;
    if (method === "backups.list") return { versions: listRestorePoints(path.join(path.dirname(stateDbPath), "backups")) };
    const busy = this.workRunning();
    if (busy !== "idle") throw new RpcError(RPC_INVALID_REQUEST, `Wait for ${busy} to finish, then restore.`);
    try {
      const done = await restorePoint({
        dbPath: stateDbPath,
        workspaceDir,
        id: typeof params.id === "string" ? params.id : "",
        close: async () => {
          await this.contexts?.closeProject(projectId);
          runtimes.closeProject(projectId);
          const canvas = this.projectCanvasSessions.get(projectId);
          if (canvas) {
            await canvas.close().catch(() => undefined);
            this.projectCanvasSessions.delete(projectId);
          }
        },
      });
      return done;
    } catch (error) {
      throw new RpcError(RPC_INVALID_REQUEST, error instanceof Error ? error.message : String(error));
    } finally {
      await runtimes.setForeground(projectId);
    }
  }

  /**
   * S11: `backups.newer` and `backups.restoreNewer {target, id}`, for a project a newer EF wrote. Neither opens the
   * project first: opening is what refuses that data.
   */
  private async newerDataRpc(method: string, params: Record<string, unknown>): Promise<unknown> {
    const runtimes = this.requireProjectRuntime();
    const broker = this.requireBundle().broker;
    const named = method === "backups.restoreNewer" && typeof params.target === "string" ? params.target : null;
    const projectId = [named, runtimes.newerDataProjectId(), broker.getSetting("active_project_id")].find(
      (id): id is string =>
        typeof id === "string" && broker.getProject(id) !== null && isNewerData(resolveProjectPaths(id, this.opts.profileDir).databasePath),
    );
    const record = projectId === undefined ? null : broker.getProject(projectId);
    if (projectId === undefined || record === null) {
      if (method === "backups.newer") return { newer: false, versions: [] };
      throw new RpcError(RPC_INVALID_REQUEST, "No project here has data from a newer EF. Nothing was changed.");
    }
    const { databasePath, backupDirectory } = resolveProjectPaths(projectId, this.opts.profileDir);
    if (method === "backups.newer") {
      return { newer: true, target: projectId, title: record.displayName, versions: listReadableCopies(backupDirectory) };
    }
    if (named !== projectId) throw new RpcError(RPC_INVALID_REQUEST, "That project's data is not from a newer EF. Nothing was changed.");
    try {
      const done = await restoreOverNewerData({
        dbPath: databasePath,
        workspaceDir: record.path,
        id: typeof params.id === "string" ? params.id : "",
      });
      const runtime = await runtimes.openProject({ workspaceDir: record.path });
      runInProject(runtime.projectId, () => this.recoverProject(runtime));
      return done;
    } catch (error) {
      throw new RpcError(RPC_INVALID_REQUEST, error instanceof Error ? error.message : String(error));
    }
  }

  private async planRetryRpc(params: Record<string, unknown>): Promise<unknown> {
    const parsed = PlanRetryParamsSchema.parse(withoutOperation(params));
    await this.requireDiscoveryController().ensureProject();
    const orchestrator = this.requirePipelineOrchestrator();
    const current = this.requireProjectRuntime().activeProject();
    // Planning asked something and stopped. Planning again without the answer would go past the question.
    if (current && this.requireDiscoveryController().readActiveCard() !== null) {
      throw new RpcError(RPC_INVALID_REQUEST, "Answer the open question first. Planning goes on after that.");
    }
    if (current) this.backupBefore(current, "redesign");
    const res = await orchestrator.retry({
      ...(parsed.wait !== undefined ? { wait: parsed.wait } : {}),
    });
    return {
      triggered: "started" in res ? res.started : res.status === "plan_preview",
      ...res,
    };
  }

  /** P5: `plan.leaveOutFeature {featureId}` and `plan.changeModel {always?}`, each followed by a retry of planning. */
  private async planChoiceRpc(method: string, params: Record<string, unknown>): Promise<unknown> {
    await this.requireDiscoveryController().ensureProject();
    const orchestrator = this.requirePipelineOrchestrator();
    let model: string | null = null;
    try {
      if (method === "plan.leaveOutFeature") orchestrator.leaveOutFeature(typeof params.featureId === "string" ? params.featureId : "");
      else model = orchestrator.useOtherModel({ always: params.always === true });
    } catch (error) {
      throw new RpcError(RPC_INVALID_REQUEST, error instanceof Error ? error.message : String(error));
    }
    if (method === "plan.changeModel" && model === null) {
      return { triggered: false, message: "No other model is set up. Add one in EF Center, then press Retry." };
    }
    const retried = await this.planRetryRpc({ wait: false });
    return { ...(retried as Record<string, unknown>), ...(model ? { model } : {}) };
  }

  /**
   * `plan.acceptWarnings`: keep a stopped plan whose remaining gaps are only G4 or G5.
   * Does not return `accepted` or `triggered` when a harder gap is still open.
   */
  private async planAcceptWarningsRpc(params: Record<string, unknown>): Promise<unknown> {
    PlanRetryParamsSchema.parse(withoutOperation(params));
    await this.requireDiscoveryController().ensureProject();
    try {
      return this.requirePipelineOrchestrator().acceptWarnings();
    } catch (error) {
      throw new RpcError(RPC_INVALID_REQUEST, error instanceof Error ? error.message : String(error));
    }
  }

  /** The developer setting (`developer_mode` in global.db settings, or EF_HARNESS_DEVELOPER=1). Off by default. */
  private developerModeEnabled(): boolean {
    if (process.env.EF_HARNESS_DEVELOPER === "1") return true;
    try {
      return this.bundle?.broker.getSetting("developer_mode") === true;
    } catch {
      return false;
    }
  }

  private async checkActiveBackendConnectivity(): Promise<ConnectivityStatus> {
    const broker = this.bundle?.broker;
    let kind: string = "api";
    let id: string = "default";
    let label = "active cloud provider";
    if (broker) {
      try {
        const routing = readConnectionRouting(broker);
        if (routing.activeBackend) {
          kind = routing.activeBackend.kind;
          id = routing.activeBackend.id;
          label = `${routing.activeBackend.id} (${routing.activeBackend.kind})`;
        }
      } catch {
        // Fall through to default cloud check
      }
    }
    // Local runtimes (Ollama / LM Studio) work offline without internet access.
    if (kind === "local" || id === "ollama" || id === "lmstudio") {
      return { online: true, localOnly: true, backendLabel: label };
    }
    const hostById: Record<string, string> = {
      copilot: "api.githubcopilot.com",
      openai: "api.openai.com",
      codex: "api.openai.com",
      deepseek: "api.deepseek.com",
      anthropic: "api.anthropic.com",
      "claude-code": "api.anthropic.com",
      google: "generativelanguage.googleapis.com",
      gemini: "generativelanguage.googleapis.com",
      openrouter: "openrouter.ai",
      cursor: "api2.cursor.sh",
    };
    const host = hostById[id.toLowerCase()] ?? "api.openai.com";
    const online = await Promise.race<boolean>([
      dns.promises.lookup(host).then(
        () => true,
        () => false,
      ),
      new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), 1_800);
        timer.unref?.();
      }),
    ]);
    return { online, localOnly: false, backendLabel: label };
  }

  private devResumeController(): ResumeController {
    const activeProjectId = this.projectRuntime?.activeProject()?.projectId ?? "";
    return new ResumeController(
      this.requireProjectRuntime(),
      this.requirePipelineOrchestrator(),
      this.requireBuildCoordinator(),
      {
        checkConnectivity: () => this.checkActiveBackendConnectivity(),
        onProgress: (stage, text) => {
          this.publishDiscoveryEvents([
            {
              type: "pipeline.activity",
              payload: { projectId: activeProjectId, stage, text },
            },
          ]);
        },
      },
    );
  }

  private async devResumeStatusRpc(): Promise<unknown> {
    const runtime = await this.requireDiscoveryController().ensureProject();
    void runtime;
    return this.devResumeController().summary(this.requirePipelineOrchestrator().isRunning() || this.requireBuildCoordinator().isRunning) ?? {
      enabled: false,
      canResume: false,
    };
  }

  private async devResumeRpc(params: Record<string, unknown>): Promise<unknown> {
    const fromStage = isResumeStage(params.fromStage) ? params.fromStage : undefined;
    const result = await this.devResumeController().resume({
      ...(fromStage ? { fromStage, resetFromStage: params.resetFromStage === true || fromStage !== undefined } : {}),
      freshArchitecture: params.freshArchitecture === true,
      useContextBundle: params.useContextBundle === true,
    });
    return result;
  }

  private devExportBundleRpc(): unknown {
    return this.devResumeController().exportBundle();
  }

  private projectContinuationAuditRpc(): unknown {
    return { audit: this.devResumeController().auditContinuation() };
  }

  private async projectContinueRpc(params: Record<string, unknown>): Promise<unknown> {
    const runtime = this.projectRuntime?.activeProject();
    if (runtime) {
      // Refresh incremental brownfield L1 index in background if workspace has code files (zero LLM tokens)
      this.brownfieldServices.start(runtime, this.brownfieldEmit());
    }
    const result = await this.devResumeController().continueProject({
      execute: params.execute !== false,
      autoStartBuild: params.autoStartBuild === true,
    });
    this.publish("project.continued");
    return result;
  }

  private devClearCheckpointsRpc(params: Record<string, unknown>): unknown {
    const fromStage = isResumeStage(params.fromStage) ? params.fromStage : undefined;
    this.devResumeController().clear(fromStage);
    return { cleared: true };
  }

  /** The user's answer to a shell ask the runtime raised during a build task (allow or deny). */
  private async buildPermissionAnswerRpc(params: Record<string, unknown>): Promise<unknown> {
    let parsed: PermissionAnswerParams;
    try {
      parsed = parsePermissionAnswer(params);
    } catch (error) {
      // JSON-RPC invalid params (-32602): a method-level error the caller can read, not a protocol-level invalid request.
      throw new RpcError(-32_602, error instanceof Error ? error.message : String(error));
    }
    try {
      return await this.requireBuildCoordinator().answerPermission(parsed.attemptId, parsed.requestId, parsed.decision);
    } catch (error) {
      throw new RpcError(RPC_INTERNAL_ERROR, error instanceof Error ? error.message : String(error));
    }
  }

  private async buildResumeRpc(params: Record<string, unknown>): Promise<unknown> {
    const parsed = BuildResumeParamsSchema.parse(withoutOperation(params));
    const runtime = await this.requireDiscoveryController().ensureProject();
    // Resume pressed while a pause is still winding down: carry on once it has, instead of doing nothing.
    const coordinator = this.requireBuildCoordinator();
    if (parsed.action === "Resume" && coordinator.isPaused && coordinator.isRunning) await coordinator.waitForIdle();
    // The reply does not wait for the build to end: a real one outlasts any caller's time limit.
    return this.requireSteeringHandler().resumeBuild(runtime, parsed, () => this.continueBuild(runtime));
  }

  /**
   * `build.waiting`, `build.retryTask {taskId, model?, resume?}` and `build.leaveOutTask {taskId, preview?, resume?}`:
   * the ways out of a task the build cannot finish.
   */
  private async heldTaskRpc(method: string, params: Record<string, unknown>): Promise<unknown> {
    const runtime = await this.requireDiscoveryController().ensureProject();
    const coordinator = this.requireBuildCoordinator();
    if (method === "build.waiting") return waitingState(coordinator, runtime);
    const taskId = typeof params.taskId === "string" ? params.taskId.trim() : "";
    const model = typeof params.model === "string" && params.model.trim() !== "" ? params.model.trim() : undefined;
    const resume = params.resume !== false;
    const asked = <T>(run: () => T): T => {
      try {
        return run();
      } catch (error) {
        throw new RpcError(RPC_INVALID_REQUEST, error instanceof Error ? error.message : String(error));
      }
    };
    if (method === "build.leaveOutTask") {
      if (params.preview === true) return { applied: false, resumed: false, leftOut: asked(() => leaveOutList(coordinator, runtime, taskId)) };
      const leftOut = asked(() => leaveOutTask(coordinator, runtime, taskId));
      return { applied: true, leftOut, ...(resume ? await this.tryContinueBuild(runtime) : { resumed: false }) };
    }
    const chosen = asked(() => retryTask(coordinator, runtime, taskId, model));
    return { applied: true, ...chosen, ...(resume ? await this.tryContinueBuild(runtime) : { resumed: false }) };
  }

  /** `budget.raiseAndResume {capMicroUsd}`: the new project cap, then the paused build carries on. */
  private async raiseCapAndResumeRpc(params: Record<string, unknown>): Promise<unknown> {
    const budget = await this.budgetSetCapRpc(params);
    const runtime = await this.requireDiscoveryController().ensureProject();
    const cap = this.requireBuildCoordinator().checkProjectSpendCap(runtime);
    if (!cap.allowed) {
      const dollars = (cap.spentMicroUsd / 1_000_000).toFixed(2);
      return { ...(budget as Record<string, unknown>), resumed: false, message: `$${dollars} is already used. Set a higher cap.` };
    }
    return { ...(budget as Record<string, unknown>), ...(await this.tryContinueBuild(runtime)) };
  }

  /**
   * {@link continueBuild} after a change that is already saved: a build that may not start is a reason in the reply,
   * not a failed call, so the screen still shows what was saved.
   */
  private async tryContinueBuild(runtime: ActiveProjectRuntime): Promise<{ readonly resumed: boolean; readonly message?: string }> {
    try {
      // The button is the person's Resume: a project that was reopened does not ask for a second one.
      if (!this.requireBuildCoordinator().isRunning) await this.requireSteeringHandler().resumeBuild(runtime, { action: "Resume" }, async () => undefined);
      return { resumed: await this.continueBuild(runtime) };
    } catch (error) {
      if (!(error instanceof RpcError)) throw error;
      return { resumed: false, message: error.message };
    }
  }

  /** Carries a paused or finished build on in the background. False when one is already running. */
  private async continueBuild(runtime: ActiveProjectRuntime): Promise<boolean> {
    const coordinator = this.requireBuildCoordinator();
    if (coordinator.isRunning) return false;
    this.requireSteeringHandler().assertCanStartBuild(runtime);
    const decision = new ApprovalGateStore(runtime.stateDb).canStartBuild();
    if (!decision.allowed) throw new RpcError(RPC_INVALID_REQUEST, decision.reason);
    try {
      await preflightBuild(runtime.workspaceDir, preflightPorts(coordinator, runtime, this.opts.buildRunOptions));
    } catch (error) {
      if (!(error instanceof BuildBlockedError)) throw error;
      throw new RpcError(RPC_INVALID_REQUEST, error.message);
    }
    const claims = new RunClaimStore(runtime.stateDb);
    const claim = claims.open({ projectId: runtime.projectId, kind: "build_run", opId: null });
    const finish = (outcome: "complete" | "failed"): void => {
      if (!this.stopped) this.releaseClaim(claims, claim, outcome);
    };
    void coordinator
      .resumeBuild(runtime, this.opts.buildRunOptions)
      .then(() => finish("complete"))
      .catch((err) => {
        finish("failed");
        this.log("error", "build coordinator run failed", { cause: err instanceof Error ? err.message : "unknown" });
      });
    return true;
  }

  private async sweepsRunRpc(params: Record<string, unknown>): Promise<unknown> {
    const kind = params.kind === "bug-fix" ? "bug-fix" : params.kind === "rename" ? "rename" : null;
    const slug = typeof params.slug === "string" ? params.slug.trim() : "";
    const label = typeof params.label === "string" ? params.label.trim() : "";
    const oldName = typeof params.oldName === "string" ? params.oldName.trim() : "";
    const newName = typeof params.newName === "string" ? params.newName.trim() : "";
    const file = typeof params.file === "string" ? params.file.trim() : "";
    const globs = Array.isArray(params.globs) ? params.globs.filter((item): item is string => typeof item === "string") : [];
    if (kind === null || slug.length === 0 || oldName.length === 0 || newName.length === 0 || file.length === 0) {
      throw new RpcError(RPC_INVALID_REQUEST, "sweeps.run requires kind, slug, oldName, newName, and file");
    }
    const runtime = await this.requireDiscoveryController().ensureProject();
    return this.requireBuildCoordinator().runInvestigationSweep(runtime, {
      kind,
      sweepId: typeof params.sweepId === "string" && params.sweepId.trim().length > 0 ? params.sweepId.trim() : `sweep-${slug}`,
      slug,
      label: label.length > 0 ? label : `${kind} ${oldName} to ${newName}`,
      scope: globs.length > 0 ? { kind: "globs", globs } : { kind: "repo_wide" },
      oldName,
      newName,
      file,
    });
  }

  private async connectionsRuntimeProbeRpc(params: Record<string, unknown>): Promise<unknown> {
    const parsed = ConnectionsRuntimeProbeParamsSchema.parse(withoutOperation(params));
    const runtime = await this.requireDiscoveryController().ensureProject();
    return this.requireBuildCoordinator().probeRuntime(parsed.binaryPath, runtime);
  }

  private explain(params: Record<string, unknown>): unknown {
    const contractId = params.contractId;
    if (contractId !== undefined && contractId !== "cockpit-explainer@1") {
      throw new RpcError(RPC_INVALID_REQUEST, "cockpit.explain requires cockpit-explainer@1");
    }
    const result = explainCockpit(params.modelOutput);
    const bundle = this.bundle;
    if (bundle) {
      recordHealthMetric(this.telemetryDb(), {
        attempt: null,
        ts: Date.now(),
        data: { event: "cockpit_explain", contractId: "cockpit-explainer@1", ok: result.ok },
      });
    }
    return result;
  }

  private requireOpDeduper(): OpDeduper {
    if (!this.opDeduper) throw new RpcError(RPC_INVALID_REQUEST, "daemon is not started");
    return this.opDeduper;
  }

  private dispatchDeduped(method: string, record: Record<string, unknown>): Promise<unknown> {
    if (method === "discovery.answer") return this.discoveryAnswerRpc(record);
    if (method === "discovery.acceptRecommended") return this.discoveryAcceptRecommendedRpc(record);
    if (method === "discovery.skipOrDefer") return this.discoverySkipOrDeferRpc(record);
    if (method === "plan.approveStart") return this.planApproveStartRpc(record);
    throw new RpcError(RPC_METHOD_NOT_FOUND, `method not found: ${method}`);
  }

  /**
   * chat.send is safe to retry by op id: a retry joins the running call (or the call recovery restarted), or is
   * answered from the finished turn rows. Per-launch counter ids and missing ids are never deduped; they get a
   * fresh unique id so two launches can never share a turn.
   */
  private async sendChat(params: Record<string, unknown>): Promise<unknown> {
    const rawOp = typeof params.op_id === "string" ? params.op_id.trim() : "";
    const dedupable = dedupableOpId(params);
    const resumeFrom = parseResumeFrom(params);
    const opId = dedupable ?? `${rawOp.length > 0 && isCounterStyleOpId(rawOp) ? rawOp : "chat"}-${crypto.randomUUID()}`;
    const result = await this.requireOpDeduper().run(
      "chat.send",
      params,
      () => this.sendChatTurn(params, opId, true),
      { persist: false, replay: () => this.replayFinishedChat(dedupable, resumeFrom) },
    );
    return applyResumeOffset(result, resumeFrom);
  }

  /**
   * `chat.preview`: what a steering message would hold and what would keep running, computed without applying it. The
   * composer shows it as a card; Apply is a real `chat.send` of the same text.
   */
  private async chatPreviewRpc(params: Record<string, unknown>): Promise<unknown> {
    const runtime = await this.requireDiscoveryController().ensureProject();
    const text = typeof params.text === "string" ? params.text : "";
    const target = typeof params.target === "string" && params.target.length > 0 ? params.target : undefined;
    return this.requireSteeringHandler().previewChatMessage(runtime, text, target);
  }

  /**
   * `offer.claim {kind}`: the window asks before it offers the starter, the welcome-back, or runs Resume. Two windows on one
   * project both ask; the first claim for the (kind, run) wins (MUST 6).
   */
  private async offerClaimRpc(params: Record<string, unknown>): Promise<unknown> {
    const kind = readOfferKind(params);
    const runtime = await this.requireDiscoveryController().ensureProject();
    return claimOffer(runtime.stateDb, kind);
  }

  /** The human-fix host for the open project: its checkout, its own state DB, and the verifier the daemon was given. */
  private async humanFixHost(): Promise<{ readonly repo: string; readonly stateFile: string; readonly verifier: HumanFixVerifier }> {
    const runtime = await this.requireDiscoveryController().ensureProject();
    return {
      repo: runtime.workspaceDir,
      stateFile: path.join(path.dirname(runtime.stateDbPath), "human-fix.db"),
      verifier: this.opts.humanFixVerifier ?? unconnectedCleanVerifier,
    };
  }

  /** `humanFix.start {taskId, entry?, message?, paths?}` (MUST 2): the person's edits are verified clean. */
  private async humanFixStartRpc(params: Record<string, unknown>): Promise<unknown> {
    // Nothing registers tasks for this or can check them yet: say so, and leave the person's files and git alone.
    if (!this.opts.humanFixVerifier) {
      const taskId = typeof params.taskId === "string" ? params.taskId.trim() : "";
      return { status: "fail", taskId, commitSha: "", checked: [], failedCheckIds: [], reason: HUMAN_FIX_NOT_READY };
    }
    return runHumanFixStart(await this.humanFixHost(), params);
  }

  /**
   * `ship.readiness {repoPath?, remote?}` (MUST 3): whether the branch can ship (a remote, and GitHub signed in). Defaults to the
   * open project's checkout. The ports are the daemon's git and GitHub CLI probes, or a test's named doubles.
   */
  private async shipReadinessRpc(params: Record<string, unknown>, ports: ShipGitPorts = defaultShipGitPorts()): Promise<unknown> {
    const active = this.projectRuntime?.activeProject() ?? null;
    const repoPath = typeof params.repoPath === "string" && params.repoPath.length > 0 ? params.repoPath : (active?.workspaceDir ?? "");
    if (repoPath.length === 0) throw new Error("ship.readiness needs a repoPath or an open project");
    const remote = typeof params.remote === "string" ? params.remote : undefined;
    return shipReadiness({ repoPath, ...(remote !== undefined ? { remote } : {}) }, ports);
  }

  /** `humanFix.status {taskId}`: where a task stands in its human fix. */
  private async humanFixStatusRpc(params: Record<string, unknown>): Promise<unknown> {
    const status = runHumanFixStatus(await this.humanFixHost(), params);
    return this.opts.humanFixVerifier ? status : { ...status, notReady: HUMAN_FIX_NOT_READY };
  }

  private async replayFinishedChat(opId: string | null, resumeFrom: ResumeFromOffset | null = null): Promise<unknown> {
    if (opId === null && resumeFrom === null) return null;
    const controller = this.requireDiscoveryController();
    const runtime = await controller.ensureProject();
    const projectRuntime = this.requireProjectRuntime();
    const turn =
      (opId !== null ? projectRuntime.turnByOp(opId, "assistant") : null) ??
      (resumeFrom !== null ? projectRuntime.turnById(resumeFrom.turnId) : null);
    if (!turn || turn.status !== "complete") return null;
    const envelope = this.chatEnvelope(runtime, turn.text, turn.card, turn.id);
    return { accepted: true, replayed: true, messages: controller.listChatMessages(), ...envelope };
  }

  private chatEnvelope(
    runtime: ActiveProjectRuntime,
    reply: string | null,
    card: unknown,
    turnId: string | null,
  ): ChatEnvelope {
    const current = this.requireProjectRuntime().activeProject() ?? runtime;
    let planApproved = false;
    try {
      planApproved = new ApprovalGateStore(current.stateDb).readState().approved;
    } catch {
      planApproved = false;
    }
    const welcome = this.requireSteeringHandler().welcomeBackSnapshotSection(current);
    return {
      reply,
      questionCard: card ?? null,
      approvals: deriveApprovals({ runtime: current, planApproved, blockedUntilResume: welcome.blockedUntilResume }),
      phase: current.phase,
      turnId,
    };
  }

  /**
   * One chat turn with a write-ahead claim: the claim and the streaming assistant row are written before any model
   * work. `fromRequest` is false when recovery replays a turn a crash interrupted.
   */
  private async sendChatTurn(
    params: Record<string, unknown>,
    opId: string,
    fromRequest: boolean,
  ): Promise<unknown> {
    const parsed = ChatSendParamsSchema.safeParse(withoutOperation(params));
    const rawText = typeof params.text === "string" ? fitMessage(params.text) : "";
    const text = parsed.success ? fitMessage(parsed.data.text) : rawText;
    const target = typeof params.target === "string" ? params.target : null;
    const workItemId =
      parsed.success && parsed.data.workItemId
        ? parsed.data.workItemId
        : typeof params.workItemId === "string" && params.workItemId.trim().length > 0
          ? params.workItemId.trim()
          : null;

    const controller = this.requireDiscoveryController();
    const runtime = await controller.ensureProject();
    if (typeof params.text === "string" && params.text.trim().length > MESSAGE_LIMIT) {
      runtime.stateDb.setMeta(META_LONG_MESSAGES, keepLongMessage(runtime.stateDb.getMeta(META_LONG_MESSAGES), params.text));
    }
    // Checked on their own: the window's extra fields (thread, selection) fail the whole-message check.
    const sent = z.array(IntakeAttachmentSchema).max(10).safeParse(params.attachments ?? []);
    const receipts =
      fromRequest && sent.success
        ? await ingestAttachmentsToCas(sent.data, this.bundle?.broker, runtime.projectId)
        : [];
    // Pictures go with the message they were attached to, not with every later call. Each message sets its own.
    this.modelGateway?.setTurnPictures?.(receipts.flatMap((receipt) => (receipt.picture ? [receipt.picture] : [])).slice(0, 4));
    if (receipts.length > 0) {
      runtime.stateDb.setMeta(META_ATTACHED_FILES, keepAttachedFiles(runtime.stateDb.getMeta(META_ATTACHED_FILES), receipts));
      // A picture has no words to read.
      const written = receipts.filter((receipt) => !receipt.mimeType.startsWith("image/"));
      if (written.length > 0) runtime.stateDb.setMeta(META_ATTACHED_FILES_FULL, keepAttachedFiles(runtime.stateDb.getMeta(META_ATTACHED_FILES_FULL), written, FULL_LIMITS));
    }
    const effectiveText =
      receipts.length > 0
        ? fitMessage(`${text}\n[Attached: ${receipts.map((r) => r.summary).join("; ")}]`)
        : text;

    if (effectiveText.length === 0) {
      return { accepted: false, messages: controller.listChatMessages(), reply: null };
    }
    // The Canvas or Preview target the window holds (P1.3), named in the turn's text. A malformed one is dropped.
    const pointed = readSelectTarget(params.selectTarget);
    // The chat thread (OpenCode session) the message came from: scopes the discovery transcript it is judged against.
    const threadId = readChatThreadId(params.threadId);
    const savedPlan = readPersistedPlan(runtime.stateDb);
    const planningStopped =
      savedPlan.status !== "reopen_discovery" &&
      (runtime.phase === "stopped" || savedPlan.status === "rejected");
    const resumePlan =
      isPlanningResumeText(effectiveText) &&
      savedPlan.status !== "reopen_discovery" &&
      (runtime.phase === "stopped" ||
        runtime.phase === "planning" ||
        savedPlan.status === "rejected" ||
        savedPlan.status === "ready");
    if (resumePlan) {
      // What was running and what comes next, read before the restart changes the checkpoint (B9.2). Read only.
      const pipeline = this.requirePipelineOrchestrator();
      const lead = resumeLead(runtime, pipeline.isRunning());
      try {
        const resumed = await pipeline.retry({ wait: false });
        const started = "started" in resumed ? resumed.started : resumed.status === "plan_preview";
        return {
          accepted: true,
          restarted: true,
          messages: controller.listChatMessages(),
          reply: started
            ? `${lead} Your answers and finished work are kept. Progress shows here.`
            : "Planning is already running from where it stopped. Progress shows here.",
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
          accepted: false,
          phase: runtime.phase,
          planningStopped: true,
          messages: controller.listChatMessages(),
          reply: `Planning could not be restarted: ${message}`,
        };
      }
    }
    const resumeWithChange =
      planningStopped && planIsRevisable(runtime.phase, buildApproved(runtime)) ? parseResumeWithChange(effectiveText) : null;
    if (resumeWithChange) {
      const projectRuntime = this.requireProjectRuntime();
      projectRuntime.beginChatTurn({ opId, text: effectiveText, target });
      const revised = await revisePlan({
        runtime,
        text: resumeWithChange.change,
        sorted: { kind: "change", targets: [] },
        pipeline: this.requirePipelineOrchestrator(),
        beforeChange: () => this.backupBefore(runtime, "plan-change"),
      });
      projectRuntime.completeAssistantTurn(opId, { text: revised.reply, target });
      return {
        accepted: revised.restarted,
        ...(revised.restarted ? { restarted: true } : { phase: runtime.phase, planningStopped: true }),
        messages: controller.listChatMessages(),
        reply: revised.reply,
      };
    }
    // "Looks good" about a finished plan asks for nothing: answered without a model, and nothing changes.
    if (runtime.phase === "plan_preview" && onlyAcknowledges(effectiveText) && !answersAskedChange(runtime.stateDb, effectiveText)) {
      const projectRuntime = this.requireProjectRuntime();
      const begun = projectRuntime.beginChatTurn({ opId, text: effectiveText, target });
      const reply = isPlanOnly(runtime.stateDb) ? "Good. Nothing has changed." : "Good. Nothing has changed. Press Start build when you are ready.";
      projectRuntime.completeAssistantTurn(opId, { text: reply, target });
      return { accepted: true, messages: controller.listChatMessages(), ...this.chatEnvelope(runtime, reply, null, begun.assistant.id) };
    }
    if (runtime.phase === "plan_preview" && START_BUILD_WORDS.test(effectiveText) && !answersAskedChange(runtime.stateDb, effectiveText)) {
      const projectRuntime = this.requireProjectRuntime();
      const begun = projectRuntime.beginChatTurn({ opId, text: effectiveText, target });
      projectRuntime.completeAssistantTurn(opId, { text: HOW_TO_START, target });
      return { accepted: true, messages: controller.listChatMessages(), ...this.chatEnvelope(runtime, HOW_TO_START, null, begun.assistant.id) };
    }
    // Situation 7: "only the plan" marks the project. Said on its own once planning has begun, it needs no model.
    const revising = planIsRevisable(runtime.phase, buildApproved(runtime));
    if (revising ? saysOnlyPlanOnly(effectiveText) : asksPlanOnly(effectiveText)) {
      runtime.stateDb.setMeta(META_PLAN_ONLY, "1");
      if (revising) {
        const projectRuntime = this.requireProjectRuntime();
        const begun = projectRuntime.beginChatTurn({ opId, text: effectiveText, target });
        projectRuntime.completeAssistantTurn(opId, { text: PLAN_ONLY_NOTED, target });
        return { accepted: true, messages: controller.listChatMessages(), ...this.chatEnvelope(runtime, PLAN_ONLY_NOTED, null, begun.assistant.id) };
      }
    }
    // A greeting or a thank-you is not part of any description or change: no model is asked and nothing else happens.
    if (GREETING.test(effectiveText.trim()) && !documentQuestionOpen(runtime.stateDb)) {
      const projectRuntime = this.requireProjectRuntime();
      const card = controller.readActiveCard();
      const reply = greetingReply(runtime.phase, card?.questions[0]?.text ?? null, isPlanOnly(runtime.stateDb));
      const begun = projectRuntime.beginChatTurn({ opId, text: effectiveText, target });
      projectRuntime.completeAssistantTurn(opId, { text: reply, target });
      return { accepted: true, messages: controller.listChatMessages(), ...this.chatEnvelope(runtime, reply, card, begun.assistant.id) };
    }
    // M6: before the interview or a feature plan uses your documents, you are asked once.
    const answering = documentQuestionOpen(runtime.stateDb);
    const mode = answering ? null : await this.chatModeFor(runtime, effectiveText);
    const documents =
      answering || mode === "discovery" || (mode === "work" && (await frontDesk(runtime, effectiveText, this.frontDeskDeps()))?.kind === "feature")
        ? answerDocumentOffer(runtime.stateDb, effectiveText, META_USER_DOCUMENTS)
        : null;
    if (documents && "reply" in documents) {
      const projectRuntime = this.requireProjectRuntime();
      const begun = projectRuntime.beginChatTurn({ opId, text: effectiveText, target });
      projectRuntime.completeAssistantTurn(opId, { text: documents.reply, target });
      return { accepted: true, messages: controller.listChatMessages(), ...this.chatEnvelope(runtime, documents.reply, null, begun.assistant.id) };
    }
    const turnText = documents ? documents.text : effectiveText;
    const result = await this.runChatTurn(
      runtime,
      {
        opId,
        text: withSelectTarget(turnText, pointed, 4_000),
        target,
        mode: mode !== null && !documents ? mode : await this.chatModeFor(runtime, turnText),
      },
      threadId,
    );
    const withWorkItem = workItemId !== null ? { ...result, workItemId } : result;
    return receipts.length > 0 ? { ...withWorkItem, attachments: receipts.map((receipt) => withoutKeys(receipt, ["text", "picture"])) } : withWorkItem;
  }

  /**
   * Where a typed message goes. During and after a build, to steering; before one exists, a requested change revises the
   * plan (B7). Only questions and small talk stay plain chat.
   */
  private async chatModeFor(runtime: ActiveProjectRuntime, text: string): Promise<ChatTurnReplay["mode"]> {
    // M2/B14: a small change, a yes or no to one, or work on code EF has not planned skips the interview.
    const route = await frontDesk(runtime, text, this.frontDeskDeps());
    if (route) return route.kind === "look" ? "chat" : "work";
    if (runtime.phase === "discovering") return "discovery";
    if (runtime.phase === "building" || runtime.phase === "verifying" || runtime.phase === "paused") return "steering";
    const revisable = planIsRevisable(runtime.phase, buildApproved(runtime));
    // A stopped build takes changes to its tasks, as a running one does.
    if (runtime.phase === "stopped" && !revisable) return "steering";
    if (!revisable && runtime.phase !== "complete") return "chat";
    if (revisable && answersAskedChange(runtime.stateDb, text)) return "revision";
    // A plain question costs one call, the answer: it is not sorted first.
    if (revisable && asksOnly(text)) return "chat";
    const { kind } = await this.requireSteeringHandler().classify(runtime, text);
    if (kind === "question" || kind === "talk" || kind === "answer") return "chat";
    return revisable ? "revision" : "steering";
  }

  /** The small-fix card in EF Center: what waits for a yes or no, the answer to it, and undo of the last kept fix. */
  private async quickRpc(method: string, params: Record<string, unknown>): Promise<unknown> {
    const runtime = await this.requireDiscoveryController().ensureProject();
    if (method === "quick.state") return quickState(runtime);
    if (method === "quick.undo") {
      if (this.buildCoordinator?.isRunning || quickChangeRunning(runtime.projectId)) return { ok: false, reply: "EF is changing code. Try again when it has finished." };
      const result = undoKept(runtime);
      return { ok: result.undone, reply: result.reply };
    }
    if (method === "quick.answer") {
      const before = quickState(runtime).waiting;
      if (!before) return { ok: false, reply: "Nothing is waiting for an answer." };
      // Sent as a chat message, so the answer and its result are in chat too.
      const sent = (await this.sendChat({ projectId: runtime.projectId, text: params.answer !== "yes" ? "throw it away" : before.kind === "change" ? "keep it" : "build it" })) as { reply?: unknown };
      // A change that is still waiting was refused (git would not take it, or a build is running).
      const refused = before.kind === "change" && quickState(runtime).waiting?.kind === "change";
      return { ok: !refused, reply: typeof sent.reply === "string" ? sent.reply : "Done." };
    }
    throw new RpcError(RPC_INVALID_REQUEST, `Unknown method ${method}`);
  }

  private frontDeskDeps(projectId?: string): FrontDeskDeps {
    return {
      classify: (runtime, text) => this.requireSteeringHandler().classify(runtime, text),
      build: this.requireBuildCoordinator(),
      gateway: this.requireModelGateway(),
      openCard: () => this.requireDiscoveryController().readActiveCard() !== null,
      ...(projectId !== undefined
        ? { onProgress: (text: string) => this.publishDiscoveryEvents([{ type: "pipeline.activity", payload: { projectId, stage: "coding", text } }]) }
        : {}),
    };
  }

  /** Runs (or re-runs, with the same op id) one chat turn of the given mode. Never throws for a model failure. */
  private async runChatTurn(
    runtime: ActiveProjectRuntime,
    replay: ChatTurnReplay,
    threadId: string | null = null,
  ): Promise<Record<string, unknown>> {
    const { opId, text: effectiveText, target, mode } = replay;
    const controller = this.requireDiscoveryController();
    const projectRuntime = this.requireProjectRuntime();
    const claims = new RunClaimStore(runtime.stateDb);
    const claim = claims.open({
      projectId: runtime.projectId,
      kind: mode === "steering" ? "steering_turn" : "discovery_turn",
      opId,
      // The thread is recorded on the claim so a crash recovery replays the turn into the same chat.
      payload: { text: effectiveText, target, mode, threadId },
    });
    this.liveOps.add(opId);
    this.markLastChange(runtime, false);
    this.thinkingCheckpointer?.begin(runtime.projectId, opId);
    try {
      let result: Record<string, unknown>;
      if (mode === "revision") {
        const begun = projectRuntime.beginChatTurn({ opId, text: effectiveText, target });
        const sorted: Classification = answersAskedChange(runtime.stateDb, effectiveText)
          ? { kind: "answer", targets: [] }
          : await this.requireSteeringHandler().classify(runtime, effectiveText);
        const beforeChange = (): void => this.backupBefore(runtime, "plan-change");
        const revised = await revisePlan({ runtime, text: effectiveText, sorted, pipeline: this.requirePipelineOrchestrator(), beforeChange });
        projectRuntime.completeAssistantTurn(opId, { text: revised.reply, target });
        result = {
          accepted: true,
          ...(revised.restarted ? { restarted: true } : {}),
          messages: controller.listChatMessages(),
          ...this.chatEnvelope(runtime, revised.reply, null, begun.assistant.id),
        };
      } else if (mode === "work") {
        const begun = projectRuntime.beginChatTurn({ opId, text: effectiveText, target });
        const deps = this.frontDeskDeps(runtime.projectId);
        const route = await frontDesk(runtime, effectiveText, deps);
        const reply = route ? await takeRoute(runtime, effectiveText, route, deps) : "There is nothing left to do for that message.";
        projectRuntime.completeAssistantTurn(opId, { text: reply, target });
        result = { accepted: true, messages: controller.listChatMessages(), ...this.chatEnvelope(runtime, reply, null, begun.assistant.id) };
      } else if (mode === "discovery") {
        result = await this.runDiscoveryTurn(runtime, effectiveText, target, opId, threadId);
      } else if (mode === "steering") {
        this.backupBefore(runtime, "plan-change");
        const steeringResult = await this.requireSteeringHandler().handleChatMessage(
          runtime,
          effectiveText,
          target ?? undefined,
          opId,
        );
        result = {
          accepted: true,
          routed: steeringResult.routed,
          messages: controller.listChatMessages(),
          steering: steeringResult,
          ...this.chatEnvelope(runtime, steeringResult.reply, null, steeringResult.turnId ?? null),
        };
      } else {
        result = await this.runPhaseChatTurn(runtime, effectiveText, target, opId);
      }
      if (!this.stopped) this.releaseClaim(claims, claim, "complete");
      return result;
    } catch (error) {
      if (this.stopped) throw error;
      if (mode !== "discovery" && projectRuntime.activeProject()?.phase === "complete") this.markLastChange(runtime, true);
      if (isNoReplyCause(error)) {
        // No usable key: the turn keeps its saved notice, and the RPC fails so the composer shows the reason.
        const noReply = chatNoReplyError(error);
        projectRuntime.completeAssistantTurn(opId, { text: noReply.transcriptText, target });
        this.releaseClaim(claims, claim, "failed");
        throw noReply;
      }
      // A model or provider failure ends the turn with an honest message; the user's message stays saved.
      const safe = safeChatFailure(error);
      this.log("error", `${mode} turn failed`, {
        userChars: effectiveText.length,
        cause: error instanceof Error ? error.name : "unknown",
        detail: redactChatText(error instanceof Error ? error.message : "unknown").slice(0, 240),
      });
      const turn = projectRuntime.completeAssistantTurn(opId, { text: `${safe} The message is saved.`, target });
      this.releaseClaim(claims, claim, "failed");
      return {
        accepted: true,
        messages: controller.listChatMessages(),
        ...this.chatEnvelope(runtime, null, null, turn.id),
      };
    } finally {
      this.modelGateway?.setTurnPictures?.([]);
      this.thinkingCheckpointer?.end(runtime.projectId, opId);
      this.liveOps.delete(opId);
    }
  }

  private markLastChange(runtime: ActiveProjectRuntime, failed: boolean): void {
    if ((runtime.stateDb.getMeta(META_LAST_CHANGE_FAILED) === "true") === failed) return;
    runtime.stateDb.setMeta(META_LAST_CHANGE_FAILED, String(failed));
    this.sectionPublisher.mark(runtime.projectId, ["work"]);
  }

  private releaseClaim(claims: RunClaimStore, claim: RunClaim, outcome: "complete" | "failed"): void {
    try {
      claims.release(claim.id, outcome);
    } catch (error) {
      this.log("warn", "run claim release failed", {
        claimId: claim.id,
        cause: error instanceof Error ? error.message : "unknown",
      });
    }
  }

  private async runDiscoveryTurn(
    runtime: ActiveProjectRuntime,
    text: string,
    target: string | null,
    opId: string,
    threadId: string | null,
  ): Promise<Record<string, unknown>> {
    const controller = this.requireDiscoveryController();
    const res = await controller.handleUserMessage(text, target, opId, threadId);
    this.maybeTriggerPipelineAfterDiscovery(threadId);
    return {
      ...res,
      ...this.chatEnvelope(runtime, res.reply, res.questionCard ?? null, res.turnId ?? null),
    };
  }

  /** The planner model answers in phases without a dedicated handler (plan preview, complete). */
  private async runPhaseChatTurn(
    runtime: ActiveProjectRuntime,
    effectiveText: string,
    target: string | null,
    opId: string,
  ): Promise<Record<string, unknown>> {
    const controller = this.requireDiscoveryController();
    const projectRuntime = this.requireProjectRuntime();
    const modelGateway = this.requireModelGateway();
    const begun = projectRuntime.beginChatTurn({ opId, text: effectiveText, target });
    if (begun.assistant.status === "complete") {
      return {
        accepted: true,
        messages: controller.listChatMessages(),
        ...this.chatEnvelope(runtime, begun.assistant.text, begun.assistant.card, begun.assistant.id),
      };
    }
    if (!modelGateway.routingSummary().configured) {
      throw chatNoReplyError(null);
    }
    this.publishDiscoveryEvents([
      {
        type: "discovery.activity",
        payload: {
          workItemId: runtime.workItemId,
          active: true,
          stage: "chat",
          label: "Thinking — Composing reply...",
          detail: "Waiting for your AI model",
          startedAt: Date.now(),
        },
      },
    ]);
    try {
      const result = await modelGateway.adapterForRole("planner").completeTurn({
        // While planning is stopped the model is told it cannot change how planning runs (B11).
        messages: chatPromptMessages(
          controller.listChatMessages(),
          runtime.phase === "stopped" || readPersistedPlan(runtime.stateDb).status === "rejected",
          [
            statusNote({ phase: runtime.phase, running: this.workRunning(), lastError: readPersistedPlan(runtime.stateDb).error ?? null }),
            planningNote(runtime, this.pipelineOrchestrator?.isRunning() ?? false),
            // Look (M2): on a finished app, a question about the code is answered from its files.
            (runtime.phase === "complete" || isExistingUnplanned(runtime)) && looksLikeCodeQuestion(effectiveText) ? lookNote(runtime.workspaceDir, effectiveText) : "",
          ].filter(Boolean).join("\n\n"),
        ),
        feature: `phase:${runtime.phase}`,
        stage: "chat",
        snapshot: "project",
        conversation: "chat",
        activityLabel: "Chat",
        taskProfile: { kind: "chat" },
      });
      const clean = result.text.trim().slice(0, 4_000);
      const reply = clean.length > 0 ? clean : "The provider returned an empty reply.";
      projectRuntime.completeAssistantTurn(opId, { text: reply, target });
      const stillStopped = runtime.phase === "stopped" || readPersistedPlan(runtime.stateDb).status === "rejected";
      return {
        accepted: true,
        ...(stillStopped ? { planningStopped: true } : {}),
        messages: controller.listChatMessages(),
        ...this.chatEnvelope(runtime, reply, null, begun.assistant.id),
      };
    } finally {
      this.publishDiscoveryEvents([
        {
          type: "discovery.activity",
          payload: {
            workItemId: runtime.workItemId,
            active: false,
            stage: "idle",
            label: "",
            detail: "",
            startedAt: Date.now(),
          },
        },
      ]);
    }
  }

  private createStartupRecovery(): StartupRecovery {
    const projectRuntime = this.requireProjectRuntime();
    return new StartupRecovery({
      projectRuntime,
      isLive: (opId) => this.liveOps.has(opId) || (this.opDeduper?.has(opId) ?? false),
      isPipelineRunning: () => this.pipelineOrchestrator?.isRunning() ?? false,
      replayChatTurn: (runtime, replay) => this.runChatTurn(runtime, replay, replay.threadId ?? null),
      adopt: (opId, promise) => {
        this.liveOps.add(opId);
        const done = promise.finally(() => this.liveOps.delete(opId));
        this.requireOpDeduper().adopt(opId, "chat.send", done);
      },
      routedReply: (runtime, messageId) => this.requireSteeringHandler().routedOutcome(runtime, messageId)?.reply ?? null,
      resumePipeline: (runtime) => {
        void runtime;
        return this.requirePipelineOrchestrator().resumeFromCheckpoint();
      },
      emit: this.brownfieldEmit(),
      log: (level, msg, fields) => this.log(level, msg, fields),
    });
  }

  /**
   * On start, reopens the project that was active when the daemon last stopped and recovers whatever its claims say
   * was interrupted. Does nothing on a fresh profile. Resolves once recovery work is registered, not when it finishes.
   */
  private reconcileAndRecover(): Promise<void> {
    const broker = this.bundle?.broker;
    if (this.stopped || !broker) return Promise.resolve();
    try {
      const registry = broker.reconcileProjects();
      const changed =
        registry.registered.length + registry.orphans.length + registry.needsRepair.length + registry.offline.length;
      if (changed > 0) this.log("info", "project registry reconciled", { ...registry });
    } catch (error) {
      this.log("warn", "project registry reconcile failed", {
        cause: error instanceof Error ? error.message : "unknown",
      });
    }
    return this.recoverActiveProjectOnStart();
  }

  private async recoverActiveProjectOnStart(): Promise<void> {
    try {
      const broker = this.bundle?.broker;
      const projectRuntime = this.projectRuntime;
      if (!broker || !projectRuntime) return;
      const workspaceDir = broker.getSetting("active_workspace_dir");
      if (typeof workspaceDir !== "string" || workspaceDir.length === 0 || !fs.existsSync(workspaceDir)) return;
      const runtime = await projectRuntime.openProject({ workspaceDir });
      runInProject(runtime.projectId, () => this.recoverProject(runtime));
    } catch (error) {
      this.log("warn", "startup recovery skipped", { cause: error instanceof Error ? error.message : "unknown" });
    }
  }

  private recoverProject(runtime: ActiveProjectRuntime): void {
    if (!this.recovery || this.stopped) return;
    try {
      this.recovery.recover(runtime);
      this.recoveredProjects.add(runtime.projectId);
      if (this.unexpectedEndNotice !== null) {
        const message = `${this.unexpectedEndNotice} Your files, answers and finished work are kept.`;
        this.unexpectedEndNotice = null;
        this.publishBusEvents([{ type: "recovery.unexpected_end", payload: { projectId: runtime.projectId, message } }]);
      }
    } catch (error) {
      this.log("error", "project recovery failed", {
        projectId: runtime.projectId,
        cause: error instanceof Error ? error.message : "unknown",
      });
    }
  }

  /** A failed save comes back as a readable `failed` outcome, not an RPC error, so the settings window can say why (BUG-043). */
  private async saveKeyRpc(record: Record<string, unknown>): Promise<unknown> {
    const rawKey = typeof record.rawKey === "string" ? record.rawKey : "";
    try {
      const params = ConnectionsSaveKeyParamsSchema.parse(record);
      return await saveConnectionKey(await this.inspectorContext(), params);
    } catch (error) {
      return saveKeyFailure(error, rawKey);
    }
  }

  private usageReceipts(params: Record<string, unknown>): unknown {
    const parsed = ConnectionsUsageParamsSchema.parse(params);
    this.requireBundle();
    const telemetry = this.telemetryDb();
    if (parsed.op === "insert") {
      return insertUsageReceipts(telemetry, (parsed.receipts ?? []) as unknown as UsageReceiptInput[]);
    }
    const ledger = loadUsageLedger(telemetry);
    const currency = parsed.currency ?? "micro_usd";
    const search = parsed.search ?? "";
    return {
      total: ledger.count({ currency, search }),
      rows: ledger.page({
        currency,
        search,
        limit: parsed.limit ?? 80,
        offset: parsed.offset ?? 0,
      }),
      api: ledger.apiAggregates(),
      windows: ledger.windowAggregates(),
      local: ledger.localAggregate(),
      // Per-role prompt-cache report for the active project, rebuilt from the persisted receipts.
      cache: this.modelGateway?.cacheDiagnostics() ?? null,
    };
  }

  private recordMetric(params: Record<string, unknown>): unknown {
    if (params.kind !== "metric") throw new RpcError(RPC_INVALID_REQUEST, "telemetry kind must be metric");
    if (typeof params.ts !== "number" || !Number.isSafeInteger(params.ts)) {
      throw new RpcError(RPC_INVALID_REQUEST, "telemetry ts must be an integer");
    }
    const attempt = params.attempt === null || typeof params.attempt === "string" ? params.attempt : null;
    let data = params.data;
    if (typeof data === "string") {
      try {
        data = JSON.parse(data) as unknown;
      } catch {
        throw new RpcError(RPC_INVALID_REQUEST, "telemetry data is not JSON");
      }
    }
    this.requireBundle();
    return recordHealthMetric(this.telemetryDb(), { attempt, ts: params.ts, data });
  }

  private subscribe(conn: Conn, params: Record<string, unknown>): unknown {
    const project = typeof params.project === "string" ? params.project : M1_PROJECT_ID;
    const active = this.projectRuntime?.activeProjectSummary();
    const knownProject =
      project === M1_PROJECT_ID ||
      (active !== null && active !== undefined && (project === active.projectId || project === active.workItemId)) ||
      this.isRegisteredProject(project);
    if (!knownProject) throw new RpcError(RPC_INVALID_REQUEST, "unknown project");
    // Fusion M1: a client may follow a set of projects (an embedded panel follows one, the plugin all).
    if (params.projectIds !== undefined) {
      if (!Array.isArray(params.projectIds) || params.projectIds.some((value) => typeof value !== "string")) {
        throw new RpcError(RPC_INVALID_REQUEST, "projectIds must be a list of project ids");
      }
      conn.projectFilter = new Set(params.projectIds as string[]);
    } else {
      conn.projectFilter = null;
    }
    const since = typeof params.since_seq === "number" ? params.since_seq : 0;
    const requestedEpoch = typeof params.stream_epoch === "number" ? params.stream_epoch : this.epoch;
    const latest = this.latestSeq();
    if (requestedEpoch !== this.epoch || since > latest) {
      return { status: "resync_required", current_stream_epoch: this.epoch, latest_seq: latest };
    }
    conn.subscribed = true;
    conn.capturing = true;
    const rows = this.eventsAfter(since);
    const replay = capCatchupReplay(rows);
    if (replay.some((event) => event.type === EVENTS_RESYNC_TYPE)) {
      this.log("debug", "ipc.catchup_capped", {
        rows: rows.length,
        sent: replay.length,
        maxPerProject: CATCHUP_REPLAY_MAX_EVENTS,
      });
    }
    const lastRow = rows.at(-1);
    const replayMax = lastRow ? lastRow.seq : since;
    if (replay.length > 0) this.sendBatch(conn, replay);
    const live = conn.buffered.filter((event) => event.seq > replayMax);
    conn.buffered.length = 0;
    conn.capturing = false;
    if (live.length > 0) this.sendBatch(conn, live);
    const lastLive = live.at(-1);
    return {
      status: "live",
      from_seq: since,
      to_seq: lastLive ? lastLive.seq : replayMax,
      stream_epoch: this.epoch,
    };
  }

  /**
   * The candidate diff of the newest attempt, read from the main repository.
   *
   * A finished attempt's worktree is removed by the coordinator, so `git -C <worktree> diff` cannot
   * work there; every committed object still lives in the project repository, so the diff is taken
   * between the attempt's `base_commit` and its candidate sha.
   */
  private async liveDiff(): Promise<{
    readonly file: string;
    readonly insertions: number;
    readonly deletions: number;
    readonly hunks: readonly {
      readonly index: number;
      readonly header: string;
      readonly lines: readonly { readonly kind: string; readonly text: string }[];
    }[];
  } | null> {
    if (this.opts.simTask) return null;
    const runtime = this.projectRuntime?.activeProject() ?? null;
    if (!runtime) return null;
    let row: { base?: unknown; sha?: unknown } | undefined;
    try {
      row = asSqlDb(runtime.stateDb)
        .prepare(
          `SELECT a.base_commit AS base, c.commit_sha AS sha
             FROM candidates c JOIN attempts a ON a.id = c.attempt
            ORDER BY c.received_at DESC LIMIT 1`,
        )
        .get() as { base?: unknown; sha?: unknown } | undefined;
    } catch {
      return null;
    }
    if (row === undefined || typeof row.base !== "string" || typeof row.sha !== "string") return null;
    const out = await readAttemptDiff(runtime.workspaceDir, row.base, row.sha);
    if (out === null) return null;
    return parseDiffText(out);
  }

  private async diffGet(conn: Conn, params: Record<string, unknown>): Promise<unknown> {
    const live = await this.liveDiff();
    const diff = live ?? this.task.diff();
    const view = this.task.view(this.windowCount());
    const requested = typeof params.file === "string" ? params.file : diff.file;
    if (requested !== diff.file) throw new RpcError(RPC_INVALID_REQUEST, "diff file not found");
    const summary = {
      task: view.taskId,
      file: diff.file,
      ref: view.ref,
      commit: view.commit,
      files: [
        { path: diff.file, insertions: diff.insertions, deletions: diff.deletions, hunks: diff.hunks.length },
      ],
    };
    const hunks = Array.isArray(params.hunks)
      ? params.hunks.filter((item): item is number => typeof item === "number")
      : null;
    if (!hunks) return summary;
    const selected = diff.hunks.filter((hunk) => hunks.includes(hunk.index));
    const body = Buffer.from(JSON.stringify({ hunks: selected }), "utf8");
    if (body.byteLength <= BINARY_CHUNK_BYTES) {
      return { hunks: selected, totalBytes: body.byteLength };
    }
    const streamId = this.nextStream;
    this.nextStream += 1;
    const digest = sha256(body);
    conn.streams.set(streamId, {
      id: streamId,
      data: body,
      offset: 0,
      credits: INITIAL_STREAM_CREDITS,
      sha256: digest,
      ended: false,
    });
    this.pumpStream(conn, streamId);
    return {
      streamId,
      totalBytes: body.byteLength,
      sha256: digest,
      chunkBytes: BINARY_CHUNK_BYTES,
      initialCredits: INITIAL_STREAM_CREDITS,
    };
  }

  private credit(conn: Conn, params: Record<string, unknown>): unknown {
    const streamId = numericParam(params, "streamId", "stream_id");
    const chunks = numericParam(params, "chunks", "credits");
    if (!Number.isInteger(chunks) || chunks < 1 || chunks > MAX_CREDIT_GRANT) {
      throw new RpcError(RPC_INVALID_REQUEST, "invalid credit grant");
    }
    const stream = conn.streams.get(streamId);
    if (!stream || stream.ended) throw new RpcError(RPC_INVALID_REQUEST, "unknown stream");
    if (stream.credits + chunks > MAX_OUTSTANDING_CREDITS) {
      throw new RpcError(RPC_INVALID_REQUEST, "credit window exceeded");
    }
    stream.credits += chunks;
    this.pumpStream(conn, streamId);
    return { streamId, credits: stream.credits };
  }

  private pumpStream(conn: Conn, streamId: number): void {
    const stream = conn.streams.get(streamId);
    if (!stream) return;
    while (stream.credits > 0 && stream.offset < stream.data.byteLength) {
      const end = Math.min(stream.offset + BINARY_CHUNK_BYTES, stream.data.byteLength);
      const slice = stream.data.subarray(stream.offset, end);
      stream.offset = end;
      stream.credits -= 1;
      this.enqueue(conn, FrameCodec.encodeBinary(streamId, slice), false);
    }
    if (!stream.ended && stream.offset >= stream.data.byteLength) {
      stream.ended = true;
      this.notify(conn, "stream.end", { streamId, bytesSent: stream.data.byteLength, sha256: stream.sha256 });
    }
  }

  private publish(type: string): void {
    const event = this.insertEvent(type);
    this.broadcastEvents([event]);
  }

  private maybeTriggerPipelineAfterDiscovery(threadId: string | null = null): void {
    if (this.opts.autoTriggerPipeline === false || this.stopped) return;
    const controller = this.discoveryController;
    const orchestrator = this.pipelineOrchestrator;
    const runtime = this.projectRuntime?.activeProject();
    if (!controller || !orchestrator || !runtime || runtime.phase !== "discovering") return;
    const readiness = controller.snapshotSectionSync().readiness;
    if (readiness && readiness.canStart.ready) {
      orchestrator.triggerAutoIfReady(readiness, threadId);
    }
  }

  private publishBusEvents(events: readonly { readonly type: string; readonly payload: Record<string, unknown> }[]): void {
    this.invalidateProjectSummaries(events);
    this.publishDiscoveryEvents(events as readonly DiscoveryBusEvent[]);
  }

  private noteDiscoveryRunning(): void {
    const runtime = this.projectRuntime?.activeProject();
    if (!runtime || runtime.phase !== "discovering" || !this.pipelineOrchestrator) return;
    this.pipelineOrchestrator.noteDiscoveryRunning(runtime);
  }

  private publishActivityEvent(event: LiveActivityEvent, opts?: { readonly ephemeral?: boolean }): void {
    this.thinkingCheckpointer?.onActivity(event);
    try {
      let projectMode: "readwrite" | "readonly" = "readonly";
      try {
        if (this.bundle?.project.mode === "readwrite") projectMode = "readwrite";
      } catch {
        projectMode = "readonly";
      }
      dispatchLiveActivity({
        event,
        ...(opts ? { opts } : {}),
        projectMode,
        buffer: this.liveActivity,
        persist: (item) => this.publishBusEvents([item]),
        broadcast: (item) => {
          // Only ephemeral activity lands here (it never reaches publishBusEvents), so the swarm sees it once, here.
          this.swarm.observeBus([item]);
          const owner = this.eventProjectId(item.payload);
          if (owner !== null) this.activityFeed.record(owner, item.type, item.payload);
          this.broadcastEvents([
            {
              seq: this.latestSeq(),
              id: crypto.randomUUID(),
              type: item.type,
              payload: item.payload,
              ephemeral: true,
              projectId: this.eventProjectId(item.payload),
            },
          ]);
        },
      });
    } catch {
      // A UI listener must never stall or crash a model stream.
    }
  }

  private publishDiscoveryEvents(
    events: readonly { readonly type: string; readonly payload: Record<string, unknown> }[],
  ): void {
    // Every bus event passes here exactly once: the Reef log, the screen's sections and the activity history.
    // None of the three throws.
    this.swarm.observeBus(events);
    for (const item of events) {
      const projectId = this.eventProjectId(item.payload);
      if (projectId === null) continue;
      this.sectionPublisher.mark(projectId, sectionsForEvent(item.type));
      this.activityFeed.record(projectId, item.type, item.payload);
    }
    const bundle = this.bundle;
    if (!bundle || events.length === 0) return;
    if (bundle.project.mode !== "readwrite") {
      const ephemeral: StoredEvent[] = [];
      for (const item of events) {
        if (item.type === "pipeline.failed" || item.type === "pipeline.reopen_discovery") {
          const projectId = typeof item.payload.projectId === "string" ? item.payload.projectId : "";
          try {
            this.liveActivity.failRunning(projectId);
          } catch {
            // Activity bookkeeping must not block the broadcast.
          }
        }
        ephemeral.push({
          seq: this.latestSeq(),
          id: crypto.randomUUID(),
          type: item.type,
          payload: item.payload,
          ephemeral: true,
          projectId: this.eventProjectId(item.payload),
        });
      }
      this.broadcastEvents(ephemeral);
      return;
    }
    // The 5-second stage heartbeat (a live timer for the window) and the live "pipeline.activity" lines are broadcast only: stored,
    // they would write an outbox row and a board snapshot every few seconds for the whole run.
    const isHeartbeat = (item: { readonly type: string; readonly payload: Record<string, unknown> }): boolean =>
      (item.type === "pipeline.stage" && item.payload.status === "running") || item.type === "pipeline.activity";
    const heartbeats = events.filter(isHeartbeat);
    if (heartbeats.length > 0) {
      this.broadcastEvents(
        heartbeats.map((item) => ({
          seq: this.latestSeq(),
          id: crypto.randomUUID(),
          type: item.type,
          payload: item.payload,
          ephemeral: true,
          projectId: this.eventProjectId(item.payload),
        })),
      );
      events = events.filter((item) => !isHeartbeat(item));
      if (events.length === 0) return;
    }
    const stored: StoredEvent[] = [];
    for (const item of events) {
      if (item.type === "pipeline.stage" || item.type === "pipeline.failed" || item.type === "pipeline.reopen_discovery") {
        try {
          if (item.type === "pipeline.stage") this.liveActivity.applyPipelineStage(item.payload);
          else {
            const projectId = typeof item.payload.projectId === "string" ? item.payload.projectId : "";
            this.liveActivity.failRunning(projectId);
          }
        } catch {
          // Activity bookkeeping must not block the outbox write.
        }
      }
      const id = crypto.randomUUID();
      const rev = this.rev;
      const createdAt = Date.now();
      const subject = typeof item.payload.workItemId === "string" ? item.payload.workItemId : M1_PROJECT_ID;
      const projectId = this.eventProjectId(item.payload);
      const receipt = bundle.queue.submitOperationSync<{ seq: number; id: string; type: string }>({
        opId: `outbox-${id}`,
        kind: "append_outbox",
        request: { id, type: item.type, rev },
        execute: () => {
          const appended = bundle.outbox.appendEvent(
            { id, type: item.type, subject, rev, payload: item.payload, createdAt },
            ["ui_projection"],
          );
          if (projectId !== null) {
            bundle.stateDb
              .prepare("INSERT OR REPLACE INTO outbox_project(seq, project_id) VALUES (?, ?)")
              .run(Number(appended.seq), projectId);
          }
          return { seq: Number(appended.seq), id: appended.id, type: appended.type };
        },
      });
      this.rev += 1;
      stored.push({
        seq: receipt.result.seq,
        id: receipt.result.id,
        type: receipt.result.type,
        payload: item.payload,
        projectId,
      });
    }
    // The end of a build is kept until a chat has said it.
    const building = this.projectRuntime?.activeProject();
    if (building) for (const item of events) noteBuildEvent(building.stateDb, item);
    // Build and pipeline events change task state, so mirror the board projection in the same batch:
    // the cockpit only re-renders when it receives a board.snapshot event.
    if (events.some((item) => item.type.startsWith("build.") || item.type.startsWith("pipeline."))) {
      const runtime = this.projectRuntime?.activeProject();
      if (runtime) {
        try {
          const projection = readBoardProjection(
            asSqlDb(runtime.stateDb),
            this.buildCoordinator?.boardLive(runtime.projectId) ?? {},
          ) as unknown as Record<string, unknown>;
          const id = crypto.randomUUID();
          const receipt = bundle.queue.submitOperationSync<{ seq: number; id: string; type: string }>({
            opId: `outbox-${id}`,
            kind: "append_outbox",
            request: { id, type: "board.snapshot", rev: this.rev },
            execute: () => {
              const appended = bundle.outbox.appendEvent(
                { id, type: "board.snapshot", subject: M1_PROJECT_ID, rev: this.rev, payload: projection, createdAt: Date.now() },
                ["ui_projection"],
              );
              bundle.stateDb
                .prepare("INSERT OR REPLACE INTO outbox_project(seq, project_id) VALUES (?, ?)")
                .run(Number(appended.seq), runtime.projectId);
              return { seq: appended.seq, id, type: "board.snapshot" };
            },
          });
          this.rev += 1;
          stored.push({
            seq: receipt.result.seq,
            id: receipt.result.id,
            type: receipt.result.type,
            payload: projection,
            projectId: runtime.projectId,
          });
        } catch {
          // A projection failure must never block the build event itself.
        }
      }
    }
    this.broadcastEvents(stored);
  }

  private broadcastEvents(events: readonly StoredEvent[]): void {
    if (this.stopped || events.length === 0) return;
    for (const conn of this.clients) {
      if (!conn.authed || !conn.subscribed || conn.dead) continue;
      if (conn.capturing) conn.buffered.push(...events);
      else this.sendBatch(conn, events);
    }
    this.touchIdle();
  }

  private insertEvent(type: string): StoredEvent {
    const bundle = this.requireBundle();
    const view = this.task.view(this.windowCount());
    const id = crypto.randomUUID();
    const rev = this.rev;
    const createdAt = Date.now();
    const receipt = bundle.queue.submitOperationSync<{ seq: number; id: string; type: string }>({
      opId: `outbox-${id}`,
      kind: "append_outbox",
      request: { id, type, rev },
      execute: () => {
        bundle.stateDb
          .prepare(
            "INSERT INTO meta(key, value) VALUES ('m1_view', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
          )
          .run(JSON.stringify(view));
        const appended = bundle.outbox.appendEvent(
          { id, type, subject: view.taskId, rev, payload: view, createdAt },
          ["ui_projection"],
        );
        return { seq: Number(appended.seq), id: appended.id, type: appended.type };
      },
    });
    this.rev += 1;
    return { seq: receipt.result.seq, id: receipt.result.id, type: receipt.result.type, payload: view };
  }

  private eventsAfter(since: number): StoredEvent[] {
    const rows = this.requireState()
      .prepare(
        `SELECT o.seq AS seq, o.id AS id, o.type AS type, o.payload AS payload, p.project_id AS project_id
           FROM outbox o LEFT JOIN outbox_project p ON p.seq = o.seq
          WHERE o.seq > ? ORDER BY o.seq ASC`,
      )
      .all(since) as Array<{ seq: number; id: string; type: string; payload: string; project_id: string | null }>;
    return rows.map((row) => ({
      seq: Number(row.seq),
      id: row.id,
      type: row.type,
      payload: JSON.parse(row.payload) as M1View | Record<string, unknown>,
      projectId: row.project_id ?? null,
    }));
  }

  /** The project an event belongs to: the one it names, else the project the person is working in. */
  private eventProjectId(payload: Record<string, unknown>): string | null {
    const named = payload.projectId;
    if (typeof named === "string" && named.length > 0) return named;
    try {
      return this.projectRuntime?.activeProjectId() ?? null;
    } catch {
      return null;
    }
  }

  private latestSeq(): number {
    const row = this.requireState().prepare("SELECT MAX(seq) AS maxSeq FROM outbox").get() as
      | { maxSeq?: number | null }
      | undefined;
    return Number(row?.maxSeq ?? 0);
  }

  private sendBatch(conn: Conn, all: readonly StoredEvent[]): void {
    // Split before encoding. A project filter skips other projects' events but each chunk keeps its seq span.
    const chunks = planEventBatches(all, conn.projectFilter, EVENT_BATCH_MAX_BYTES);
    if (chunks.length === 0) return;
    if (chunks.length > 1) {
      this.log("debug", "ipc.events_batch_split", {
        method: "events.batch",
        chunks: chunks.length,
        events: all.length,
      });
    }
    for (const chunk of chunks) this.deliverBatch(conn, chunk);
  }

  /** Send one planned chunk. An unexpected frame overflow still halves; that path is an error, a planned split is not. */
  private deliverBatch(conn: Conn, chunk: PlannedBatch): void {
    const params = { from_seq: chunk.from_seq, to_seq: chunk.to_seq, events: chunk.events };
    try {
      this.notify(conn, "events.batch", params);
    } catch (error) {
      const byteLength = Buffer.byteLength(JSON.stringify(params), "utf8");
      this.log("error", "ipc.notify_frame_too_large", {
        method: "events.batch",
        eventCount: chunk.events.length,
        byteLength,
        error: error instanceof Error ? error.message : String(error),
      });
      if (chunk.events.length > 1) {
        const mid = Math.ceil(chunk.events.length / 2);
        const left = chunk.events.slice(0, mid);
        const right = chunk.events.slice(mid);
        const leftLast = left.at(-1);
        const rightLast = right.at(-1);
        if (left[0] && leftLast) this.deliverBatch(conn, { from_seq: left[0].seq, to_seq: leftLast.seq, events: left });
        if (right[0] && rightLast) this.deliverBatch(conn, { from_seq: right[0].seq, to_seq: rightLast.seq, events: right });
      }
    }
  }

  private notify(conn: Conn, method: string, params: unknown): void {
    try {
      this.enqueue(conn, FrameCodec.encodeJson(Buffer.from(JSON.stringify({ jsonrpc: "2.0", method, params }))), true);
    } catch (error) {
      if (error instanceof FrameTooLargeError && method !== "events.batch") {
        const byteLength = Buffer.byteLength(JSON.stringify(params), "utf8");
        this.log("error", "ipc.notify_frame_too_large", {
          method,
          eventCount: 1,
          byteLength,
          error: error.message,
        });
        return;
      }
      throw error;
    }
  }

  private reply(conn: Conn, id: unknown, result: unknown): void {
    this.enqueue(conn, FrameCodec.encodeJson(Buffer.from(JSON.stringify({ jsonrpc: "2.0", id, result }))), true);
  }

  private replyError(conn: Conn, id: unknown, code: number, message: string): void {
    const safeMessage = message.slice(0, 4_000);
    try {
      this.enqueue(
        conn,
        FrameCodec.encodeJson(Buffer.from(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message: safeMessage } }))),
        true,
      );
    } catch (error) {
      this.log("error", "ipc.notify_frame_too_large", {
        method: "rpc.error",
        eventCount: 1,
        byteLength: Buffer.byteLength(safeMessage, "utf8"),
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private fail(conn: Conn, id: unknown, code: number, message: string): void {
    this.replyError(conn, id, code, message);
    conn.socket.end();
    const killer = setTimeout(() => {
      if (!conn.dead) conn.socket.destroy();
    }, 100);
    killer.unref();
  }

  private enqueue(conn: Conn, frame: Buffer, control: boolean): void {
    if (conn.dead) return;
    if (control) conn.control.push(frame);
    else conn.binary.push(frame);
    this.pump(conn);
  }

  private pump(conn: Conn): void {
    if (conn.pumping || conn.dead) return;
    const next = conn.control.shift() ?? conn.binary.shift();
    if (!next) return;
    conn.pumping = true;
    const ok = conn.socket.write(next);
    if (ok) {
      conn.pumping = false;
      this.pump(conn);
    } else {
      conn.socket.once("drain", () => {
        conn.pumping = false;
        this.pump(conn);
      });
    }
  }

  private readOp(opId: string): { hash: string; result: unknown } | null {
    const row = this.requireState().prepare("SELECT request_hash, result FROM operations WHERE op_id = ?").get(opId) as
      | { request_hash?: string; result?: string }
      | undefined;
    if (!row?.request_hash || !row.result) return null;
    return { hash: row.request_hash, result: JSON.parse(row.result) as unknown };
  }

  private writeOp(opId: string, method: string, hash: string, result: unknown): void {
    this.requireState()
      .prepare(
        "INSERT INTO operations(op_id, kind, request_hash, result, committed_rev, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(opId, method, hash, JSON.stringify(result), this.rev, Date.now());
  }

  private restoreTask(): void {
    const row = this.requireState().prepare("SELECT value FROM meta WHERE key = 'm1_view'").get() as
      | { value?: string }
      | undefined;
    if (!row?.value) return;
    const parsed: unknown = JSON.parse(row.value);
    if (isM1View(parsed)) this.task.restore(parsed);
  }

  private readEpoch(): number {
    const db = this.requireState();
    const row = db.prepare("SELECT value FROM meta WHERE key = 'stream_epoch'").get() as { value?: string } | undefined;
    if (!row?.value) {
      db.prepare("INSERT INTO meta(key, value) VALUES ('stream_epoch', '1')").run();
      return 1;
    }
    return Number(row.value);
  }

  private windowCount(): number {
    let count = 0;
    for (const conn of this.clients) {
      if (conn.authed && !conn.dead) count += 1;
    }
    return count;
  }

  /**
   * True while real work is running: an idle daemon may only die when no window is open AND no
   * build or pipeline stage is in flight (SimulatedTask alone is not the whole story).
   */
  /** What the backend is doing, for the alive file (S3). */
  currentStep(): string {
    if (this.buildCoordinator?.isRunning === true) return "a build";
    if ((this.pipelineOrchestrator as { inFlight?: unknown } | null)?.inFlight != null) return "architecture or planning";
    return this.liveOps.size > 0 ? "a chat reply" : "idle";
  }

  /** Long work only: the chat turn asking this is itself a live op. */
  private workRunning(): string {
    const step = this.currentStep();
    return step === "a chat reply" ? "idle" : step;
  }

  /** Told once, in the chat of the first project recovered after a session that ended without a reason (S3). */
  noticeUnexpectedEnd(text: string): void {
    this.unexpectedEndNotice = text;
  }

  private unexpectedEndNotice: string | null = null;

  private hasActiveRealWork(): boolean {
    // S6: a chat reply being written, and work in any project, count too.
    if (this.liveOps.size > 0) return true;
    const working = (build: { readonly isRunning: boolean } | null | undefined, pipeline: unknown): boolean =>
      build?.isRunning === true || (pipeline as { inFlight?: unknown } | null)?.inFlight != null;
    if ((this.contexts?.all() ?? []).some((context) => working(context.build, context.pipeline))) return true;
    return working(this.buildCoordinator, this.pipelineOrchestrator);
  }

  private touchIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    if (this.stopped || this.opts.idleMs <= 0 || this.startupGate !== null) return;
    if (this.windowCount() === 0) {
      const exitProcess = this.opts.exitProcess;
      // Until the first window authenticates, the longer initial wait applies, so a pre-started daemon outlives a slow window.
      const delay = this.everAuthed ? this.opts.idleMs : Math.max(this.opts.idleMs, this.opts.initialIdleMs ?? this.opts.idleMs);
      this.idleTimer = setTimeout(() => {
        // Checked again at the moment of stopping: work still running starts a new wait instead.
        if (this.windowCount() > 0 || this.task.isActive() || this.hasActiveRealWork()) this.touchIdle();
        else this.exitAfterShutdown("idle", exitProcess);
      }, delay);
    }
  }

  private writeReady(): void {
    const body = {
      pid: process.pid,
      pipe: this.opts.pipePath,
      daemonVersion: this.opts.daemonVersion,
      profile: path.resolve(this.opts.profileDir),
      electronRunAsNode: process.env.ELECTRON_RUN_AS_NODE === "1",
      readers: this.bundle?.readers.size ?? 0,
    };
    fs.writeFileSync(readyFilePath(this.opts.profileDir), JSON.stringify(body));
  }

  private requireState(): SqlDb {
    return this.requireBundle().stateDb;
  }

  private async inspectorContext(): Promise<InspectorInboxContext> {
    const bundle = this.requireBundle();
    const runtime = this.projectRuntime?.activeProject() ?? null;
    const fixture = this.task.diff();
    const live = await this.liveDiff();
    // `state` is the connection-shaped view an inspector RPC can prepare on; `project` is the full
    // project state db. Passing the project db as `state` was both a type error and the wrong scope.
    return {
      state: runtime ? asSqlDb(runtime.stateDb) : bundle.stateDb,
      project: runtime ? runtime.stateDb : bundle.project,
      broker: bundle.broker,
      profileDir: this.opts.profileDir,
      diffFile: live?.file ?? fixture.file,
      diffHunks: live?.hunks ?? fixture.hunks,
    };
  }

  /** Logs a handler that held the loop (sync) or took too long to answer (total). Cheap: one comparison unless slow. */
  private noteRpcTiming(method: string, startedAt: number, phase: "sync" | "total"): void {
    const ms = performance.now() - startedAt;
    if (ms <= RPC_SLOW_MS) return;
    this.log("warn", phase === "sync" ? "rpc.slow_sync" : "rpc.slow", { method, ms: Math.round(ms) });
  }

  private replyFailure(conn: Conn, id: unknown, error: unknown): void {
    const message = error instanceof Error ? error.message : "internal error";
    this.log("warn", "rpc failure", {
      rpcId: typeof id === "string" || typeof id === "number" ? id : null,
      code: error instanceof RpcError ? error.code : error instanceof InspectorInboxError || error instanceof ZodError ? RPC_INVALID_REQUEST : RPC_INTERNAL_ERROR,
      error: message.slice(0, 300),
    });
    if (error instanceof RpcError) {
      this.replyError(conn, id, error.code, error.message.slice(0, 4_000));
      return;
    }
    if (error instanceof InspectorInboxError || error instanceof ZodError) {
      const said = error instanceof ZodError ? plainZodError(error.issues) : error.message;
      this.replyError(conn, id, RPC_INVALID_REQUEST, said.slice(0, 4_000));
      return;
    }
    this.replyError(conn, id, RPC_INTERNAL_ERROR, plainError(message).slice(0, 4_000));
  }

  private requireBundle(): OpenDatabases {
    if (!this.bundle) throw new RpcError(RPC_INTERNAL_ERROR, "state database is closed");
    return this.bundle;
  }

  private isRegisteredProject(projectId: string): boolean {
    try {
      const record = this.bundle?.broker.getProject(projectId);
      return record !== null && record !== undefined && record.status !== "removed";
    } catch {
      return false;
    }
  }

  /** Drops one project's cached summary so the next call reads it again. A missing id marks every cached project. */
  private invalidateProjectSummaries(events: readonly { readonly type: string; readonly payload: Record<string, unknown> }[]): void {
    for (const event of events) {
      if (!summaryInvalidatingEvent(event.type)) continue;
      const named = event.payload.projectId;
      if (typeof named === "string" && named.length > 0) {
        this.summaryInvalidated.add(named);
        continue;
      }
      for (const id of this.summaryCache.keys()) this.summaryInvalidated.add(id);
    }
  }

  /** `projects.summary` (plan section 15.4 B): one row per EF project, for sidebar badges and the All projects panel. */
  private projectsSummaryRpc(): unknown {
    const runtime = this.requireProjectRuntime();
    const broker = this.requireBundle().broker;
    const gateway = this.modelGateway;
    const openIds = new Set(runtime.listOpenProjects().map((project) => project.projectId));
    return {
      foregroundProjectId: runtime.foregroundProjectId(),
      m1Degraded: this.m1DegradedMessage,
      projects: withArchived(broker, summarizeProjects({
        records: broker.listProjects(),
        profileDir: this.opts.profileDir,
        foregroundProjectId: runtime.foregroundProjectId(),
        cache: {
          now: Date.now(),
          ttlMs: PROJECT_SUMMARY_TTL_MS,
          entries: this.summaryCache,
          invalidated: this.summaryInvalidated,
          isOpen: (projectId) => openIds.has(projectId),
        },
        open: (projectId) => {
          if (!openIds.has(projectId)) return null;
          return runInProject(projectId, () => {
            const project = runtime.activeProject();
            if (!project || project.projectId !== projectId) return null;
            const context = this.contexts?.peek(projectId);
            return {
              stateDb: project.stateDb,
              title: project.title,
              workers: context?.build.activeSessions.size ?? 0,
              building: context?.build.isRunning ?? false,
              planning: context?.pipeline.isRunning() ?? false,
              lastBuild: context?.build.lastCrash ? "failed" : (context?.build.lastRunResult?.status ?? null),
              spentMicroUsd: gateway ? gateway.spentMicroUsd() : null,
            };
          });
        },
      })),
    };
  }

  /** `projects.setForeground {projectId}`: a pure switch. Work in every other project keeps running. */
  private async setForegroundRpc(params: Record<string, unknown>): Promise<unknown> {
    const projectId = typeof params.projectId === "string" ? params.projectId : "";
    if (projectId.length === 0) throw new RpcError(RPC_INVALID_REQUEST, "projectId required");
    if (WAITS_FOR_RECOVERY.has("project.open")) await this.recoveryGate;
    let runtime: ActiveProjectRuntime;
    try {
      runtime = await this.requireProjectRuntime().setForeground(projectId);
    } catch (error) {
      throw new RpcError(RPC_INVALID_REQUEST, error instanceof Error ? error.message : "unknown project");
    }
    if (!this.recoveredProjects.has(runtime.projectId)) {
      runInProject(runtime.projectId, () => this.recoverProject(runtime));
    }
    this.multiProjectBroker?.setForegroundProject(runtime.projectId);
    return { foregroundProjectId: runtime.projectId, title: runtime.title, phase: runtime.phase };
  }

  private requireProjectRuntime(): ProjectRuntimeManager {
    if (!this.projectRuntime) throw new RpcError(RPC_INTERNAL_ERROR, "project runtime is closed");
    return this.projectRuntime;
  }

  private requireModelGateway(): ModelGateway {
    if (!this.modelGateway) throw new RpcError(RPC_INTERNAL_ERROR, "model gateway is closed");
    return this.modelGateway;
  }

  private requireDiscoveryController(): DiscoveryController {
    if (!this.discoveryController) throw new RpcError(RPC_INTERNAL_ERROR, "discovery controller is closed");
    return this.discoveryController;
  }

  private requirePipelineOrchestrator(): PipelineOrchestrator {
    if (!this.pipelineOrchestrator) throw new RpcError(RPC_INTERNAL_ERROR, "pipeline orchestrator is closed");
    return this.pipelineOrchestrator;
  }

  private requireBuildCoordinator(): BuildCoordinator {
    if (!this.buildCoordinator) throw new RpcError(RPC_INTERNAL_ERROR, "build coordinator is closed");
    return this.buildCoordinator;
  }

  private requireSteeringHandler(): SteeringHandler {
    if (!this.steeringHandler) throw new RpcError(RPC_INTERNAL_ERROR, "steering handler is closed");
    return this.steeringHandler;
  }

  private drop(conn: Conn): void {
    if (conn.dead) return;
    conn.dead = true;
    this.hostBridge.unregister(conn.hostConn);
    if (conn.handshake) clearTimeout(conn.handshake);
    this.clients.delete(conn);
    conn.socket.destroy();
    this.touchIdle();
  }

  /** Bus publish for brownfield passes. A failed step is also written to harnessd.jsonl with its step, code and message. */
  private brownfieldEmit(): (type: string, payload: Record<string, unknown>) => void {
    return (type, payload) => {
      if (type === "brownfield.step.failed") {
        this.log("error", "brownfield.step.failed", {
          projectId: payload.projectId,
          step: payload.step,
          code: payload.code ?? null,
          message: payload.message,
        });
      }
      this.publishBusEvents([{ type, payload }]);
    };
  }

  private log(level: string, msg: string, fields: Record<string, unknown> = {}): void {
    const file = logFilePath(this.opts.profileDir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const token = this.token;
    const raw = JSON.stringify({ ts: Date.now(), level, msg, ...fields });
    const line = token.length > 0 ? raw.replaceAll(token, "[redacted]") : raw;
    fs.appendFileSync(file, `${line}\n`);
  }
}

/** Phase, plan snapshot, and spend: the summary for that project is stale. */
export function summaryInvalidatingEvent(type: string): boolean {
  return (
    type === "spend.updated" ||
    type === "build.completed" ||
    type === "build.failed" ||
    type === "build.paused" ||
    type === "build.stopped" ||
    type === "recovery.unexpected_end" ||
    type === "pipeline.plan_preview" ||
    type === "pipeline.failed" ||
    type === "pipeline.stage" ||
    type === "pipeline.reopen_discovery"
  );
}

function isResumeStage(value: unknown): value is ResumeStage {
  return (
    value === "discovery" ||
    value === "spec_expansion" ||
    value === "research" ||
    value === "architecture" ||
    value === "planning" ||
    value === "plan_preview" ||
    value === "coding"
  );
}

/** Calls that only read, so they never need the screen to be told about a change. */
const READ_ONLY_METHOD = /(\.(get|list|status|summary|tail|since|url|readiness|explain|ping|probe|detail)|^(connections|diagnostics|host|links)\..*)$/;

class RpcError extends Error {
  readonly code: number;

  constructor(code: number, message: string) {
    super(message);
    this.name = "RpcError";
    this.code = code;
  }
}

function isProtocol(value: string): boolean {
  return SUPPORTED_PROTOCOLS.some((item) => item === value);
}

function errorCode(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) return String(error.code);
  return "";
}

async function clearStalePipe(pipePath: string): Promise<void> {
  try {
    await fs.promises.stat(pipePath);
  } catch {
    return;
  }
  if (await pipeAcceptsConnections(pipePath)) throw new PipeInUseError(pipePath);
  await fs.promises.unlink(pipePath);
}

function pipeAcceptsConnections(pipePath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect(pipePath);
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(false);
    }, 200);
    socket.once("connect", () => {
      clearTimeout(timer);
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
}

function withoutOperation(params: Record<string, unknown>): Record<string, unknown> {
  const next = { ...params };
  delete next.op_id;
  return next;
}

/** The chat thread id a plugin sends (its OpenCode session id), or null when the request carries none or a malformed one. */
function readChatThreadId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= 128 ? trimmed : null;
}

/** Archiving is a setting beside the project list, so it is added to each summary row here. */
function withArchived<T extends { readonly projectId: string }>(
  broker: { isProjectArchived(id: string): boolean },
  rows: readonly T[],
): readonly (T & { readonly archived: boolean })[] {
  return rows.map((row) => ({ ...row, archived: broker.isProjectArchived(row.projectId) }));
}

function paramsWithOperation(record: Record<string, unknown>): unknown {
  const params = record.params;
  const operation = record.op_id;
  if (!params || typeof params !== "object" || Array.isArray(params)) return params;
  if (typeof operation !== "string" || operation.length === 0) return params;
  const body = params as Record<string, unknown>;
  if (typeof body.op_id === "string" && body.op_id.length > 0) return params;
  return { ...body, op_id: operation };
}

function isPromise(value: unknown): value is Promise<unknown> {
  return typeof value === "object" && value !== null && typeof (value as Promise<unknown>).then === "function";
}

function numericParam(params: Record<string, unknown>, primary: string, alias: string): number {
  const value = params[primary] ?? params[alias];
  return typeof value === "number" ? value : -1;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** Turns `git diff` output into the inspector's hunk shape (index, header, typed lines). */
function parseDiffText(text: string): {
  readonly file: string;
  readonly insertions: number;
  readonly deletions: number;
  readonly hunks: readonly {
    readonly index: number;
    readonly header: string;
    readonly lines: readonly { readonly kind: string; readonly text: string }[];
  }[];
} | null {
  const hunks: { index: number; header: string; lines: { kind: string; text: string }[] }[] = [];
  let file = "";
  let insertions = 0;
  let deletions = 0;
  let current: { index: number; header: string; lines: { kind: string; text: string }[] } | null = null;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("+++ b/")) {
      file = line.slice(6).trim();
      continue;
    }
    if (line.startsWith("@@")) {
      current = { index: hunks.length, header: line, lines: [] };
      hunks.push(current);
      continue;
    }
    if (current === null) continue;
    if (line.startsWith("+")) {
      insertions += 1;
      current.lines.push({ kind: "add", text: line.slice(1) });
    } else if (line.startsWith("-")) {
      deletions += 1;
      current.lines.push({ kind: "del", text: line.slice(1) });
    } else if (line.startsWith(" ")) {
      current.lines.push({ kind: "context", text: line.slice(1) });
    }
  }
  if (hunks.length === 0) return null;
  return { file: file.length > 0 ? file : "unknown", insertions, deletions, hunks };
}

function asSqlDb(projectDb: ProjectStateDb): SqlDb {
  return {
    prepare(sql: string) {
      const stmt = projectDb.writer.prepare(sql);
      return {
        all(...args: unknown[]) {
          return stmt.all(args as SqlValue[]);
        },
        get(...args: unknown[]) {
          return stmt.get(args as SqlValue[]);
        },
        run(...args: unknown[]) {
          return stmt.run(args as SqlValue[]);
        },
      };
    },
    exec(sql: string) {
      projectDb.writer.exec(sql);
    },
  };
}

export function createHarnessDaemon(options: HarnessdOptions): HarnessDaemon {
  return new HarnessDaemon(options);
}
