import { answerQuestion, formatQuestions, ownerQuestions } from "../pipeline/owner-answers.js";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ProjectStateDb, SqlValue } from "@ef-harness/db";
import type {
  BuildResumeParams,
  SteeringHoldSummary,
  SteeringRouteSummary,
  SteeringSnapshotSection,
  WelcomeBackSnapshotSection,
} from "@ef-harness/shared-contracts";
import {
  reentry,
  router as steeringRouter,
} from "@ef-harness/steering";
import { leaveOutTask } from "../execution/held-tasks.js";
import { planAddedFeature } from "./plan-added-feature.js";
import { classifyByWords, classifyMessage, DEFAULT_QUESTION, type Classification } from "../chat/classify-message.js";
import type { BuildCoordinator } from "../execution/build-coordinator.js";
import { WELCOME_RUN_META } from "../rpc/offer-claims.js";
import type { ModelGateway } from "../models/model-gateway.js";
import type { ActiveProjectRuntime, ProjectRuntimeManager } from "../project/project-runtime.js";

const META_WELCOME_BACK = "welcome_back_gate_state";
const META_STEERING_ROUTES = "steering_recent_routes";
/** The last message EF had to ask about, so the answer to the question is read with it. */
const META_UNCLEAR = "steering_unclear_message";

/** The person's own messages and settled answers before this message, the newest last. */
function saidBefore(stateDb: ProjectStateDb, now: string): string[] {
  const rows = stateDb.writer.all(
    `SELECT text FROM chat_turns WHERE role = 'user'
     UNION ALL SELECT text FROM nodes WHERE kind = 'decision' AND status = 'active' AND json_extract(fields, '$.basis') = 'explicit' AND json_extract(fields, '$.criterion') IS NOT NULL`,
  ) as readonly { readonly text?: unknown }[];
  return [...new Set(rows.map((row) => String(row.text ?? "").trim()).filter((text) => text !== "" && text !== now))];
}
/** More tasks than this matched by shared words alone is a guess: EF asks which one instead. */
const MAX_WORD_MATCHES = 3;
/** States in which a task has not been started, so it can still be changed or held back. */
const BUILT: readonly string[] = ["ACCEPTED", "MERGED_TO_FEATURE"];
const NOT_STARTED: readonly string[] = ["READY", "PLANNED", "PENDING", "BLOCKED"];

export interface SteeringEvent {
  readonly type:
    | "steering.routed"
    | "steering.paused"
    | "steering.stopped"
    | "steering.scope_updated"
    | "steering.welcome_back";
  readonly payload: Record<string, unknown>;
}

export interface SteeringChatResult {
  readonly routed: true;
  readonly messageId: string;
  readonly msgSeq: number;
  readonly fastPath: boolean;
  readonly status: string;
  readonly intents: readonly string[];
  readonly targetIds: readonly string[];
  readonly reply: string;
  readonly paused: boolean;
  readonly stopped: boolean;
  readonly turnId?: string;
}

export interface SteeringHandlerOptions {
  readonly projectRuntime: ProjectRuntimeManager;
  readonly modelGateway: ModelGateway;
  readonly buildCoordinator: BuildCoordinator;
  readonly now?: () => number;
  readonly onEvents?: (events: readonly SteeringEvent[]) => void;
}

function sqlAll(db: ProjectStateDb, sql: string, params: readonly SqlValue[] = []): Array<Record<string, unknown>> {
  return db.writer.prepare(sql).all(params) as Array<Record<string, unknown>>;
}

function sqlGet(db: ProjectStateDb, sql: string, params: readonly SqlValue[] = []): Record<string, unknown> | undefined {
  return db.writer.prepare(sql).get(params) as Record<string, unknown> | undefined;
}

function sqlRun(db: ProjectStateDb, sql: string, params: readonly SqlValue[] = []): void {
  db.writer.prepare(sql).run(params);
}

export interface SteeringPreviewTask {
  readonly taskId: string;
  readonly featureId: string;
  readonly title: string;
}

/** One clause as the router would dispatch it: the fast path's clause, or the model's clause for a miss. */
interface PreviewClause {
  readonly text: string;
  readonly intent: string;
  readonly control: "pause" | "stop" | null;
  readonly targetIds: readonly string[];
}

/** What a steering message would do, computed without applying it. It mirrors what `handleChatMessage` applies. */
export interface SteeringPreview {
  readonly intents: readonly { readonly text: string; readonly intent: string }[];
  /** A pause or stop of the whole build, when the message asks for one. */
  readonly control: "pause" | "stop" | null;
  /** Tasks that would be held at a safe boundary, and the feature that owns each. */
  readonly affectedTasks: readonly { readonly taskId: string; readonly featureId: string }[];
  /** Tasks that keep running. Empty when the whole build pauses or stops. */
  readonly unaffectedTasks: readonly string[];
}

/**
 * The tasks a change or undo clause names: explicit ids first, then the pinned target, then any id, feature or title word
 * that appears in the message. Shared by the apply path and the preview, so both name the same tasks.
 */
function resolveSteeringTargets(
  tasks: readonly SteeringPreviewTask[],
  clauseTargets: readonly string[],
  target: string | undefined,
  text: string,
): string[] {
  const explicit = clauseTargets.filter((t) => tasks.some((task) => task.taskId === t));
  if (explicit.length > 0) return explicit;
  if (target && tasks.some((task) => task.taskId === target)) return [target];
  const lower = text.toLowerCase();
  return tasks
    .filter((task) => {
      const idMatch = lower.includes(task.taskId.toLowerCase());
      const featureMatch = lower.includes(task.featureId.toLowerCase());
      const titleTokens = task.title
        .toLowerCase()
        .split(/\s+/)
        .filter((tok) => tok.length >= 4);
      const titleMatch = titleTokens.some((tok) => lower.includes(tok));
      return idMatch || featureMatch || titleMatch;
    })
    .map((task) => task.taskId);
}

const REQUEST_WORDS = new Set("the and for with that this from request feature about forget undo take taken back out remove drop cancel never mind please add added make want not need".split(" "));

/** The one task whose title shares the most words with the message; none when two fit equally well. */
function sharesWords(tasks: readonly SteeringPreviewTask[], text: string): string[] {
  const wordsOf = (value: string): string[] => (value.toLowerCase().match(/\p{L}{3,}/gu) ?? []).filter((word) => !REQUEST_WORDS.has(word));
  const asked = new Set(wordsOf(text));
  const scored = tasks.map((task) => ({ id: task.taskId, score: new Set(wordsOf(task.title).filter((word) => asked.has(word))).size })).sort((a, b) => b.score - a.score);
  return scored[0] && scored[0].score > 0 && scored[0].score !== scored[1]?.score ? [scored[0].id] : [];
}

const INTENT_OF = {
  change: "edit_existing",
  add: "add_new_feature",
  undo: "undo_feature",
  control: "stop_control",
  question: "read_only_query",
  answer: "answer_question",
  talk: "read_only_query",
  unclear: "answer_question",
} as const;

function routerIntentOf(kind: Classification["kind"]): "change" | "new_feature" | "remove" | "control" | "question" {
  if (kind === "change") return "change";
  if (kind === "add") return "new_feature";
  if (kind === "undo") return "remove";
  return kind === "control" ? "control" : "question";
}

/** The tasks a sorted message is about: the model's, else the pinned one, else (only without a model) shared words. */
function targetsOf(
  tasks: readonly SteeringPreviewTask[],
  sorted: Classification,
  target: string | undefined,
  text: string,
): string[] {
  if (sorted.byWords) return resolveSteeringTargets(tasks, sorted.targets, target, text);
  if (sorted.targets.length > 0) return [...sorted.targets];
  return target && tasks.some((task) => task.taskId === target) ? [target] : [];
}

/**
 * Coordinates mid-build chat steering via `@ef-harness/steering` and enforces
 * cold-open reconciliation behind `NoRunUntilResumeGate` until explicit `build.resume`.
 */
export class SteeringHandler {
  private readonly now: () => number;
  private readonly gateByProject = new Map<string, reentry.NoRunUntilResumeGate>();
  private readonly welcomeByProject = new Map<string, WelcomeBackSnapshotSection>();
  private readonly pausedBySteering = new Map<string, boolean>();
  private readonly stoppedBySteering = new Map<string, boolean>();
  /** The last sorted message per project, so Apply does what its preview said without a second model call. */
  private readonly classified = new Map<string, { readonly text: string; readonly result: Classification }>();

  constructor(private readonly opts: SteeringHandlerOptions) {
    this.now = opts.now ?? (() => Date.now());
  }

  /**
   * Reconciles a reopened project on open. If the project has active or interrupted
   * build work, engages `NoRunUntilResumeGate` in `REENTRY_AWAITING_RESUME` and
   * produces the reconciled welcome-back summary without dispatching workers.
   */
  reconcileOnOpen(runtime: ActiveProjectRuntime): WelcomeBackSnapshotSection {
    const gate = new reentry.NoRunUntilResumeGate();
    const snapshot = this.inspectReentryState(runtime);

    const hasInterruptedOrActive =
      snapshot.interruptedTaskIds.length > 0 ||
      runtime.phase === "building" ||
      runtime.phase === "verifying" ||
      runtime.phase === "paused";

    if (!hasInterruptedOrActive) {
      gate.open({
        reopen: "first_open",
        untouchedNewIdleProject: true,
        buildWasInProgress: false,
        sleepMinutes: null,
        repoChanged: false,
        networkChanged: false,
        offline: false,
        forceHold: false,
      });
      this.gateByProject.set(runtime.projectId, gate);
      const cleanModel: WelcomeBackSnapshotSection = {
        showWelcome: false,
        blockedUntilResume: false,
        gatePhase: gate.phase,
        projectName: runtime.title,
        lastActiveLabel: "just now",
        whereWeLeftOff: [],
        whatChanged: [],
        readyLines: [],
        folderMissing: !fs.existsSync(runtime.workspaceDir),
        interruptedTaskIds: [],
        activeBuildWork: false,
        resumedAt: null,
      };
      this.welcomeByProject.set(runtime.projectId, cleanModel);
      this.saveWelcomeBack(runtime.stateDb, cleanModel);
      return cleanModel;
    }

    gate.open({
      reopen: "app_restart",
      untouchedNewIdleProject: false,
      buildWasInProgress: true,
      sleepMinutes: null,
      repoChanged: false,
      networkChanged: false,
      offline: false,
      forceHold: true,
    });
    gate.markReconciliationFinished();
    gate.grantResumeClearance();
    this.gateByProject.set(runtime.projectId, gate);

    const coldInput: reentry.ColdOpenInput = {
      reopen: "app_restart",
      nowIso: new Date(this.now()).toISOString(),
      buildWasInProgress: true,
      sleepMinutes: null,
      offline: false,
      repoChanged: false,
      networkChanged: false,
      forceHold: true,
      lastActiveLabel: "just now",
      gate,
      ledger: reentry.createSpendLedger(),
      snapshot: snapshot.stateDbSnapshot,
    };

    const ports = reentry.createReconcilePorts(snapshot.stateDbSnapshot, {
      questions: {
        listOpen: () => [...snapshot.stateDbSnapshot.questions],
      },
      views: {
        scan: () => [],
      },
    });
    const reconciler = new reentry.ColdOpenReconciler(ports);
    const report = reconciler.reconcile(coldInput);
    const model = reentry.toWelcomeBackModel(report, coldInput);

    const persisted: WelcomeBackSnapshotSection = {
      showWelcome: true,
      blockedUntilResume: model.blockedUntilResume,
      gatePhase: model.gatePhase,
      projectName: model.projectName,
      lastActiveLabel: model.lastActiveLabel,
      whereWeLeftOff:
        model.whereWeLeftOff.length > 0
          ? [...model.whereWeLeftOff]
          : [`${snapshot.interruptedTaskIds.length} active/interrupted task(s) awaiting Resume.`],
      whatChanged: [...model.whatChanged],
      readyLines: [...model.readyLines],
      folderMissing: model.folderMissing,
      interruptedTaskIds: [...snapshot.interruptedTaskIds],
      activeBuildWork: true,
      resumedAt: null,
    };

    this.welcomeByProject.set(runtime.projectId, persisted);
    this.saveWelcomeBack(runtime.stateDb, persisted);
    // A new blocked episode is a new welcome-back run: the offered flags of earlier runs no longer apply (MUST 6).
    if (persisted.blockedUntilResume) runtime.stateDb.setMeta(WELCOME_RUN_META, crypto.randomUUID());
    this.emit([{ type: "steering.welcome_back", payload: { projectId: runtime.projectId, ...persisted } }]);
    return persisted;
  }

  assertCanStartBuild(runtime: ActiveProjectRuntime): void {
    const gate = this.ensureGate(runtime);
    gate.assertCan("start_worker");
  }

  async resumeBuild(
    runtime: ActiveProjectRuntime,
    params: BuildResumeParams,
    /** Starts the build in the background; without it, this waits for the whole build to end. */
    start?: () => Promise<unknown>,
  ): Promise<{
    readonly welcomeBack: WelcomeBackSnapshotSection;
    readonly gatePhase: WelcomeBackSnapshotSection["gatePhase"];
    readonly blockedUntilResume: boolean;
    readonly resumedBuildStatus: string | null;
  }> {
    const gate = this.ensureGate(runtime);
    if (gate.phase === reentry.REENTRY_AWAITING_RESUME || gate.phase === "REVIEWING_DRIFT" || gate.phase === "STAY_PAUSED") {
      gate.markReconciliationFinished();
      gate.grantResumeClearance();
    }
    const wasPaused = runtime.phase === "paused";
    const wasStopped = runtime.phase === "stopped";
    const nextPhase = gate.click(params.action);
    const blocked = nextPhase !== "OPEN" && nextPhase !== "RESUMED";

    const current = this.welcomeBackSnapshotSection(runtime);
    const nextWelcome: WelcomeBackSnapshotSection = {
      ...current,
      whereWeLeftOff: [...current.whereWeLeftOff],
      whatChanged: [...current.whatChanged],
      readyLines: [...current.readyLines],
      interruptedTaskIds: [...current.interruptedTaskIds],
      showWelcome: blocked,
      blockedUntilResume: blocked,
      gatePhase: nextPhase,
      resumedAt: blocked ? null : this.now(),
    };
    this.welcomeByProject.set(runtime.projectId, nextWelcome);
    this.saveWelcomeBack(runtime.stateDb, nextWelcome);

    if (!blocked) {
      this.pausedBySteering.set(runtime.projectId, false);
      sqlRun(runtime.stateDb, "DELETE FROM task_holds WHERE reason = 'user_pause'");
      if (runtime.phase === "paused") {
        this.opts.projectRuntime.setPhase("building");
      }
    }

    let resumedBuildStatus: string | null = null;
    if (!blocked && params.action === "Resume") {
      const countRow = sqlGet(runtime.stateDb, "SELECT COUNT(*) AS n FROM task_runtime WHERE state NOT IN ('ACCEPTED', 'MERGED_TO_FEATURE')");
      // A paused or stopped build whose tasks are all merged still has its last checks to run.
      const hasPending = Number(countRow?.n ?? 0) > 0 || wasPaused || wasStopped;
      if (this.opts.buildCoordinator.isRunning) {
        resumedBuildStatus = "running";
      } else if (hasPending && start) {
        await start();
        resumedBuildStatus = "running";
      } else if (hasPending) {
        const res = await this.opts.buildCoordinator.resumeBuild(runtime);
        resumedBuildStatus = res.status;
      }
    }

    return {
      welcomeBack: nextWelcome,
      gatePhase: nextPhase,
      blockedUntilResume: blocked,
      resumedBuildStatus,
    };
  }

  /** What a typed message asks for (B7). Changes nothing; the answer is kept until the message is applied. */
  async classify(runtime: ActiveProjectRuntime, text: string): Promise<Classification> {
    // The window's "[Talking about: ...]" line is context for the task, not part of what was asked.
    const key = text.split("\n[")[0]!.trim();
    const cached = this.classified.get(runtime.projectId);
    if (cached?.text === key) return cached.result;
    const previous = runtime.stateDb.getMeta(META_UNCLEAR);
    const result = await classifyMessage(this.opts.modelGateway, {
      text: key,
      tasks: this.plannedTasks(runtime.stateDb),
      openQuestions: ownerQuestions(runtime.stateDb).map((item) => `${String(item.number)}: ${item.question}`),
      ...(previous ? { previous } : {}),
      ...(["spec_expansion", "research", "architecture", "planning", "plan_preview", "stopped"].includes(runtime.phase) ? { said: saidBefore(runtime.stateDb, key) } : {}),
    });
    this.classified.set(runtime.projectId, { text: key, result });
    return result;
  }

  /** The preview for a steering card: reads the task catalog and classifies the message, and changes nothing. */
  async previewChatMessage(runtime: ActiveProjectRuntime, text: string, target?: string): Promise<SteeringPreview> {
    const classification = await this.classify(runtime, text);
    return this.previewSteering(this.loadTaskCatalog(runtime.stateDb), text, target, classification);
  }

  /**
   * Mirrors the router's dispatch for a message without dispatching it. Change, correct and remove clauses hold the tasks
   * they name (the same resolution the apply path uses); questions and additions hold nothing; pause and stop act on the build.
   */
  previewSteering(tasks: readonly SteeringPreviewTask[], text: string, target?: string, classification?: Classification): SteeringPreview {
    const trimmed = text.trim();
    const sorted = classification ?? classifyByWords(trimmed, false);
    // The router runs its zero-model fast path first (emergency phrases, explicit buttons); only a miss reaches the model.
    const fast = steeringRouter.classifyFastPath({
      text: trimmed,
      origin: "chat_composer",
      explicitAction: null,
      focus: null,
      confirmationRequired: false,
    });
    const previewClauses: readonly PreviewClause[] =
      fast.kind === "clauses"
        ? fast.clauses.map((clause) => ({
            text: clause.clauseText,
            intent: clause.routerIntent,
            control: clause.control ?? null,
            targetIds: clause.targetCandidateIds,
          }))
        : [
            {
              text: trimmed,
              intent: routerIntentOf(sorted.kind),
              control: sorted.kind === "control" ? (/\bpause\b/i.test(trimmed) ? "pause" : "stop") : null,
              targetIds: sorted.targets,
            },
          ];
    const affected = new Set<string>();
    let control: "pause" | "stop" | null = null;
    const intents: { text: string; intent: string }[] = [];
    for (const clause of previewClauses) {
      intents.push({ text: clause.text, intent: clause.intent });
      if (clause.control !== null) {
        control = clause.control;
        continue;
      }
      if (clause.intent === "change" || clause.intent === "correct_evidence" || clause.intent === "remove") {
        for (const taskId of targetsOf(tasks, sorted, target, trimmed)) affected.add(taskId);
      }
    }
    return {
      intents,
      control,
      affectedTasks: [...affected].map((taskId) => ({
        taskId,
        featureId: tasks.find((task) => task.taskId === taskId)?.featureId ?? "",
      })),
      unaffectedTasks: control !== null ? [] : tasks.map((task) => task.taskId).filter((taskId) => !affected.has(taskId)),
    };
  }

  async handleChatMessage(
    runtime: ActiveProjectRuntime,
    text: string,
    target?: string,
    messageId?: string,
  ): Promise<SteeringChatResult> {
    const trimmed = text.trim();
    const msgId = messageId ?? `steer-${this.now()}-${crypto.randomBytes(3).toString("hex")}`;
    const shortTasks = this.loadTaskCatalog(runtime.stateDb);

    let pausedNow = false;
    let stoppedNow = false;
    /** A task was added, changed or held back by this message. */
    let changed = false;
    const replies: string[] = [];
    const targetIds: string[] = [];
    if (target) targetIds.push(target);

    const added: Array<{ featureId: string; taskId: string; words: string; reply: number }> = [];

    const sorted = await this.classify(runtime, trimmed);
    this.classified.delete(runtime.projectId);
    runtime.stateDb.setMeta(META_UNCLEAR, sorted.kind === "unclear" ? trimmed : "");
    const resolveTargets = (clauseTargets: readonly string[]): string[] =>
      resolveSteeringTargets(shortTasks, clauseTargets, target, trimmed);
    const stateOf = (taskId: string): string => String(sqlGet(runtime.stateDb, "SELECT state FROM task_runtime WHERE task = ?", [taskId])?.state ?? "");
    const matched = (): string[] => targetsOf(shortTasks, sorted, target, trimmed);
    const titled = (taskId: string): string => `${taskId} ("${shortTasks.find((task) => task.taskId === taskId)?.title ?? taskId}")`;
    const startBuild = (): string => (runtime.phase === "complete" ? " Press Start build to make it." : "");
    const say = (msg: string): { ok: true; detail: string } => {
      replies.push(msg);
      return { ok: true, detail: msg };
    };
    const addTask = (words: string, lead: string): { ok: true; detail: string } => {
      const created = this.addFeatureToScope(runtime.stateDb, words);
      changed = true;
      if (!targetIds.includes(created.taskId)) targetIds.push(created.taskId);
      // Held until its short planning step is done, so a running build does not start it half-described.
      this.placeTaskHold(runtime.stateDb, created.taskId, "requirement_change", msgId);
      added.push({ ...created, words, reply: replies.length });
      this.emit([{ type: "steering.scope_updated", payload: { ...created } }]);
      return say(`${lead} task ${created.taskId}.`);
    };
    /** A change to tasks that exist: each is named, with what happens to it. */
    const changeTasks = (affected: readonly string[], words: string): { ok: true; detail: string } => {
      changed = true;
      const lines = affected.map((taskId) => {
        if (!targetIds.includes(taskId)) targetIds.push(taskId);
        const followUp = `task-steer-${randomSuffix()}`;
        return this.applyTaskChange(runtime.stateDb, taskId, words, followUp) === "edited"
          ? `${titled(taskId)} has not started, so it now includes this.`
          : `${titled(taskId)} is already started or finished, so follow-up task ${followUp} makes the change.`;
      });
      return say(`I'll make this change. ${lines.join(" ")}${startBuild()}`);
    };
    /** Questions, thanks and unclear messages change nothing. */
    const answer = (clauseText: string): { ok: true; detail: string } => {
      if (sorted.kind === "unclear") return say(`${sorted.question ?? DEFAULT_QUESTION} Nothing has changed yet.`);
      if (sorted.kind === "talk") return say("OK. Nothing was changed.");
      if (sorted.kind === "answer") return say(this.resolveInboxQuestion(runtime.stateDb, clauseText, trimmed));
      const open = ownerQuestions(runtime.stateDb);
      return say([this.answerReadOnlyStatus(runtime), ...(open.length > 0 ? [formatQuestions(open)] : []), "Nothing was changed."].join("\n"));
    };

    const kernelPort: steeringRouter.KernelControlPort = {
      stop: (req) => {
        stoppedNow = true;
        this.stoppedBySteering.set(runtime.projectId, true);
        void this.opts.buildCoordinator.stop(runtime, `steering:${req.messageId}`);
        this.placeGlobalHold(runtime.stateDb, "user_pause", req.messageId);
        replies.push("I am stopping the build now. Work done so far is kept.");
        return { ok: true, detail: "stopped" };
      },
      pause: (req) => {
        pausedNow = true;
        this.pausedBySteering.set(runtime.projectId, true);
        void this.opts.buildCoordinator.pauseAll(runtime, `steering:${req.messageId}`);
        this.placeGlobalHold(runtime.stateDb, "user_pause", req.messageId);
        replies.push("The build is paused. Work done so far is kept. Say /resume to go on.");
        return { ok: true, detail: "paused" };
      },
    };

    const dispatchPort: steeringRouter.ClauseDispatchPort = {
      readOnlyQuery: (clause) => answer(clause.clauseText),
      answerQuestion: (clause) => answer(clause.clauseText),
      editExisting: (clause) => {
        const words = (clause.clauseText || trimmed).trim();
        const affected = matched();
        if (affected.length === 0) return addTask(words, "No planned task covers that, so I added it as new");
        if (sorted.byWords && affected.length > MAX_WORD_MATCHES) {
          // By name only: the person has never seen a task id.
          const names = affected.slice(0, 6).map((id) => `"${shortTasks.find((task) => task.taskId === id)?.title ?? id}"`);
          return say(`Which part do you mean: ${names.join(", ")}? Nothing has changed yet.`);
        }
        return changeTasks(affected, words);
      },
      undoFeature: (clause) => {
        const words = (clause.clauseText || trimmed).trim();
        // What the person asked for in chat, or what is not built yet, is what they most likely want taken back.
        const open = shortTasks.filter((task) => task.taskId.startsWith("task-steer-") || !BUILT.includes(stateOf(task.taskId)));
        const named = matched();
        const affected = named.length > 0 ? named : sharesWords(open, words);
        if (affected.length === 0 || (sorted.byWords && affected.length > MAX_WORD_MATCHES)) {
          const names = open.slice(0, 5).map((task) => `"${task.title}"`);
          return say(`Which part should I take out${names.length > 0 ? `: ${names.join(", ")}` : ""}? I could not tell from that, so nothing has changed.`);
        }
        const held: string[] = [];
        const built: string[] = [];
        const dropped: string[] = [];
        for (const taskId of affected) {
          const state = stateOf(taskId);
          // Tried and not finished, with no build running: nothing of it is in the app.
          const idle = runtime.phase !== "building" && runtime.phase !== "verifying";
          if (!NOT_STARTED.includes(state) && !(idle && state !== "" && !BUILT.includes(state))) {
            built.push(taskId);
            continue;
          }
          // Asked for in chat and taken back in chat: it is out, and the build does not wait for it.
          if (taskId.startsWith("task-steer-")) {
            leaveOutTask(this.opts.buildCoordinator, runtime, taskId);
            sqlRun(runtime.stateDb, "DELETE FROM task_holds WHERE task = ?", [taskId]);
            dropped.push(taskId);
            changed = true;
            continue;
          }
          if (!targetIds.includes(taskId)) targetIds.push(taskId);
          this.placeTaskHold(runtime.stateDb, taskId, "requirement_change", msgId);
          held.push(taskId);
          changed = true;
        }
        if (dropped.length > 0) say(`Taken out, so it will not be built: ${dropped.map((id) => `"${shortTasks.find((task) => task.taskId === id)?.title ?? id}"`).join(", ")}.`);
        if (held.length > 0) say(`Held back, so it will not be built: ${held.map(titled).join(", ")}.`);
        if (built.length > 0) changeTasks(built, words);
        return { ok: true, detail: replies.join(" ") };
      },
      addNewFeature: (clause) => addTask((clause.clauseText || trimmed).trim(), "Added new feature work as"),
      // A new feature gets its own task; no existing task is held or changed for it.
      reserveFeature: () => ({ ok: true, detail: "" }),
      approve: () => {
        const msg = "Recorded approval confirmation.";
        replies.push(msg);
        return { ok: true, detail: msg };
      },
      reject: () => {
        const msg = "Recorded rejection confirmation.";
        replies.push(msg);
        return { ok: true, detail: msg };
      },
    };

    // Durable turn: the user row and a streaming assistant row exist before routing starts, keyed by the message id.
    const begun = this.opts.projectRuntime.beginChatTurn({ opId: msgId, text: trimmed, target: target ?? null });

    const routedReceipt = await this.submitThroughRouter(runtime, {
      messageId: msgId,
      text: trimmed,
      kernelPort,
      dispatchPort,
      shortTasks,
      sorted,
    });

    for (const item of added) {
      const plan = await planAddedFeature({ db: runtime.stateDb, modelGateway: this.opts.modelGateway, folder: runtime.workspaceDir, ...item });
      sqlRun(runtime.stateDb, "DELETE FROM task_holds WHERE task = ? AND source = ?", [item.taskId, msgId]);
      const checked = plan
        ? `It is planned: ${String(plan.files.length)} file${plan.files.length === 1 ? "" : "s"} and ${String(plan.checks)} check${plan.checks === 1 ? "" : "s"}.`
        : "I could not plan it just now, so it is only checked that its files are written.";
      const running = runtime.phase === "building" || runtime.phase === "verifying";
      replies[item.reply] = `${replies[item.reply] ?? ""} ${checked}${runtime.phase === "complete" ? " Press Start build to make it." : running ? " The running work is not held." : ""}`;
    }

    if (stoppedNow) {
      await this.opts.buildCoordinator.stop(runtime, `steering:${msgId}`);
      this.emit([{ type: "steering.stopped", payload: { messageId: msgId } }]);
    } else if (pausedNow) {
      await this.opts.buildCoordinator.pauseAll(runtime, `steering:${msgId}`);
      this.emit([{ type: "steering.paused", payload: { messageId: msgId } }]);
    }

    // A change saved while the build waits is not being built: say so, and how to carry on. Nothing restarts by
    // itself, because a build may be waiting on a key or a spending cap that only the person can put right.
    const waiting = !pausedNow && !stoppedNow ? this.waitingBuild(runtime) : null;
    if (waiting !== null && changed) replies.push(waiting);
    const replyText = replies.join(" ").trim() || "Nothing was changed.";
    const intents = routedReceipt.clauses.map((c) => c.intentType);
    this.appendRouteHistory(runtime.stateDb, {
      messageId: routedReceipt.messageId,
      msgSeq: routedReceipt.msgSeq,
      text: trimmed,
      status: routedReceipt.status,
      fastPath: routedReceipt.fastPath,
      intents,
      targetIds,
      reply: replyText,
      createdAt: this.now(),
    });

    this.opts.projectRuntime.completeAssistantTurn(msgId, { text: replyText, target: target ?? null });

    this.emit([
      {
        type: "steering.routed",
        payload: {
          messageId: routedReceipt.messageId,
          msgSeq: routedReceipt.msgSeq,
          fastPath: routedReceipt.fastPath,
          intents,
          targetIds,
          paused: pausedNow,
          stopped: stoppedNow,
          buildState: waiting !== null || pausedNow || stoppedNow ? "waiting" : runtime.phase,
        },
      },
    ]);

    return {
      routed: true,
      messageId: routedReceipt.messageId,
      msgSeq: routedReceipt.msgSeq,
      fastPath: routedReceipt.fastPath,
      status: routedReceipt.status,
      intents,
      targetIds,
      reply: replyText,
      paused: pausedNow,
      stopped: stoppedNow,
      turnId: begun.assistant.id,
    };
  }

  /** Why a change will not be built yet, or null when a build is running or none was interrupted. */
  private waitingBuild(runtime: ActiveProjectRuntime): string | null {
    const coordinator = this.opts.buildCoordinator;
    if (runtime.phase === "stopped") return "The work is stopped, so this waits. Say /resume to go on.";
    if (runtime.phase !== "paused" && !coordinator.isPaused) return null;
    const why = coordinator.latestRunResult?.message ?? "";
    const reason = why.startsWith("Build paused:") ? ` ${why}` : "";
    return `The build is paused, so this waits. Say /resume to go on.${reason}`;
  }

  /** The recorded outcome of a steering message, if routing finished before a crash. */
  routedOutcome(runtime: ActiveProjectRuntime, messageId: string): SteeringRouteSummary | null {
    return this.readRouteHistory(runtime.stateDb).find((entry) => entry.messageId === messageId) ?? null;
  }

  steeringSnapshotSection(runtime: ActiveProjectRuntime | null): SteeringSnapshotSection {
    if (!runtime) {
      return {
        activeHolds: [],
        pendingClarifications: [],
        recentRoutes: [],
        pausedBySteering: false,
        stoppedBySteering: false,
      };
    }

    const holdRows = sqlAll(
      runtime.stateDb,
      "SELECT task, reason, source, created_at FROM task_holds ORDER BY created_at DESC, task ASC",
    );

    const activeHolds: SteeringHoldSummary[] = holdRows
      .filter((row) => typeof row.task === "string" && typeof row.reason === "string")
      .map((row) => {
        const reason = String(row.reason);
        const source = typeof row.source === "string" ? row.source : "steering";
        return {
          taskId: String(row.task),
          reason,
          source,
          summary: `${reason} (${source})`,
        };
      });

    const recentRoutes = this.readRouteHistory(runtime.stateDb);
    const started = ["building", "verifying", "paused", "stopped", "complete"].includes(runtime.phase);
    return {
      ...(started ? { statusLine: this.answerReadOnlyStatus(runtime).slice(0, 1_000) } : {}),
      activeHolds,
      pendingClarifications: [],
      recentRoutes,
      pausedBySteering: this.pausedBySteering.get(runtime.projectId) ?? this.opts.buildCoordinator.isPaused,
      stoppedBySteering: this.stoppedBySteering.get(runtime.projectId) ?? this.opts.buildCoordinator.isStopped,
    };
  }

  welcomeBackSnapshotSection(runtime: ActiveProjectRuntime | null): WelcomeBackSnapshotSection {
    if (!runtime) {
      return {
        showWelcome: false,
        blockedUntilResume: false,
        gatePhase: "OPEN",
        projectName: "",
        lastActiveLabel: "never",
        whereWeLeftOff: [],
        whatChanged: [],
        readyLines: [],
        folderMissing: false,
        interruptedTaskIds: [],
        activeBuildWork: false,
        resumedAt: null,
      };
    }
    const cached = this.welcomeByProject.get(runtime.projectId);
    if (cached) return cached;
    const raw = runtime.stateDb.getMeta(META_WELCOME_BACK);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as WelcomeBackSnapshotSection;
        this.welcomeByProject.set(runtime.projectId, parsed);
        return parsed;
      } catch {
        // Fall through to clean reconciliation.
      }
    }
    return this.reconcileOnOpen(runtime);
  }

  close(): void {
    this.gateByProject.clear();
    this.welcomeByProject.clear();
  }

  private async submitThroughRouter(
    runtime: ActiveProjectRuntime,
    input: {
      readonly messageId: string;
      readonly text: string;
      readonly kernelPort: steeringRouter.KernelControlPort;
      readonly dispatchPort: steeringRouter.ClauseDispatchPort;
      readonly shortTasks: readonly { readonly taskId: string; readonly featureId: string; readonly title: string }[];
      readonly sorted: Classification;
    },
  ): Promise<steeringRouter.MessageReceipt> {
    const stateDbPath = path.join(path.dirname(runtime.stateDbPath), "steering-router.db");
    const graphNodes: steeringRouter.GraphNodeView[] = input.shortTasks.map((t) => ({
      id: t.taskId,
      kind: "task",
      title: t.title,
      text: t.title,
      status: "active",
      featureId: t.featureId,
      aliases: [],
      working: true,
      ownerRole: null,
    }));

    const router = steeringRouter.openSteeringRouter({
      stateDbPath,
      now: this.now,
      kernel: input.kernelPort,
      dispatch: input.dispatchPort,
      budget: {
        spentMicroUsd: () => this.opts.modelGateway.spentMicroUsd(),
      },
      graph: {
        getNode: (id: string) => graphNodes.find((n) => n.id === id) ?? null,
        listActiveNodes: () => graphNodes,
      },
      model: {
        usesProvider: false,
        // Already sorted (B7); the router only orders, stores and dispatches it.
        complete: () => ({ clauses: [] }),
        plan: (text) => [
          steeringRouter.plannedClause({
            clauseText: text,
            span: { start: 0, end: text.length },
            intentType: INTENT_OF[input.sorted.kind],
            routerIntent: routerIntentOf(input.sorted.kind),
            targetCandidateIds: [...input.sorted.targets],
            control: input.sorted.kind === "control" ? (/\bpause\b/i.test(text) ? "pause" : "stop") : null,
          }),
        ],
      },
    });
    try {
      return await router.submit({
        messageId: input.messageId,
        origin: "chat_composer",
        text: input.text,
        receivedAt: this.now(),
      });
    } finally {
      router.close();
    }
  }

  private answerReadOnlyStatus(runtime: ActiveProjectRuntime): string {
    const counts = new Map(
      sqlAll(runtime.stateDb, "SELECT state, COUNT(*) AS n FROM task_runtime GROUP BY state").map((r) => [String(r.state), Number(r.n ?? 0)]),
    );
    const total = (...states: string[]): number => states.reduce((sum, state) => sum + (counts.get(state) ?? 0), 0);
    const tasks = (n: number, one: string, many: string): string | null => (n === 0 ? null : `${String(n)} ${n === 1 ? one : many}`);
    const parts = [
      tasks(total("ACCEPTED", "MERGED_TO_FEATURE"), "task is done", "tasks are done"),
      tasks(total("LEASED", "CODING", "STATIC_AUDIT", "CLEAN_VERIFY"), "is being worked on", "are being worked on"),
      tasks(total("DRAFTED", "READY"), "is waiting its turn", "are waiting their turn"),
      tasks(total("WAITING_INPUT", "PARKED", "ESCALATED", "HUMAN_OWNED"), "needs you", "need you"),
      tasks(total("EXHAUSTED"), "failed", "failed"),
      tasks(Number(sqlGet(runtime.stateDb, "SELECT COUNT(*) AS n FROM task_holds")?.n ?? 0), "is held back", "are held back"),
    ].filter((part): part is string => part !== null);
    const state: Readonly<Record<string, string>> = {
      building: "The build is running.",
      verifying: "The build is running its checks.",
      paused: "The build is paused. Say /resume to go on.",
      stopped: "The work is stopped. Say /resume to go on.",
      complete: "The build is finished.",
    };
    const spent = (this.opts.modelGateway.spentMicroUsd() / 1_000_000).toFixed(2);
    const now = sqlAll(
      runtime.stateDb,
      "SELECT n.title AS title FROM task_runtime t JOIN nodes n ON n.id = t.task WHERE t.state IN ('LEASED', 'CODING', 'STATIC_AUDIT', 'CLEAN_VERIFY') ORDER BY t.task LIMIT 3",
    ).map((row) => `"${String(row.title).slice(0, 80)}"`);
    return [
      state[runtime.phase] ?? "No build is running yet.",
      parts.length > 0 ? `${parts.join(", ")}.` : "No tasks are planned yet.",
      ...(now.length > 0 ? [`Now: ${now.join(", ")}.`] : []),
      `Spent so far: $${spent}.`,
    ].join(" ");
  }

  private resolveInboxQuestion(db: ProjectStateDb, span: string, fallbackText: string): string {
    const open = ownerQuestions(db);
    const text = (span || fallbackText).trim();
    // "2: use Postgres" or "#2 use Postgres" answers question 2; with one question open the whole message answers it.
    const numbered = /^(?:answer\s+)?#?(\d+)\s*[:.)-]?\s+([\s\S]+)$/i.exec(text);
    const item = numbered ? open.find((entry) => entry.number === Number(numbered[1])) : open.length === 1 ? open[0] : undefined;
    if (item === undefined) return open.length === 0 ? "No question is waiting for an answer, so nothing was changed." : formatQuestions(open);
    answerQuestion(db, item.id, numbered ? numbered[2]! : text, this.now());
    return `Saved your answer to: ${item.question}`;
  }

  private addFeatureToScope(
    db: ProjectStateDb,
    description: string,
  ): { readonly featureId: string; readonly taskId: string } {
    const suffix = randomSuffix();
    const featureId = `feat-steer-${suffix}`;
    const taskId = `task-steer-${suffix}`;
    const csId = `cs-steer-${suffix}`;
    const maxRevRow = sqlGet(db, "SELECT COALESCE(MAX(rev), 0) AS n FROM change_sets");
    const rev = Number(maxRevRow?.n ?? 0) + 1;
    const now = this.now();

    sqlRun(
      db,
      "INSERT OR IGNORE INTO change_sets(id, rev, origin, author, created_at, summary) VALUES (?, ?, 'chat', 'steering', ?, ?)",
      [csId, rev, now, `Add feature scope: ${description.slice(0, 120)}`],
    );

    const featureFields = JSON.stringify({ feature: featureId, description, source: "mid_build_steering" });
    sqlRun(
      db,
      `INSERT INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
       VALUES (?, 'feature', 1, ?, ?, ?, ?, 'active', ?, ?, ?)`,
      [
        featureId,
        crypto.createHash("sha256").update(featureFields).digest("hex"),
        description.slice(0, 80),
        description,
        featureFields,
        csId,
        rev,
        rev,
      ],
    );

    // No test was planned for it, so it is checked like scaffolding: its files must exist. Without this it was always
    // refused as `missing_required_checks`.
    const taskFields = JSON.stringify({ feature: featureId, write_scope: [`src/${featureId}/**`], band: "wave1", surface: "smoke" });
    sqlRun(
      db,
      `INSERT INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
       VALUES (?, 'task', 1, ?, ?, ?, ?, 'active', ?, ?, ?)`,
      [
        taskId,
        crypto.createHash("sha256").update(taskFields).digest("hex"),
        description.slice(0, 80),
        description,
        taskFields,
        csId,
        rev,
        rev,
      ],
    );

    sqlRun(
      db,
      `INSERT INTO task_runtime(task, feature, state, level, epoch, submission_pending, updated_rev)
       VALUES (?, ?, 'READY', 'L1', 1, 0, ?)`,
      [taskId, featureId, rev],
    );

    return { featureId, taskId };
  }

  /**
   * B5: a change asked for during a build is made. A task that has not started gets it in its brief; one that is running
   * or finished gets a small follow-up task on the same files, after it.
   */
  private applyTaskChange(db: ProjectStateDb, taskId: string, words: string, followUpId?: string): "edited" | "follow_up" {
    const node = sqlGet(db, "SELECT n.title AS title, n.fields AS fields, tr.state AS state, tr.feature AS feature, tr.level AS level FROM nodes n JOIN task_runtime tr ON tr.task = n.id WHERE n.id = ?", [taskId]);
    if (!node) return "edited";
    let fields: Record<string, unknown> = {};
    try {
      fields = JSON.parse(String(node.fields ?? "{}")) as Record<string, unknown>;
    } catch {
      // A task with unreadable fields still gets the change.
    }
    const changes = [...(Array.isArray(fields.user_changes) ? (fields.user_changes as string[]) : []), words];
    if (NOT_STARTED.includes(String(node.state))) {
      // Every change of a node is a new version (the database refuses it otherwise).
      sqlRun(db, "UPDATE nodes SET fields = ?, version = version + 1 WHERE id = ?", [JSON.stringify({ ...fields, user_changes: changes }), taskId]);
      return "edited";
    }
    const created = followUpId ?? `task-steer-${randomSuffix()}`;
    const csId = `cs-${created}`;
    const rev = Number(sqlGet(db, "SELECT COALESCE(MAX(rev), 0) AS n FROM change_sets")?.n ?? 0) + 1;
    const now = this.now();
    sqlRun(db, "INSERT OR IGNORE INTO change_sets(id, rev, origin, author, created_at, summary) VALUES (?, ?, 'chat', 'steering', ?, ?)", [csId, rev, now, `Change: ${words.slice(0, 120)}`]);
    const body = JSON.stringify({ ...fields, user_changes: changes, follows: taskId });
    const title = `Change to "${String(node.title ?? taskId)}"`.slice(0, 80);
    sqlRun(
      db,
      `INSERT INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
       VALUES (?, 'task', 1, ?, ?, ?, ?, 'active', ?, ?, ?)`,
      [created, crypto.createHash("sha256").update(body).digest("hex"), title, words, body, csId, rev, rev],
    );
    sqlRun(db, "INSERT INTO edges(src, type, dst, change_set, valid_from_rev) VALUES (?, 'depends_on', ?, ?, ?)", [created, taskId, csId, rev]);
    sqlRun(db, "INSERT INTO task_runtime(task, feature, state, level, epoch, submission_pending, updated_rev) VALUES (?, ?, 'READY', ?, 1, 0, ?)", [created, String(node.feature ?? "feature"), String(node.level ?? "L1"), rev]);
    return "follow_up";
  }

  private placeTaskHold(db: ProjectStateDb, taskId: string, reason: string, source: string): void {
    sqlRun(
      db,
      `INSERT OR REPLACE INTO task_holds(task, reason, source, created_at)
       VALUES (?, ?, ?, ?)`,
      [taskId, reason, source, this.now()],
    );
  }

  private placeGlobalHold(db: ProjectStateDb, reason: string, source: string): void {
    const rows = sqlAll(db, "SELECT task FROM task_runtime WHERE state <> 'ACCEPTED'");
    for (const row of rows) {
      if (typeof row.task === "string") {
        this.placeTaskHold(db, row.task, reason, source);
      }
    }
  }

  private inspectReentryState(runtime: ActiveProjectRuntime): {
    readonly stateDbSnapshot: reentry.StateDbSnapshot;
    readonly interruptedTaskIds: readonly string[];
  } {
    const taskRows = sqlAll(
      runtime.stateDb,
      `SELECT tr.task, tr.state, n.title
         FROM task_runtime tr
         LEFT JOIN nodes n ON n.id = tr.task
        WHERE tr.state <> 'ACCEPTED'
        ORDER BY tr.task ASC`,
    );

    const attemptRows = sqlAll(
      runtime.stateDb,
      `SELECT id, task, state
         FROM attempts
        WHERE state IN ('running', 'parked', 'fenced')
        ORDER BY started_at DESC`,
    );

    const inboxRows = sqlAll(
      runtime.stateDb,
      `SELECT id, subject, created_at
         FROM inbox_items
        WHERE status = 'open'
        ORDER BY created_at DESC`,
    );

    const interruptedIds = new Set<string>();
    for (const row of taskRows) {
      if (
        typeof row.task === "string" &&
        (row.state === "CODING" || row.state === "LEASED" || row.state === "STATIC_AUDIT" || row.state === "CLEAN_VERIFY")
      ) {
        interruptedIds.add(row.task);
      }
    }
    for (const row of attemptRows) {
      if (typeof row.task === "string") {
        interruptedIds.add(row.task);
      }
    }

    const activeAttempts: reentry.AttemptRecord[] = attemptRows
      .filter((r) => typeof r.id === "string" && typeof r.task === "string")
      .map((r) => ({
        id: String(r.id),
        taskId: String(r.task),
        status: r.state === "running" ? "WORKING" : "parked",
        pid: null,
        checkpointRef: null,
        wipDiffPreserved: true,
      }));

    const remainingTasks = taskRows
      .filter((r) => typeof r.task === "string")
      .map((r) => ({
        id: String(r.task),
        title: typeof r.title === "string" ? r.title : String(r.task),
      }));

    const questions: reentry.OpenQuestionRecord[] = inboxRows
      .filter((r) => typeof r.id === "string")
      .map((r) => ({
        id: String(r.id),
        prompt: typeof r.subject === "string" ? r.subject : String(r.id),
        openedAt: new Date(Number(r.created_at ?? this.now())).toISOString(),
        targetFiles: [],
        decisionContext: null,
        neededByTaskId: null,
        effectHint: null,
        revalidation: "still_relevant",
        sinceLabel: null,
      }));

    const stateDbSnapshot: reentry.StateDbSnapshot = {
      projectId: runtime.projectId,
      snapshotId: `reentry-${runtime.projectId}`,
      projectName: runtime.title,
      projectRoot: runtime.workspaceDir,
      lastActiveAt: new Date(this.now()).toISOString(),
      phaseLabel: runtime.phase,
      whyStopped: "app_restart",
      expectedIntegrationHead: "",
      recordedBranch: "harness/integration",
      recordedHead: "",
      recordedOriginMain: null,
      walOk: true,
      walDetail: "ok",
      attempts: activeAttempts,
      remainingTasks,
      parkedTasks: [],
      finishedFeatures: [],
      costEstimate: "$0.00",
      windowLabel: "reopen",
      lockHashes: { packageJson: null, pnpmLock: null },
      viewHashes: [],
      worktrees: [],
      failedTasks: [],
      connections: [],
      cliVersions: [],
      humanSteps: [],
      questions,
    };

    return {
      stateDbSnapshot,
      interruptedTaskIds: [...interruptedIds],
    };
  }

  private ensureGate(runtime: ActiveProjectRuntime): reentry.NoRunUntilResumeGate {
    const existing = this.gateByProject.get(runtime.projectId);
    if (existing) return existing;
    this.reconcileOnOpen(runtime);
    return this.gateByProject.get(runtime.projectId) ?? new reentry.NoRunUntilResumeGate();
  }

  /** The tasks of the build, or before there is one, the tasks of the plan (M5: a change then names what it touches). */
  private plannedTasks(db: ProjectStateDb): ReturnType<SteeringHandler["loadTaskCatalog"]> {
    const built = this.loadTaskCatalog(db);
    if (built.length > 0) return built;
    return sqlAll(
      db,
      "SELECT id, title, json_extract(fields, '$.feature') AS feature_id FROM nodes WHERE kind = 'task' AND status = 'active' ORDER BY id",
    ).map((r) => ({ taskId: String(r.id), featureId: typeof r.feature_id === "string" ? r.feature_id : "feature", title: String(r.title ?? r.id) }));
  }

  private loadTaskCatalog(
    db: ProjectStateDb,
  ): Array<{ readonly taskId: string; readonly featureId: string; readonly title: string }> {
    const rows = sqlAll(
      db,
      `SELECT tr.task AS task_id, tr.feature AS feature_id, COALESCE(n.title, tr.task) AS title
         FROM task_runtime tr
         LEFT JOIN nodes n ON n.id = tr.task
        ORDER BY tr.task ASC`,
    );
    return rows
      .filter((r) => typeof r.task_id === "string")
      .map((r) => ({
        taskId: String(r.task_id),
        featureId: typeof r.feature_id === "string" ? r.feature_id : "feature",
        title: typeof r.title === "string" ? r.title : String(r.task_id),
      }));
  }

  private readRouteHistory(db: ProjectStateDb): SteeringRouteSummary[] {
    const raw = db.getMeta(META_STEERING_ROUTES);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as SteeringRouteSummary[]) : [];
    } catch {
      return [];
    }
  }

  private appendRouteHistory(db: ProjectStateDb, entry: SteeringRouteSummary): void {
    const next = [...this.readRouteHistory(db), entry].slice(-25);
    db.setMeta(META_STEERING_ROUTES, JSON.stringify(next));
  }

  private saveWelcomeBack(db: ProjectStateDb, state: WelcomeBackSnapshotSection): void {
    db.setMeta(META_WELCOME_BACK, JSON.stringify(state));
  }

  private emit(events: readonly SteeringEvent[]): void {
    if (!this.opts.onEvents || events.length === 0) return;
    this.opts.onEvents(events);
  }
}

function randomSuffix(): string {
  return crypto.randomBytes(3).toString("hex");
}
