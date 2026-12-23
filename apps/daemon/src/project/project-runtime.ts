import { deleteOwnedFolder, protectFolder, runBackupBefore } from "@ef-harness/db";
import crypto from "node:crypto";
import { releasePauseHolds } from "../execution/build-outcome.js";
import { restoreErasedAnswers } from "../discovery/restore-erased-answers.js";
import fs from "node:fs";
import path from "node:path";
import { dependencyStoreRootOf, removeWarmPool } from "@ef-harness/planner";
import {
  APP_SUPPORTED_SCHEMA_VERSION,
  DEFAULT_APP_VERSION,
  GlobalBrokerDb,
  ProjectStateDb,
  TelemetryDb,
  canonicalProjectPath,
  defaultHarnessDataRoot,
  ensureHarnessDataLayout,
  openProjectStateDb,
  DatabaseVersionTooNewError,
  resolveProjectPaths,
  type SqliteConnection,
  type SqlValue,
} from "@ef-harness/db";
import {
  DiscoverySessionManager,
  FileDraftStore,
  assertDecisionFields,
  claimLegacyTurnsStatement,
  decisionFieldsJson,
  localContentHash,
  turnThreadScope,
  type DecisionFields,
  type DiscoveryModelPort,
  type DraftStore,
  type KnowledgeGraphRepo,
  type QuestionCard,
} from "@ef-harness/discovery";
import { initializeNewRepo } from "@ef-harness/git-engine";
import { scopedProjectId } from "./project-scope.js";
import { META_CHOSEN_FOLDER } from "../discovery/discovery-existing-code.js";
import { allocateSubfolder, classifyWorkspace, refuseSubfolderIn, sameFolder, slugForTitle, isNetworkAddress, NETWORK_ADDRESS_REFUSED } from "./workspace-choice.js";
import { repriceStaleDeepSeekReceipts } from "../models/model-gateway.js";

export const PROJECT_PIPELINE_PHASES = [
  "discovering",
  "spec_expansion",
  "research",
  "architecture",
  "planning",
  "plan_preview",
  "building",
  "verifying",
  "complete",
  "paused",
  // A failed or stalled run: not a discovery gap, and not auto-run again. Retry is accepted from here.
  "stopped",
] as const;

export type ProjectPipelinePhase = (typeof PROJECT_PIPELINE_PHASES)[number];

export type ActiveQuestionCard = QuestionCard | Record<string, unknown>;

export type ChatTurnStatus = "streaming" | "complete" | "interrupted";

export interface PersistedChatTurn {
  readonly seq: number;
  readonly id: string;
  readonly workItemId: string;
  readonly role: "user" | "assistant";
  readonly target: string | null;
  readonly text: string;
  readonly card: ActiveQuestionCard | null;
  readonly meta: Record<string, unknown> | null;
  readonly createdAt: number;
  /** `complete` unless the turn was written while a reply was streaming (durable turns, state v4). */
  readonly status: ChatTurnStatus;
  /** The request that produced this turn. Unique per role, so a retried request never adds a second row. */
  readonly opId: string | null;
  /** The user turn an assistant turn answers. */
  readonly parentTurn: string | null;
  readonly updatedAt: number | null;
}

export interface BeginChatTurnInput {
  readonly opId: string;
  readonly text: string;
  readonly target?: string | null;
  readonly workItemId?: string | null;
}

export interface BegunChatTurn {
  readonly user: PersistedChatTurn;
  /** The assistant row, inserted as `streaming` before any model work (or the existing one on a retry). */
  readonly assistant: PersistedChatTurn;
}

export interface CompleteAssistantTurnInput {
  readonly text: string;
  readonly card?: ActiveQuestionCard | null;
  readonly meta?: Record<string, unknown> | null;
  readonly status?: "complete" | "interrupted";
  readonly target?: string | null;
}

export interface AppendChatTurnInput {
  readonly id?: string;
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly target?: string | null;
  readonly workItemId?: string | null;
  readonly card?: ActiveQuestionCard | null;
  readonly meta?: Record<string, unknown> | null;
  readonly createdAt?: number;
  /** When set, a second append with the same op id and role returns the first row instead of inserting. */
  readonly opId?: string;
}

export interface ListTurnsOptions {
  readonly limit?: number;
  readonly afterSeq?: number;
}

export interface ActiveProjectSummary {
  readonly projectId: string;
  readonly workItemId: string;
  readonly title: string;
  readonly workspaceDir: string;
  readonly stateDbPath: string;
  readonly phase: ProjectPipelinePhase;
  readonly turnCount: number;
  readonly hasActiveCard: boolean;
  readonly activeCard: ActiveQuestionCard | null;
}

export interface ActiveProjectRuntime {
  readonly projectId: string;
  readonly workItemId: string;
  readonly title: string;
  readonly workspaceDir: string;
  readonly stateDbPath: string;
  readonly phase: ProjectPipelinePhase;
  readonly stateDb: ProjectStateDb;
  readonly telemetryDb: TelemetryDb;
  readonly discovery: DiscoverySessionManager;
  readonly drafts: DraftStore;
  readonly turns: readonly PersistedChatTurn[];
  readonly activeCard: ActiveQuestionCard | null;
}

export interface ProjectWriteState {
  readonly writable: boolean;
  readonly ownerPid: number | null;
  readonly message: string | null;
}

export interface CreateProjectInput {
  readonly workspaceDir: string;
  readonly title: string;
  readonly workItemId?: string;
  readonly consentToken?: string;
  /** A new project even when this folder already is one: it gets its own subfolder. */
  readonly separate?: boolean;
  /** Put the project in `workspaceDir` itself though it has files: the owner named it. */
  readonly inPlace?: boolean;
}

export interface OpenProjectInput {
  readonly workspaceDir: string;
}

export interface EnsureActiveProjectInput {
  readonly defaultRootDir: string;
  readonly title?: string;
}

export interface ProjectRuntimeManagerOptions {
  readonly profileDir?: string;
  readonly appVersion?: string;
  readonly broker?: GlobalBrokerDb;
  readonly stateDb?: ProjectStateDb;
  readonly telemetry?: TelemetryDb;
  readonly now?: () => number;
  readonly discoveryModel?: DiscoveryModelPort;
  readonly consentToken?: string;
  readonly gitBinary?: string;
  readonly onLog?: (level: "info" | "warn" | "error", msg: string, fields: Record<string, unknown>) => void;
}

const META_WORKSPACE_DIR = "project_workspace_dir";
const META_PROJECT_TITLE = "project_title";
const META_WORK_ITEM_ID = "work_item_id";
const META_PIPELINE_PHASE = "pipeline_phase";
const META_ACTIVE_CARD = "active_question_card";

const SETTING_ACTIVE_PROJECT_ID = "active_project_id";
const SETTING_ACTIVE_WORKSPACE_DIR = "active_workspace_dir";

const DEFAULT_WORK_ITEM_ID = "WI-PROJECT";
const DEFAULT_CONSENT_TOKEN = "project-bootstrap";

const PHASE_SET = new Set<string>(PROJECT_PIPELINE_PHASES);

const PHASE_TO_PROJECT_STATE: Readonly<Record<Exclude<ProjectPipelinePhase, "paused">, string>> = {
  discovering: "DISCOVERY",
  spec_expansion: "SPEC_COMPLETE",
  research: "UPFRONT_DOCS",
  architecture: "UPFRONT_DOCS",
  planning: "PHASE0",
  plan_preview: "PREVIEW",
  building: "WAVES",
  verifying: "COMPLETION",
  complete: "LANDED",
  // Stopped keeps the planning state: a failed run's Retry resumes from planning checkpoints.
  stopped: "PHASE0",
};

const COUNTABLE_TABLES = new Set([
  "work_items",
  "discovery_scopes",
  "scope_criteria",
  "discovery_batches",
  "turns",
  "operations",
  "nodes",
]);

export function isProjectPipelinePhase(value: unknown): value is ProjectPipelinePhase {
  return typeof value === "string" && PHASE_SET.has(value);
}

interface InternalProjectHandle {
  readonly projectId: string;
  readonly workItemId: string;
  readonly title: string;
  readonly workspaceDir: string;
  readonly stateDbPath: string;
  readonly stateDb: ProjectStateDb;
  readonly ownsStateDb: boolean;
  readonly telemetryDb: TelemetryDb;
  readonly ownsTelemetryDb: boolean;
  readonly discovery: DiscoverySessionManager;
  readonly drafts: DraftStore;
}

/**
 * Manages the active project's Git workspace, SQLite `state.db`, persistent
 * `DiscoverySessionManager`, pipeline phase, question card, and chat turn log.
 */
export class ProjectRuntimeManager {
  /** Set once shutdown begins: a reply cut off now stays open, and the next start answers it properly. */
  private leavingRepliesOpen = false;
  private readonly profileDir: string;
  private readonly appVersion: string;
  private readonly now: () => number;
  private readonly discoveryModel: DiscoveryModelPort | undefined;
  private readonly consentToken: string;
  private readonly gitBinary: string | undefined;
  private readonly injectedBroker: GlobalBrokerDb | undefined;
  private readonly injectedStateDb: ProjectStateDb | undefined;
  private readonly injectedTelemetry: TelemetryDb | undefined;
  private ownedBroker: GlobalBrokerDb | null = null;
  private readonly onLog:
    | ((level: "info" | "warn" | "error", msg: string, fields: Record<string, unknown>) => void)
    | undefined;
  private readonly openHandles = new Map<string, InternalProjectHandle>();
  private activeHandle: InternalProjectHandle | null = null;
  private closed = false;

  constructor(options: ProjectRuntimeManagerOptions = {}) {
    this.profileDir = path.resolve(options.profileDir ?? defaultHarnessDataRoot());
    this.appVersion = options.appVersion ?? DEFAULT_APP_VERSION;
    this.now = options.now ?? (() => Date.now());
    this.discoveryModel = options.discoveryModel;
    this.consentToken = options.consentToken ?? DEFAULT_CONSENT_TOKEN;
    this.gitBinary = options.gitBinary;
    this.injectedBroker = options.broker;
    this.injectedStateDb = options.stateDb;
    this.injectedTelemetry = options.telemetry;
    this.onLog = options.onLog;
  }

  async createProject(input: CreateProjectInput): Promise<ActiveProjectRuntime> {
    this.assertOpen();
    const title = validateTitle(input.title);
    const placed = this.placeNewWorkspace(validateWorkspaceInput(input.workspaceDir), title, input.separate === true, input.inPlace === true);
    if (placed.kind === "existing") return this.openProject({ workspaceDir: placed.workspaceDir });
    const resolvedWorkspace = placed.workspaceDir;
    ensureDirectory(resolvedWorkspace);
    if (!fs.existsSync(path.join(resolvedWorkspace, ".git"))) {
      await initializeNewRepo({
        cwd: resolvedWorkspace,
        userExplicitConsentToken: input.consentToken ?? this.consentToken,
        ...(this.gitBinary !== undefined ? { gitBinary: this.gitBinary } : {}),
      });
    }

    const broker = this.requireBroker();
    const timestamp = this.now();
    const existing = broker.findProjectByPath(resolvedWorkspace);
    const projectId = existing ? existing.id : deriveProjectId(resolvedWorkspace);
    if (existing) {
      broker.markProjectOpened(projectId, timestamp);
      broker.markProjectSeen(projectId, timestamp);
    } else {
      broker.registerProject({
        id: projectId,
        path: resolvedWorkspace,
        displayName: title,
        schemaVersion: APP_SUPPORTED_SCHEMA_VERSION,
        lastOpenedAt: timestamp,
        lastSeenAt: timestamp,
      });
    }

    const handle = this.openOrReuseHandle({
      projectId,
      workspaceDir: resolvedWorkspace,
      title,
      requestedWorkItemId: input.workItemId,
      allowCreateWorkItem: true,
    });
    this.markActive(handle, broker);
    const created = this.snapshotOf(handle);
    // E7: a subfolder means the owner chose a parent folder; record it for the existing-code question. A separate project's
    // parent is another project, not the person's existing code.
    if (placed.kind === "subfolder" && input.separate !== true) created.stateDb.setMeta(META_CHOSEN_FOLDER, validateWorkspaceInput(input.workspaceDir));
    return created;
  }

  /** Whether this exact folder already is a project: a record, or its own saved state. */
  isProject(folder: string): boolean {
    return (
      this.requireBroker().findProjectByPath(folder) !== null ||
      fs.existsSync(resolveProjectPaths(deriveProjectId(folder), this.profileDir).databasePath)
    );
  }

  /**
   * Where a new project's workspace goes (owner decision). A folder that already is a project (a record, or its own state)
   * is used as it is, and so is an empty folder. A folder with other entries gets its own subfolder, unless one of its
   * projects already exists, which is then returned: reopening the folder is idempotent. Existing projects never move.
   * `separate` asks for one more project here: a folder that already is (or holds) one gets another subfolder.
   */
  private placeNewWorkspace(
    folder: string,
    title: string | null,
    separate = false,
    inPlace = false,
  ): { readonly kind: "use" | "existing" | "subfolder"; readonly workspaceDir: string } {
    const broker = this.requireBroker();
    const isProject = this.isProject(folder);
    // The owner named this folder, files and all: it is the project. Still never a home folder, drive root or system one.
    if (inPlace && !isProject) {
      refuseSubfolderIn(folder);
      return { kind: "use", workspaceDir: folder };
    }
    if (isProject ? !separate : classifyWorkspace(folder) === "empty") return { kind: "use", workspaceDir: folder };
    const child = separate ? undefined : [...broker.listProjects()]
      .filter((record) => record.status !== "removed" && fs.existsSync(record.path) && sameFolder(path.dirname(record.path), folder))
      .sort((left, right) => (right.lastOpenedAt ?? 0) - (left.lastOpenedAt ?? 0))[0];
    if (child) return { kind: "existing", workspaceDir: child.path };
    refuseSubfolderIn(folder);
    const workspaceDir = allocateSubfolder(folder, slugForTitle(title), (candidate) =>
        fs.existsSync(candidate) ||
        broker.findProjectByPath(candidate) !== null ||
        // A deleted folder's project data must not come back under a new project of the same name.
        fs.existsSync(resolveProjectPaths(deriveProjectId(candidate), this.profileDir).databasePath),
    );
    return { kind: "subfolder", workspaceDir };
  }

  async openProject(
    input: OpenProjectInput,
    options: { readonly foreground?: boolean } = {},
  ): Promise<ActiveProjectRuntime> {
    this.assertOpen();
    const folder = validateWorkspaceInput(input.workspaceDir);
    if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) {
      throw new Error(`Project workspace directory does not exist: ${folder}`);
    }
    if (this.requireBroker().findProjectByPath(folder) === null) {
      const placed = this.placeNewWorkspace(folder, null);
      if (placed.kind === "existing") return this.openProject({ workspaceDir: placed.workspaceDir }, options);
      if (placed.kind === "subfolder") {
        const created = await this.createProject({ workspaceDir: placed.workspaceDir, title: path.basename(folder) || "EF Project" });
        // E7: the owner's chosen parent, so the existing-code question reads that folder and not the new subfolder.
        created.stateDb.setMeta(META_CHOSEN_FOLDER, folder);
        return created;
      }
    }
    const resolvedWorkspace = folder;

    const broker = this.requireBroker();
    const timestamp = this.now();
    // A row with this folder's id is this folder's project even when its stored path is spelled differently: it is opened,
    // never registered a second time (that would fail with ProjectAlreadyExistsError).
    const existing = broker.findProjectByPath(resolvedWorkspace) ?? broker.getProject(deriveProjectId(resolvedWorkspace));
    const candidateId = existing ? existing.id : deriveProjectId(resolvedWorkspace);
    const candidatePaths = resolveProjectPaths(candidateId, this.profileDir);
    if (existing?.status === "needs_repair" && !fs.existsSync(candidatePaths.databasePath)) {
      throw new Error(
        `Project ${existing.id} needs repair: its state database is missing and was not recreated.`,
      );
    }
    const isNewBrownfieldRepo =
      !existing &&
      !fs.existsSync(candidatePaths.databasePath) &&
      fs.readdirSync(resolvedWorkspace).some((name) => name !== ".ef-harness");
    if (!existing && !fs.existsSync(candidatePaths.databasePath) && !isNewBrownfieldRepo) {
      throw new Error(`No persisted project state found for workspace: ${resolvedWorkspace}`);
    }

    const handle = this.openOrReuseHandle({
      projectId: candidateId,
      workspaceDir: resolvedWorkspace,
      title: existing?.displayName ?? (isNewBrownfieldRepo ? path.basename(resolvedWorkspace) : undefined),
      allowCreateWorkItem: isNewBrownfieldRepo,
    });

    if (existing) {
      broker.markProjectOpened(handle.projectId, timestamp);
      broker.markProjectSeen(handle.projectId, timestamp);
    } else {
      broker.registerProject({
        id: handle.projectId,
        path: handle.workspaceDir,
        displayName: handle.title,
        schemaVersion: APP_SUPPORTED_SCHEMA_VERSION,
        lastOpenedAt: timestamp,
        lastSeenAt: timestamp,
      });
    }

    if (options.foreground !== false) this.markActive(handle, broker);
    return this.snapshotOf(handle);
  }

  async ensureActiveProject(input: EnsureActiveProjectInput): Promise<ActiveProjectRuntime> {
    this.assertOpen();
    const current = this.currentHandle();
    if (current) return this.snapshotOf(current);

    const broker = this.requireBroker();
    const activeId = broker.getSetting(SETTING_ACTIVE_PROJECT_ID);
    if (typeof activeId === "string" && activeId.length > 0) {
      const record = broker.getProject(activeId);
      if (record && fs.existsSync(record.path) && fs.statSync(record.path).isDirectory()) {
        const dbPath = resolveProjectPaths(record.id, this.profileDir).databasePath;
        if (fs.existsSync(dbPath)) {
          return this.openProject({ workspaceDir: record.path });
        }
      }
    }

    const recent = [...broker.listProjects()]
      .filter((record) => record.status !== "removed" && fs.existsSync(record.path))
      .sort((left, right) => (right.lastOpenedAt ?? 0) - (left.lastOpenedAt ?? 0));
    for (const candidate of recent) {
      const dbPath = resolveProjectPaths(candidate.id, this.profileDir).databasePath;
      if (fs.existsSync(dbPath)) {
        return this.openProject({ workspaceDir: candidate.path });
      }
    }

    const rootDir = validateWorkspaceInput(input.defaultRootDir);
    const defaultWorkspaceDir = path.join(rootDir, "default");
    const defaultId = deriveProjectId(defaultWorkspaceDir);
    const defaultDbPath = resolveProjectPaths(defaultId, this.profileDir).databasePath;
    if (
      fs.existsSync(defaultWorkspaceDir) &&
      (broker.findProjectByPath(defaultWorkspaceDir) !== null || fs.existsSync(defaultDbPath))
    ) {
      return this.openProject({ workspaceDir: defaultWorkspaceDir });
    }

    throw new Error("No project is open. Open a folder to start one.");
  }

  /** The project of the current scope (see project-scope.ts), else the foreground project. */
  activeProject(): ActiveProjectRuntime | null {
    this.assertOpen();
    const handle = this.currentHandle();
    return handle ? this.snapshotOf(handle) : null;
  }

  activeProjectSummary(): ActiveProjectSummary | null {
    this.assertOpen();
    const handle = this.currentHandle();
    if (!handle) return null;
    return this.summaryOf(handle);
  }

  /** The summary of one open project, whatever the foreground is. Null when it is not open. */
  projectSummary(projectId: string): ActiveProjectSummary | null {
    this.assertOpen();
    const handle = this.openHandles.get(projectId);
    if (!handle || handle.stateDb.isClosed()) return null;
    return this.summaryOf(handle);
  }

  /** The project the person looks at: what a call without a project id means. */
  foregroundProjectId(): string | null {
    this.assertOpen();
    const handle = this.activeHandle;
    return handle && !handle.stateDb.isClosed() ? handle.projectId : null;
  }

  /** Every project with an open `state.db` in this process. */
  openProjectIds(): readonly string[] {
    this.assertOpen();
    return [...this.openHandles.values()].filter((h) => !h.stateDb.isClosed()).map((h) => h.projectId);
  }

  /** The state database of an open project, foreground or not; null when it is not open. */
  openStateDb(projectId: string): ProjectStateDb | null {
    this.assertOpen();
    const handle = this.openHandles.get(projectId);
    return handle && !handle.stateDb.isClosed() ? handle.stateDb : null;
  }

  isProjectOpen(projectId: string): boolean {
    this.assertOpen();
    const handle = this.openHandles.get(projectId);
    return handle !== undefined && !handle.stateDb.isClosed();
  }

  /**
   * Opens a registered project by id without changing the foreground, so a call that names a background project
   * can reach it. Throws for an id the registry does not know.
   */
  async openProjectById(projectId: string): Promise<ActiveProjectRuntime> {
    this.assertOpen();
    const open = this.openHandles.get(projectId);
    if (open && !open.stateDb.isClosed()) return this.snapshotOf(open);
    const record = this.requireBroker().getProject(projectId);
    if (!record || record.status === "removed") throw new Error(`Unknown project: ${projectId}`);
    return this.openProject({ workspaceDir: record.path }, { foreground: false });
  }

  /** Makes an open (or registered) project the foreground. Nothing else changes: other projects keep running. */
  async setForeground(projectId: string): Promise<ActiveProjectRuntime> {
    const runtime = await this.openProjectById(projectId);
    const handle = this.openHandles.get(runtime.projectId);
    if (!handle) throw new Error(`Project ${projectId} did not open.`);
    this.markActive(handle, this.requireBroker());
    return this.snapshotOf(handle);
  }

  private summaryOf(handle: InternalProjectHandle): ActiveProjectSummary {
    const activeCard = readActiveCard(handle.stateDb);
    return {
      projectId: handle.projectId,
      workItemId: handle.workItemId,
      title: handle.title,
      workspaceDir: handle.workspaceDir,
      stateDbPath: handle.stateDbPath,
      phase: readPhase(handle.stateDb),
      turnCount: countChatTurns(handle.stateDb),
      hasActiveCard: activeCard !== null,
      activeCard,
    };
  }

  appendTurn(input: AppendChatTurnInput): PersistedChatTurn {
    const handle = this.requireActiveHandle();
    const role = input.role;
    if (role !== "user" && role !== "assistant") {
      throw new Error(`Invalid chat turn role: ${String(role)}`);
    }
    const opId = input.opId && input.opId.trim().length > 0 ? input.opId.trim() : null;
    if (opId) {
      const existing = readTurnByOp(handle.stateDb, opId, role);
      if (existing) return existing;
    }
    const id = input.id && input.id.trim().length > 0 ? input.id.trim() : `${role}-${crypto.randomUUID()}`;
    return this.insertTurnRow(handle, {
      id,
      role,
      text: input.text,
      target: input.target ?? null,
      cardJson: input.card !== undefined && input.card !== null ? JSON.stringify(input.card) : null,
      metaJson: input.meta !== undefined && input.meta !== null ? JSON.stringify(input.meta) : null,
      createdAt: input.createdAt ?? this.now(),
      status: "complete",
      opId,
      parentTurn: null,
    });
  }

  /**
   * Starts a durable chat turn. The user row has an id derived from the op id and the assistant row is
   * inserted as `streaming` before any model work, so a crash mid-reply leaves a partial row to continue
   * instead of nothing. Calling it again with the same op id returns the same rows.
   */
  beginChatTurn(input: BeginChatTurnInput): BegunChatTurn {
    const handle = this.requireActiveHandle();
    const opId = input.opId.trim();
    if (opId.length === 0) throw new Error("A chat turn needs an op id.");
    const target = input.target ?? null;
    const user =
      readTurnByOp(handle.stateDb, opId, "user") ??
      this.insertTurnRow(handle, {
        id: userTurnId(opId),
        role: "user",
        text: input.text,
        target,
        cardJson: null,
        metaJson: null,
        createdAt: this.now(),
        status: "complete",
        opId,
        parentTurn: null,
      });
    const assistant =
      readTurnByOp(handle.stateDb, opId, "assistant") ??
      this.insertTurnRow(handle, {
        id: assistantTurnId(opId),
        role: "assistant",
        text: "",
        target,
        cardJson: null,
        metaJson: null,
        createdAt: this.now(),
        status: "streaming",
        opId,
        parentTurn: user.id,
      });
    if (assistant.status === "interrupted") {
      // A retry or recovery is continuing this turn, so it streams again.
      handle.stateDb.writer.run("UPDATE chat_turns SET status = 'streaming', updated_at = ? WHERE id = ?", [
        this.now(),
        assistant.id,
      ]);
      return { user, assistant: { ...assistant, status: "streaming" } };
    }
    return { user, assistant };
  }

  turnByOp(opId: string, role: "user" | "assistant"): PersistedChatTurn | null {
    const handle = this.requireActiveHandle();
    return readTurnByOp(handle.stateDb, opId, role);
  }

  turnById(id: string): PersistedChatTurn | null {
    const handle = this.requireActiveHandle();
    return readChatTurnById(handle.stateDb, id);
  }

  listOpenProjects(): readonly ActiveProjectRuntime[] {
    this.assertOpen();
    const open: ActiveProjectRuntime[] = [];
    for (const handle of this.openHandles.values()) {
      if (!handle.stateDb.isClosed()) open.push(this.snapshotOf(handle));
    }
    return open;
  }

  /** D3: whether this window may save the project, and if not, which one has it. */
  writeState(projectId: string): ProjectWriteState {
    const stateDb = this.openHandles.get(projectId)?.stateDb;
    if (!stateDb || stateDb.mode !== "readonly") return { writable: stateDb !== undefined, ownerPid: null, message: null };
    const owner = stateDb.getOwner();
    const since = owner ? `, open since ${new Date(owner.acquiredAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : "";
    const who = owner ? `Another EF window (process ${String(owner.pid)}${since})` : "Another EF window";
    return {
      writable: false,
      ownerPid: owner?.pid ?? null,
      message: `${who} has this project open, so this view is read-only. Close that window, then choose "Use it here".`,
    };
  }

  /** D3 "Use it here": open the project again, for writing if the other window has let go of it. */
  async useHere(projectId: string): Promise<ProjectWriteState> {
    if (this.writeState(projectId).writable) return this.writeState(projectId);
    this.closeProject(projectId);
    await this.setForeground(projectId);
    return this.writeState(projectId);
  }

  closeProject(projectId: string): boolean {
    this.assertOpen();
    const handle = this.openHandles.get(projectId);
    if (!handle) return false;
    this.openHandles.delete(projectId);
    if (this.activeHandle?.projectId === projectId) {
      this.activeHandle = null;
    }
    // Warm dependency trees are a per-project cache: drop them with the project. The shared package-manager caches stay.
    removeWarmPool(dependencyStoreRootOf(path.dirname(handle.stateDbPath)));
    if (handle.ownsTelemetryDb) {
      handle.telemetryDb.close();
    }
    if (handle.ownsStateDb && !handle.stateDb.isClosed()) {
      handle.stateDb.close();
    }
    return true;
  }

  /** Saves what has streamed so far (visible text and/or live thinking) on the streaming assistant row. */
  checkpointAssistantTurn(opId: string, patch: { readonly text?: string; readonly thinking?: string }): void {
    const handle = this.currentHandle();
    if (!handle) return;
    const id = assistantTurnId(opId);
    const row = handle.stateDb.writer.get("SELECT meta_json, status FROM chat_turns WHERE id = ?", [id]) as
      | { meta_json?: string | null; status?: string }
      | undefined;
    if (!row || row.status === "complete") return;
    let meta: Record<string, unknown> = {};
    if (typeof row.meta_json === "string" && row.meta_json.length > 0) {
      try {
        meta = JSON.parse(row.meta_json) as Record<string, unknown>;
      } catch {
        meta = {};
      }
    }
    if (patch.thinking !== undefined) meta = { ...meta, thinking: patch.thinking };
    const metaJson = JSON.stringify(meta);
    if (patch.text !== undefined) {
      handle.stateDb.writer.run("UPDATE chat_turns SET text = ?, meta_json = ?, updated_at = ? WHERE id = ?", [
        patch.text,
        metaJson,
        this.now(),
        id,
      ]);
    } else {
      handle.stateDb.writer.run("UPDATE chat_turns SET meta_json = ?, updated_at = ? WHERE id = ?", [
        metaJson,
        this.now(),
        id,
      ]);
    }
  }

  /**
   * Finishes the assistant row of a durable turn as `complete` (or `interrupted`). If the row does not
   * exist yet, it is inserted already finished. Safe to call again with the same op id: the row is rewritten,
   * never duplicated.
   */
  leaveOpenRepliesForNextStart(): void {
    this.leavingRepliesOpen = true;
  }

  completeAssistantTurn(opId: string, input: CompleteAssistantTurnInput): PersistedChatTurn {
    const handle = this.requireActiveHandle();
    const id = assistantTurnId(opId);
    const status = input.status ?? "complete";
    const cardJson = input.card !== undefined && input.card !== null ? JSON.stringify(input.card) : null;
    const existing = readTurnByOp(handle.stateDb, opId, "assistant");
    // Cancelled calls fall back to canned text during shutdown; saving it would end the turn for good.
    if (this.leavingRepliesOpen && existing?.status === "streaming") return existing;
    let metaJson: string | null;
    if (input.meta !== undefined && input.meta !== null) {
      // Live thinking was only a checkpoint; the finished turn keeps what the caller says it is.
      metaJson = JSON.stringify(input.meta);
    } else {
      metaJson = null;
    }
    if (!existing) {
      return this.insertTurnRow(handle, {
        id,
        role: "assistant",
        text: input.text,
        target: input.target ?? null,
        cardJson,
        metaJson,
        createdAt: this.now(),
        status,
        opId,
        parentTurn: readTurnByOp(handle.stateDb, opId, "user")?.id ?? null,
      });
    }
    handle.stateDb.writer.run(
      "UPDATE chat_turns SET text = ?, card_json = ?, meta_json = ?, status = ?, updated_at = ? WHERE id = ?",
      [input.text, cardJson, metaJson, status, this.now(), id],
    );
    const updated = readTurnByOp(handle.stateDb, opId, "assistant");
    if (!updated) throw new Error(`Assistant turn ${id} disappeared while completing it.`);
    return updated;
  }

  /** Marks every row still `streaming` as `interrupted`: after a restart nothing is streaming any more. */
  markStreamingTurnsInterrupted(exceptOpIds: ReadonlySet<string> = new Set()): number {
    const handle = this.currentHandle();
    if (!handle) return 0;
    const rows = handle.stateDb.writer.all("SELECT id, op_id FROM chat_turns WHERE status = 'streaming'") as {
      id: string;
      op_id: string | null;
    }[];
    let count = 0;
    for (const row of rows) {
      if (row.op_id && exceptOpIds.has(row.op_id)) continue;
      handle.stateDb.writer.run("UPDATE chat_turns SET status = 'interrupted', updated_at = ? WHERE id = ?", [
        this.now(),
        row.id,
      ]);
      count += 1;
    }
    return count;
  }

  private insertTurnRow(
    handle: InternalProjectHandle,
    row: {
      readonly id: string;
      readonly role: "user" | "assistant";
      readonly text: string;
      readonly target: string | null;
      readonly workItemId?: string | null;
      readonly cardJson: string | null;
      readonly metaJson: string | null;
      readonly createdAt: number;
      readonly status: ChatTurnStatus;
      readonly opId: string | null;
      readonly parentTurn: string | null;
    },
  ): PersistedChatTurn {
    const effectiveWorkItemId =
      typeof row.workItemId === "string" && row.workItemId.trim().length > 0 ? row.workItemId.trim() : handle.workItemId;
    handle.stateDb.writer.transaction(() => {
      handle.stateDb.writer
        .prepare(
          `INSERT INTO chat_turns(id, work_item, role, target, text, card_json, meta_json, created_at,
                                  status, op_id, parent_turn, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run([
          row.id,
          effectiveWorkItemId,
          row.role,
          row.target,
          row.text,
          row.cardJson,
          row.metaJson,
          row.createdAt,
          row.status,
          row.opId,
          row.parentTurn,
          row.createdAt,
        ]);
    });
    const stored = readChatTurnById(handle.stateDb, row.id);
    if (!stored) throw new Error(`Chat turn ${row.id} was not stored.`);
    return stored;
  }

  activeProjectId(): string | null {
    this.assertOpen();
    return this.currentHandle()?.projectId ?? null;
  }

  listTurns(options: ListTurnsOptions = {}): PersistedChatTurn[] {
    const handle = this.requireActiveHandle();
    return readChatTurns(handle.stateDb, options);
  }

  setPhase(phase: ProjectPipelinePhase): ProjectPipelinePhase {
    if (!isProjectPipelinePhase(phase)) {
      throw new Error(`Invalid pipeline phase: ${String(phase)}`);
    }
    const handle = this.requireActiveHandle();
    handle.stateDb.setMeta(META_PIPELINE_PHASE, phase);
    syncProjectRuntimeState(handle.stateDb, phase);
    return phase;
  }

  getPhase(): ProjectPipelinePhase {
    const handle = this.requireActiveHandle();
    return readPhase(handle.stateDb);
  }

  saveActiveCard(card: ActiveQuestionCard | null): void {
    const handle = this.requireActiveHandle();
    handle.stateDb.setMeta(META_ACTIVE_CARD, JSON.stringify(card));
  }

  getActiveCard(): ActiveQuestionCard | null {
    const handle = this.requireActiveHandle();
    return readActiveCard(handle.stateDb);
  }

  /** Puts back answers an earlier version emptied, and drops the question that asked about them (N6). */
  private restoreAnswers(handle: InternalProjectHandle): void {
    try {
      const restored = restoreErasedAnswers(handle.discovery.repo, handle.stateDb);
      if (restored.length === 0) return;
      const card = readActiveCard(handle.stateDb) as Partial<QuestionCard> | null;
      if (card?.batchId?.startsWith("reopen-arch-") && card.questions?.every((item) => restored.includes(item.decisionId))) {
        handle.stateDb.setMeta(META_ACTIVE_CARD, JSON.stringify(null));
      }
    } catch {
      // A project must still open when its answers cannot be checked.
    }
  }

  /** Clear all persisted state, turns, decisions, plans, and telemetry for the active session, keeping workspace and keys. */
  resetActiveSession(): ActiveProjectRuntime {
    this.assertOpen();
    const handle = this.requireActiveHandle();
    const { projectId, workspaceDir, title, stateDbPath, ownsStateDb, ownsTelemetryDb } = handle;
    // "Clear session" is one press: what it clears is saved first, and the saved copies stay, so it can be brought back.
    if (ownsStateDb) {
      runBackupBefore({
        dbPath: stateDbPath,
        backupsDir: path.join(path.dirname(stateDbPath), "backups"),
        step: "clear",
        planDir: path.join(workspaceDir, ".ef-harness", "plans"),
      });
    }
    this.openHandles.delete(projectId);
    const wasForeground = this.activeHandle === handle;
    if (wasForeground) {
      this.activeHandle = null;
    }
    if (ownsTelemetryDb) {
      handle.telemetryDb.close();
    }
    if (ownsStateDb && !handle.stateDb.isClosed()) {
      handle.stateDb.close();
    }

    const projectDir = resolveProjectPaths(projectId, this.profileDir).projectDir;
    if (ownsStateDb) {
      for (const file of [
        stateDbPath,
        `${stateDbPath}-wal`,
        `${stateDbPath}-shm`,
        `${stateDbPath}.lock`,
        `${stateDbPath}.lock-journal`,
      ]) {
        fs.rmSync(file, { force: true, maxRetries: 8, retryDelay: 120 });
      }
      for (const dirName of ["drafts", "artifacts"]) {
        deleteOwnedFolder(path.join(projectDir, dirName), projectDir);
      }
    }
    if (ownsTelemetryDb) {
      const telemetryPath = ensureHarnessDataLayout({ root: this.profileDir }).projectTelemetryPath(projectId);
      for (const file of [telemetryPath, `${telemetryPath}-wal`, `${telemetryPath}-shm`]) {
        fs.rmSync(file, { force: true, maxRetries: 8, retryDelay: 120 });
      }
    }

    const broker = this.requireBroker();
    const next = this.openOrReuseHandle({
      projectId,
      workspaceDir,
      title,
      allowCreateWorkItem: true,
    });
    // Resetting a background project leaves the foreground where it is.
    if (wasForeground) this.markActive(next, broker);
    return this.snapshotOf(next);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.activeHandle = null;
    for (const handle of this.openHandles.values()) {
      if (handle.ownsTelemetryDb) {
        handle.telemetryDb.close();
      }
      if (handle.ownsStateDb && !handle.stateDb.isClosed()) {
        handle.stateDb.close();
      }
    }
    this.openHandles.clear();
    if (this.ownedBroker) {
      this.ownedBroker.close();
      this.ownedBroker = null;
    }
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("ProjectRuntimeManager is closed.");
  }

  private requireBroker(): GlobalBrokerDb {
    this.assertOpen();
    if (this.injectedBroker) return this.injectedBroker;
    if (!this.ownedBroker) {
      this.ownedBroker = GlobalBrokerDb.open({ root: this.profileDir, now: this.now });
    }
    return this.ownedBroker;
  }

  /**
   * The handle every "active project" call means: the project of the current scope when there is one (a call or
   * background run for that project), else the foreground project.
   */
  private currentHandle(): InternalProjectHandle | null {
    const scoped = scopedProjectId();
    if (scoped !== null) {
      const handle = this.openHandles.get(scoped);
      return handle && !handle.stateDb.isClosed() ? handle : null;
    }
    const active = this.activeHandle;
    return active && !active.stateDb.isClosed() ? active : null;
  }

  private requireActiveHandle(): InternalProjectHandle {
    this.assertOpen();
    const handle = this.currentHandle();
    if (!handle) {
      const scoped = scopedProjectId();
      throw new Error(scoped !== null ? `Project ${scoped} is not open.` : "No active project is open.");
    }
    return handle;
  }

  private markActive(handle: InternalProjectHandle, broker: GlobalBrokerDb): void {
    this.activeHandle = handle;
    broker.setSetting(SETTING_ACTIVE_PROJECT_ID, handle.projectId);
    broker.setSetting(SETTING_ACTIVE_WORKSPACE_DIR, handle.workspaceDir);
  }

  private snapshotOf(handle: InternalProjectHandle): ActiveProjectRuntime {
    return {
      projectId: handle.projectId,
      workItemId: handle.workItemId,
      title: handle.title,
      workspaceDir: handle.workspaceDir,
      stateDbPath: handle.stateDbPath,
      phase: readPhase(handle.stateDb),
      stateDb: handle.stateDb,
      telemetryDb: handle.telemetryDb,
      discovery: handle.discovery,
      drafts: handle.drafts,
      turns: readChatTurns(handle.stateDb),
      activeCard: readActiveCard(handle.stateDb),
    };
  }

  private newerProjectId: string | null = null;

  /** The last project refused because a newer EF wrote its data, for the restore offer. */
  newerDataProjectId(): string | null {
    return this.newerProjectId;
  }

  private openWritableStateDb(projectId: string): ProjectStateDb {
    const openOnce = (): ProjectStateDb => {
      try {
        return openProjectStateDb({
          projectId,
          rootDir: this.profileDir,
          appVersion: this.appVersion,
          now: this.now,
        });
      } catch (error) {
        if (error instanceof DatabaseVersionTooNewError) this.newerProjectId = projectId;
        throw error;
      }
    };
    let stateDb = openOnce();
    for (let attempt = 1; stateDb.mode === "readonly" && attempt <= 5; attempt += 1) {
      const owner = stateDb.getOwner();
      this.onLog?.("warn", "project.db_lock_retry", {
        projectId,
        attempt,
        ownerPid: owner?.pid ?? null,
        isReadOnly: true,
      });
      stateDb.close();
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
      stateDb = openOnce();
    }
    if (stateDb.mode === "readonly") {
      const owner = stateDb.getOwner();
      this.onLog?.("error", "project.db_opened_readonly", {
        projectId,
        stateDbPath: resolveProjectPaths(projectId, this.profileDir).databasePath,
        owner,
      });
    }
    return stateDb;
  }

  private openOrReuseHandle(input: {
    readonly projectId: string;
    readonly workspaceDir: string;
    readonly title: string | undefined;
    readonly requestedWorkItemId?: string | undefined;
    readonly allowCreateWorkItem: boolean;
  }): InternalProjectHandle {
    const cached = this.openHandles.get(input.projectId);
    if (cached && !cached.stateDb.isClosed()) {
      return cached;
    }

    const useInjected =
      this.injectedStateDb !== undefined &&
      !this.injectedStateDb.isClosed() &&
      this.injectedStateDb.projectId === input.projectId;
    const stateDb = useInjected ? this.injectedStateDb : this.openWritableStateDb(input.projectId);
    const ownsStateDb = !useInjected;

    const useInjectedTelemetry =
      this.injectedTelemetry !== undefined && (useInjected || input.projectId === "m1");
    const layout = ensureHarnessDataLayout({ root: this.profileDir });
    const telemetryDb = useInjectedTelemetry
      ? this.injectedTelemetry
      : TelemetryDb.open({ filePath: layout.projectTelemetryPath(input.projectId) });
    const ownsTelemetryDb = !useInjectedTelemetry;
    if (ownsTelemetryDb && telemetryDb) {
      try {
        repriceStaleDeepSeekReceipts(telemetryDb);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        process.stderr.write(`deepseek receipt reprice skipped: ${message}\n`);
      }
    }

    try {
      const draftsDir = path.join(this.profileDir, "projects", input.projectId, "drafts");
      const drafts = new FileDraftStore(draftsDir);
      const graph = new StateDbKnowledgeGraph(stateDb.writer);
      const discovery = new DiscoverySessionManager({
        graph,
        drafts,
        ...(this.discoveryModel !== undefined ? { model: this.discoveryModel } : {}),
        now: this.now,
      });

      const existingWorkItem = discovery.repo.listWorkItems().find((item) => item.kind === "project");
      let workItemId = existingWorkItem?.id ?? stateDb.getMeta(META_WORK_ITEM_ID) ?? undefined;
      const persistedTitle = stateDb.getMeta(META_PROJECT_TITLE);
      const title = persistedTitle ?? existingWorkItem?.title ?? input.title ?? "Untitled Project";

      if (!existingWorkItem) {
        if (!input.allowCreateWorkItem) {
          throw new Error(`Project ${input.projectId} has no initialized discovery work item.`);
        }
        workItemId = input.requestedWorkItemId?.trim() || workItemId || DEFAULT_WORK_ITEM_ID;
        discovery.startProject({ workItemId, title });
      }
      if (!workItemId) {
        throw new Error(`Project ${input.projectId} is missing a work item id.`);
      }

      const persistedWorkspace = stateDb.getMeta(META_WORKSPACE_DIR);
      const workspaceDir = persistedWorkspace ?? input.workspaceDir;

      if (persistedWorkspace !== workspaceDir) {
        stateDb.setMeta(META_WORKSPACE_DIR, workspaceDir);
      }
      if (persistedTitle !== title) {
        stateDb.setMeta(META_PROJECT_TITLE, title);
      }
      if (stateDb.getMeta(META_WORK_ITEM_ID) !== workItemId) {
        stateDb.setMeta(META_WORK_ITEM_ID, workItemId);
      }
      if (stateDb.getMeta(META_PIPELINE_PHASE) === null) {
        stateDb.setMeta(META_PIPELINE_PHASE, "discovering");
      }

      const handle: InternalProjectHandle = {
        projectId: input.projectId,
        workItemId,
        title,
        workspaceDir,
        stateDbPath: stateDb.databasePath,
        stateDb,
        ownsStateDb,
        telemetryDb,
        ownsTelemetryDb,
        discovery,
        drafts,
      };
      this.openHandles.set(input.projectId, handle);
      protectFolder(workspaceDir);
      this.restoreAnswers(handle);
      settleInterruptedBuild(handle.stateDb);
      return handle;
    } catch (error) {
      if (ownsTelemetryDb) {
        telemetryDb.close();
      }
      if (ownsStateDb && !stateDb.isClosed()) {
        stateDb.close();
      }
      throw error;
    }
  }
}

/** Windows cannot start a program in a folder path near 260 characters, and Git adds its own files under the project. */
export const MAX_WINDOWS_PROJECT_PATH = 220;

function validateWorkspaceInput(workspaceDir: string): string {
  if (typeof workspaceDir !== "string" || workspaceDir.trim().length === 0) {
    throw new Error("Project workspace directory must not be empty.");
  }
  if (isNetworkAddress(workspaceDir)) throw new Error(NETWORK_ADDRESS_REFUSED);
  const resolved = path.resolve(workspaceDir);
  if (process.platform === "win32" && resolved.length > MAX_WINDOWS_PROJECT_PATH) {
    throw new Error(
      `That folder's path is too long for Windows (${String(resolved.length)} characters). Move the project to a shorter path, for example C:\\Projects, and open it there.`,
    );
  }
  return resolved;
}

function validateTitle(title: string): string {
  const trimmed = typeof title === "string" ? title.trim() : "";
  if (trimmed.length === 0) {
    throw new Error("Project title must not be empty.");
  }
  return trimmed;
}

function ensureDirectory(dirPath: string): void {
  if (fs.existsSync(dirPath)) {
    if (!fs.statSync(dirPath).isDirectory()) {
      throw new Error(`Workspace path exists and is not a directory: ${dirPath}`);
    }
    return;
  }
  fs.mkdirSync(dirPath, { recursive: true });
}

function deriveProjectId(workspaceDir: string): string {
  const canonical = canonicalProjectPath(workspaceDir);
  const digest = crypto.createHash("sha256").update(canonical).digest("hex").slice(0, 16);
  return `proj-${digest}`;
}

/**
 * A project just opened has no build running in this EF (N8, N9): "building" becomes "paused", which offers Resume,
 * and pause holds left from before are removed so the next build can run those tasks.
 */
function settleInterruptedBuild(stateDb: ProjectStateDb): void {
  releasePauseHolds(stateDb);
  const phase = readPhase(stateDb);
  if (phase !== "building" && phase !== "verifying") return;
  stateDb.setMeta(META_PIPELINE_PHASE, "paused");
  syncProjectRuntimeState(stateDb, "paused");
}

function readPhase(stateDb: ProjectStateDb): ProjectPipelinePhase {
  const raw = stateDb.getMeta(META_PIPELINE_PHASE);
  if (isProjectPipelinePhase(raw)) return raw;
  return "discovering";
}

function syncProjectRuntimeState(stateDb: ProjectStateDb, phase: ProjectPipelinePhase): void {
  const row = stateDb.getProjectRuntime();
  if (phase === "paused") {
    stateDb.writer.run(
      "UPDATE project_runtime SET paused = 1, updated_rev = ? WHERE id = 1",
      [row.updatedRev + 1],
    );
    return;
  }
  const targetState = PHASE_TO_PROJECT_STATE[phase];
  stateDb.writer.run(
    "UPDATE project_runtime SET state = ?, paused = 0, updated_rev = ? WHERE id = 1",
    [targetState, row.updatedRev + 1],
  );
}

function readActiveCard(stateDb: ProjectStateDb): ActiveQuestionCard | null {
  const raw = stateDb.getMeta(META_ACTIVE_CARD);
  if (raw === null || raw.trim().length === 0 || raw === "null") return null;
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  return parsed as ActiveQuestionCard;
}

function countChatTurns(stateDb: ProjectStateDb): number {
  const row = stateDb.writer.get("SELECT count(*) AS count FROM chat_turns");
  if (!row || typeof row !== "object") return 0;
  return readInt(row as Record<string, unknown>, "count");
}

function readChatTurns(stateDb: ProjectStateDb, options: ListTurnsOptions = {}): PersistedChatTurn[] {
  const clauses: string[] = [];
  const params: SqlValue[] = [];
  if (options.afterSeq !== undefined) {
    clauses.push("seq > ?");
    params.push(options.afterSeq);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const limit = options.limit !== undefined ? `LIMIT ${Math.max(0, Math.trunc(options.limit))}` : "";
  const sql = `SELECT ${CHAT_TURN_COLUMNS}
                 FROM chat_turns
                 ${where}
                 ORDER BY seq ASC
                 ${limit}`;
  return stateDb.writer.all(sql, params).map((raw) => mapChatTurn(asRow(raw)));
}

const CHAT_TURN_COLUMNS =
  "seq, id, work_item, role, target, text, card_json, meta_json, created_at, status, op_id, parent_turn, updated_at";

export function userTurnId(opId: string): string {
  return `user-${opId}`;
}

export function assistantTurnId(opId: string): string {
  return `assistant-${opId}`;
}

function readChatTurnById(stateDb: ProjectStateDb, id: string): PersistedChatTurn | null {
  const raw = stateDb.writer.get(`SELECT ${CHAT_TURN_COLUMNS} FROM chat_turns WHERE id = ?`, [id]);
  return raw ? mapChatTurn(asRow(raw)) : null;
}

function readTurnByOp(stateDb: ProjectStateDb, opId: string, role: "user" | "assistant"): PersistedChatTurn | null {
  const raw = stateDb.writer.get(`SELECT ${CHAT_TURN_COLUMNS} FROM chat_turns WHERE op_id = ? AND role = ?`, [
    opId,
    role,
  ]);
  return raw ? mapChatTurn(asRow(raw)) : null;
}

function mapChatTurn(row: Record<string, unknown>): PersistedChatTurn {
  const role = readText(row, "role");
  if (role !== "user" && role !== "assistant") {
    throw new Error(`Unexpected chat turn role: ${role}`);
  }
  const cardRaw = readOptionalText(row, "card_json");
  const metaRaw = readOptionalText(row, "meta_json");
  return {
    seq: readInt(row, "seq"),
    id: readText(row, "id"),
    workItemId: readText(row, "work_item"),
    role,
    target: readOptionalText(row, "target"),
    text: readText(row, "text"),
    card: cardRaw ? (JSON.parse(cardRaw) as ActiveQuestionCard) : null,
    meta: metaRaw ? (JSON.parse(metaRaw) as Record<string, unknown>) : null,
    createdAt: readInt(row, "created_at"),
    status: readTurnStatus(row),
    opId: readOptionalText(row, "op_id"),
    parentTurn: readOptionalText(row, "parent_turn"),
    updatedAt: row.updated_at === null || row.updated_at === undefined ? null : readInt(row, "updated_at"),
  };
}

function readTurnStatus(row: Record<string, unknown>): ChatTurnStatus {
  const raw = row.status;
  return raw === "streaming" || raw === "interrupted" ? raw : "complete";
}

type GraphChangeOrigin = Parameters<KnowledgeGraphRepo["insertChangeSet"]>[0]["origin"];
type GraphNodeInsert = Parameters<KnowledgeGraphRepo["insertNode"]>[0];
type GraphNodeUpdate = Parameters<KnowledgeGraphRepo["updateNode"]>[0];
type GraphStoredNode = NonNullable<ReturnType<KnowledgeGraphRepo["getNode"]>>;
type GraphWorkItemRow = Parameters<KnowledgeGraphRepo["insertWorkItem"]>[0];
type GraphScopeRow = Parameters<KnowledgeGraphRepo["insertScope"]>[0];
type GraphScopeCriterionRow = Parameters<KnowledgeGraphRepo["insertScopeCriterion"]>[0];
type GraphBatchRow = Parameters<KnowledgeGraphRepo["insertBatch"]>[0];
type GraphBatchStatus = GraphBatchRow["status"];
type GraphTurnRow = Parameters<KnowledgeGraphRepo["insertTurn"]>[0];
type GraphOperationRow = Parameters<KnowledgeGraphRepo["insertOperation"]>[0];
type GraphCountableTable = Parameters<KnowledgeGraphRepo["countRows"]>[0];

export class StateDbKnowledgeGraph implements KnowledgeGraphRepo {
  constructor(private readonly conn: SqliteConnection) {}

  transaction<T>(work: () => T): T {
    if (this.conn.inImmediateTransaction || this.conn.inTransaction) {
      return work();
    }
    return this.conn.transaction(work);
  }

  close(): void {
    // Lifecycle is owned by ProjectRuntimeManager / ProjectStateDb.
  }

  insertChangeSet(input: {
    id: string;
    origin: GraphChangeOrigin;
    author: string;
    summary: string;
    createdAt: number;
  }): number {
    this.conn.run(
      `INSERT INTO change_sets(id, rev, origin, author, created_at, summary)
       VALUES (?, (SELECT COALESCE(MAX(rev), 0) + 1 FROM change_sets), ?, ?, ?, ?)`,
      [input.id, input.origin, input.author, input.createdAt, input.summary],
    );
    const row = asRow(this.conn.get("SELECT rev FROM change_sets WHERE id = ?", [input.id]));
    const rev = readInt(row, "rev");
    this.conn.run(
      "INSERT INTO meta(key, value) VALUES ('last_rev', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      [String(rev)],
    );
    return rev;
  }

  insertNode(input: GraphNodeInsert): void {
    const fields = normalizeNodeFields(input.kind, input.fields);
    const fieldsJson = JSON.stringify(fields);
    const title = input.title.normalize("NFC");
    const text = input.text.normalize("NFC");
    const hash = localContentHash({ kind: input.kind, title, text, fields });
    this.conn.run(
      `INSERT INTO nodes(id, kind, version, content_hash, title, text, fields, change_set, created_rev, updated_rev)
       VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`,
      [input.id, input.kind, hash, title, text, fieldsJson, input.changeSetId, input.rev, input.rev],
    );
  }

  updateNode(input: GraphNodeUpdate): void {
    const current = this.getNode(input.id);
    if (!current) throw new Error(`node ${input.id} does not exist`);
    if (current.version !== input.expectedVersion) {
      throw new Error(`node ${input.id} version is ${current.version}, expected ${input.expectedVersion}`);
    }
    const fields = normalizeNodeFields(current.kind, input.fields);
    const fieldsJson = JSON.stringify(fields);
    const title = input.title.normalize("NFC");
    const text = input.text.normalize("NFC");
    const hash = localContentHash({ kind: current.kind, title, text, fields });
    this.conn.run(
      `UPDATE nodes
          SET version = ?, content_hash = ?, title = ?, text = ?, fields = ?, change_set = ?, updated_rev = ?
        WHERE id = ?`,
      [current.version + 1, hash, title, text, fieldsJson, input.changeSetId, input.rev, input.id],
    );
  }

  getNode(id: string): GraphStoredNode | null {
    const row = this.conn.get(
      `SELECT id, kind, version, title, text, fields, change_set, created_rev, updated_rev
         FROM nodes WHERE id = ?`,
      [id],
    );
    return row ? mapStoredNode(asRow(row)) : null;
  }

  findDecisionByCriterion(workItemId: string, criterionId: string): GraphStoredNode | null {
    const row = this.conn.get(
      `SELECT n.id, n.kind, n.version, n.title, n.text, n.fields, n.change_set, n.created_rev, n.updated_rev
         FROM nodes n
         JOIN scope_criteria sc ON sc.decision = n.id
        WHERE sc.work_item = ?
          AND n.kind = 'decision'
          AND n.status = 'active'
          AND n.fields ->> '$.criterion' = ?
        ORDER BY sc.scope_rev DESC
        LIMIT 1`,
      [workItemId, criterionId],
    );
    return row ? mapStoredNode(asRow(row)) : null;
  }

  findDecisionByQuestionId(questionId: string): GraphStoredNode | null {
    const row = this.conn.get(
      `SELECT id, kind, version, title, text, fields, change_set, created_rev, updated_rev
         FROM nodes
        WHERE kind = 'decision'
          AND status = 'active'
          AND fields ->> '$.question_id' = ?
        LIMIT 1`,
      [questionId],
    );
    return row ? mapStoredNode(asRow(row)) : null;
  }

  listDecisions(): GraphStoredNode[] {
    return this.conn
      .all(
        // Spec expansion materialises matrix *axis* nodes (`role.owner`, `entity.primaryrecord`, ...)
        // with kind `decision` but no criterion. They are architecture inputs, not interview
        // decisions, and discovery's decision parsing requires `fields.criterion`.
        `SELECT id, kind, version, title, text, fields, change_set, created_rev, updated_rev
           FROM nodes
          WHERE kind = 'decision'
            AND status = 'active'
            AND (fields ->> '$.criterion') IS NOT NULL
          ORDER BY id`,
      )
      .map((row) => mapStoredNode(asRow(row)));
  }

  insertWorkItem(row: GraphWorkItemRow): void {
    this.conn.run(
      "INSERT INTO work_items(id, kind, title, status, created_at) VALUES (?, ?, ?, ?, ?)",
      [row.id, row.kind, row.title, row.status, row.createdAt],
    );
  }

  listWorkItems(): GraphWorkItemRow[] {
    return this.conn
      .all("SELECT id, kind, title, status, created_at FROM work_items ORDER BY created_at, id")
      .map((row) => mapWorkItem(asRow(row)));
  }

  getWorkItem(id: string): GraphWorkItemRow | null {
    const row = this.conn.get(
      "SELECT id, kind, title, status, created_at FROM work_items WHERE id = ?",
      [id],
    );
    return row ? mapWorkItem(asRow(row)) : null;
  }

  insertScope(row: GraphScopeRow): void {
    this.conn.run(
      "INSERT INTO discovery_scopes(work_item, scope_rev, created_rev, reason) VALUES (?, ?, ?, ?)",
      [row.workItemId, row.scopeRev, row.createdRev, row.reason],
    );
  }

  listScopes(workItemId: string): GraphScopeRow[] {
    return this.conn
      .all(
        `SELECT work_item, scope_rev, created_rev, reason
           FROM discovery_scopes WHERE work_item = ? ORDER BY scope_rev`,
        [workItemId],
      )
      .map((row) => mapScope(asRow(row)));
  }

  insertScopeCriterion(row: GraphScopeCriterionRow): void {
    this.conn.run(
      `INSERT INTO scope_criteria(work_item, scope_rev, decision, needed_for_planning, critical)
       VALUES (?, ?, ?, ?, ?)`,
      [
        row.workItemId,
        row.scopeRev,
        row.decisionId,
        row.neededForPlanning ? 1 : 0,
        row.critical ? 1 : 0,
      ],
    );
  }

  listScopeCriteria(workItemId: string, scopeRev: number): GraphScopeCriterionRow[] {
    return this.conn
      .all(
        `SELECT work_item, scope_rev, decision, needed_for_planning, critical
           FROM scope_criteria
          WHERE work_item = ? AND scope_rev = ?
          ORDER BY decision`,
        [workItemId, scopeRev],
      )
      .map((row) => mapCriterion(asRow(row)));
  }

  insertBatch(row: GraphBatchRow): void {
    this.conn.run(
      `INSERT INTO discovery_batches(id, work_item, scope_rev, status, questions, cursor, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        row.id,
        row.workItemId,
        row.scopeRev,
        row.status,
        JSON.stringify(row.questionIds),
        row.cursor,
        row.createdAt,
      ],
    );
  }

  getBatch(id: string): GraphBatchRow | null {
    const row = this.conn.get(
      `SELECT id, work_item, scope_rev, status, questions, cursor, created_at
         FROM discovery_batches WHERE id = ?`,
      [id],
    );
    return row ? mapBatch(asRow(row)) : null;
  }

  getOpenBatch(workItemId: string): GraphBatchRow | null {
    const row = this.conn.get(
      `SELECT id, work_item, scope_rev, status, questions, cursor, created_at
         FROM discovery_batches
        WHERE work_item = ? AND status = 'open'
        ORDER BY created_at DESC, id DESC
        LIMIT 1`,
      [workItemId],
    );
    return row ? mapBatch(asRow(row)) : null;
  }

  updateBatch(id: string, patch: { cursor?: number; status?: GraphBatchStatus }): void {
    const current = this.getBatch(id);
    if (!current) throw new Error(`batch ${id} does not exist`);
    this.conn.run("UPDATE discovery_batches SET cursor = ?, status = ? WHERE id = ?", [
      patch.cursor ?? current.cursor,
      patch.status ?? current.status,
      id,
    ]);
  }

  insertTurn(row: GraphTurnRow): void {
    this.conn.run(
      "INSERT INTO turns(id, author, target, text, created_at, thread_id) VALUES (?, ?, ?, ?, ?, ?)",
      [row.id, row.author, row.target, row.text, row.createdAt, row.threadId ?? null],
    );
  }

  claimLegacyTurns(threadId: string): number {
    const claim = claimLegacyTurnsStatement(threadId);
    return Number(this.conn.run(claim.sql, claim.params).changes);
  }

  listTurns(options?: Parameters<KnowledgeGraphRepo["listTurns"]>[0]): GraphTurnRow[] {
    const scope = turnThreadScope(options);
    return this.conn
      .all(`SELECT id, author, target, text, created_at, thread_id FROM turns${scope.where} ORDER BY created_at, id`, scope.params)
      .map((row) => mapDiscoveryTurn(asRow(row)));
  }

  getTurn(id: string): GraphTurnRow | null {
    const row = this.conn.get("SELECT id, author, target, text, created_at, thread_id FROM turns WHERE id = ?", [
      id,
    ]);
    return row ? mapDiscoveryTurn(asRow(row)) : null;
  }

  countTurns(): number {
    return this.countRows("turns");
  }

  getOperation(opId: string): GraphOperationRow | null {
    const row = this.conn.get(
      "SELECT op_id, kind, request_hash, result, committed_rev, created_at FROM operations WHERE op_id = ?",
      [opId],
    );
    return row ? mapOperation(asRow(row)) : null;
  }

  insertOperation(row: GraphOperationRow): void {
    this.conn.run(
      `INSERT INTO operations(op_id, kind, request_hash, result, committed_rev, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [row.opId, row.kind, row.requestHash, row.resultJson, row.committedRev, row.createdAt],
    );
  }

  countRows(table: GraphCountableTable): number {
    if (!COUNTABLE_TABLES.has(table)) throw new Error(`refusing to count ${table}`);
    const row = asRow(this.conn.get(`SELECT count(*) AS c FROM ${table}`));
    return readInt(row, "c");
  }
}

function normalizeNodeFields(
  kind: string,
  fields: DecisionFields | Record<string, unknown>,
): Record<string, unknown> {
  if (kind === "decision") {
    const parsed = fields as DecisionFields;
    assertDecisionFields(parsed);
    return decisionFieldsJson(parsed);
  }
  return fields as Record<string, unknown>;
}

function asRow(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("expected a SQL row");
  }
  return value as Record<string, unknown>;
}

function readText(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  if (typeof value !== "string") throw new Error(`column ${key} is not text`);
  return value;
}

function readOptionalText(row: Record<string, unknown>, key: string): string | null {
  const value = row[key];
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw new Error(`column ${key} is not text`);
  return value;
}

function readInt(row: Record<string, unknown>, key: string): number {
  const value = row[key];
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  throw new Error(`column ${key} is not an integer`);
}

function mapStoredNode(row: Record<string, unknown>): GraphStoredNode {
  return {
    id: readText(row, "id"),
    kind: readText(row, "kind"),
    version: readInt(row, "version"),
    title: readText(row, "title"),
    text: readText(row, "text"),
    fieldsJson: readText(row, "fields"),
    changeSetId: readText(row, "change_set"),
    createdRev: readInt(row, "created_rev"),
    updatedRev: readInt(row, "updated_rev"),
  };
}

function mapWorkItem(row: Record<string, unknown>): GraphWorkItemRow {
  return {
    id: readText(row, "id"),
    kind: readText(row, "kind") as GraphWorkItemRow["kind"],
    title: readText(row, "title"),
    status: readText(row, "status") as GraphWorkItemRow["status"],
    createdAt: readInt(row, "created_at"),
  };
}

function mapScope(row: Record<string, unknown>): GraphScopeRow {
  return {
    workItemId: readText(row, "work_item"),
    scopeRev: readInt(row, "scope_rev"),
    createdRev: readInt(row, "created_rev"),
    reason: readText(row, "reason"),
  };
}

function mapCriterion(row: Record<string, unknown>): GraphScopeCriterionRow {
  return {
    workItemId: readText(row, "work_item"),
    scopeRev: readInt(row, "scope_rev"),
    decisionId: readText(row, "decision"),
    neededForPlanning: readInt(row, "needed_for_planning") === 1,
    critical: readInt(row, "critical") === 1,
  };
}

function mapBatch(row: Record<string, unknown>): GraphBatchRow {
  const parsed = JSON.parse(readText(row, "questions")) as unknown;
  if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== "string")) {
    throw new Error("discovery_batches.questions must be a JSON array of decision ids");
  }
  return {
    id: readText(row, "id"),
    workItemId: readText(row, "work_item"),
    scopeRev: readInt(row, "scope_rev"),
    status: readText(row, "status") as GraphBatchStatus,
    questionIds: parsed as string[],
    cursor: readInt(row, "cursor"),
    createdAt: readInt(row, "created_at"),
  };
}

function mapDiscoveryTurn(row: Record<string, unknown>): GraphTurnRow {
  const author = readText(row, "author");
  if (author !== "developer" && author !== "harness") {
    throw new Error(`unexpected turn author ${author}`);
  }
  return {
    id: readText(row, "id"),
    author,
    target: readOptionalText(row, "target"),
    text: readText(row, "text"),
    createdAt: readInt(row, "created_at"),
    threadId: readOptionalText(row, "thread_id"),
  };
}

function mapOperation(row: Record<string, unknown>): GraphOperationRow {
  const committed = row.committed_rev;
  return {
    opId: readText(row, "op_id"),
    kind: readText(row, "kind"),
    requestHash: readText(row, "request_hash"),
    resultJson: readText(row, "result"),
    committedRev:
      committed === null || committed === undefined
        ? null
        : typeof committed === "bigint"
          ? Number(committed)
          : typeof committed === "number"
            ? committed
            : null,
    createdAt: readInt(row, "created_at"),
  };
}
