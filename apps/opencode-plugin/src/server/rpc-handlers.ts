import { ChatTargetStore, parseSelectTarget } from "../chat-target.js";
import type { BackendState, BudgetStatus, DiscoveryNotes, DiscoveryState, EfContextPanel, EfStatus, ModelAccess, PanelId, ProjectStageId, StoppedRun } from "../rpc.js";
import { PANELS, PROJECT_STAGE_IDS } from "../rpc.js";
import type { HarnessdClient, HarnessdEvent } from "./harnessd/client.js";
import type { DiscoveryFlow } from "./discovery-controls.js";
import { readContextFill, readDiscoveryQaEntries } from "./context-panel.js";
import { readDiscoveryNotes } from "./discovery-notes.js";
import { retryPlanning } from "./plan-flow.js";
import { insideGitRepo, listProjectFiles } from "./project-files.js";
import type { PluginLog } from "./log.js";
import { startBuild } from "./plan-flow.js";
import type { ProjectMap } from "./project-map.js";
import { withinMs } from "./harnessd/bounded.js";
import type { PlanShown } from "./forms.js";

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});
const opId = (name: string): string => `gui-${name}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

const NO_MODELS: ModelAccess = { known: false, roleModels: 0, connections: 0 };
const NO_BUDGET: BudgetStatus = { usdSpent: 0, usdLimit: null, allowancePct: null, parked: false, parkedReason: null };

const PLANNING_STAGES: ReadonlySet<string> = new Set(["spec_expansion", "research", "architecture", "planning", "plan_preview"]);

export interface RpcHandlerPorts {
  readonly client: HarnessdClient;
  readonly projects: ProjectMap;
  readonly log: PluginLog;
  readonly directory: string;
  /** Opens (or finds) this folder's EF project; the session id is a stand-in when the GUI asks before any turn. */
  ensureProject(): Promise<unknown>;
  emitOpenPanel(panel: PanelId): Promise<void>;
  /** The launch supervisor's state (P0.3.3). */
  backend(): BackendState;
  /** Manual Retry: a real launch through the supervisor; joins one already in flight. */
  retryBackend(): Promise<BackendState>;
  /** Accept-all, Autopilot and the stage (harnessd's discovery controls). */
  readonly discovery: DiscoveryFlow;
  /** The Canvas or Preview target the next chat message is about (P1.3); one per folder. */
  readonly chatTarget?: ChatTargetStore;
  /** A window showed one of this folder's sessions: the opening hook (welcome-back, starter, X-Ray) runs here, once. */
  onSessionOpen?(sessionID: string): Promise<void>;
  /** Something the header shows changed: the caller schedules a status push. */
  onChanged?(): void;
  /** True after planning failed and until a stage starts again: the header says "Planning stopped", not "Discovering". */
  planningStopped?(): boolean;
  /** Posts the saved plan's Start build form into a session; undefined when there is no plan to show. */
  readonly showPlan?: (sessionID: string) => Promise<PlanShown | undefined>;
}

/** The header's phase: after a planning failure the daemon still reports the discovery phase; the plugin names it honestly. */
export function headerPhase(phase: string | null, planningStopped: boolean, buildRan = false): string | null {
  // The daemon says "stopped" for a planning run and for a build alike. Without a sign that a build ran, it is planning.
  if (phase === "stopped") return buildRan && !planningStopped ? "build_stopped" : "planning_stopped";
  return planningStopped && DISCOVERY_PHASES.has(phase) ? "planning_stopped" : phase;
}

/** The phases a header would show as Discovering: after a failure none of them may stay on screen (BUG-015). */
const DISCOVERY_PHASES: ReadonlySet<string | null> = new Set<string | null>([null, "discovering", "discovery", "questions", "planning"]);

/** True when the saved plan was rejected, i.e. a planning run failed, so the header says Planning stopped after a restart. */
export function planRejectedIn(snapshot: unknown): boolean {
  return rec(rec(rec(snapshot).sections).plan).status === "rejected";
}

/** How long a saved-plan read is reused by the header, so status pushes do not each read the whole snapshot. */
const SAVED_PLAN_CACHE_MS = 5_000;
/** How long one `projects.summary` answer is reused. Status pushes stay event-driven; the summary itself is not polled faster than this. */
const SUMMARY_REUSE_MS = 5_000;

const DISCOVERY_CACHE_MS = 1_500;
/** Longest a status push waits for the discovery controls before it answers without the stage. */
const DISCOVERY_WAIT_MS = 3_000;
const NOTES_CACHE_MS = 10_000;
/** Longest any one status sub-call may take before the header answers without it (B6). */
const STATUS_STEP_MS = 3_000;
/** How long after a timed-out status step the header keeps saying the backend is busy (B8). */
const BUSY_WINDOW_MS = 15_000;

/**
 * The server side of `EfRpc` (src/rpc.ts). Every handler acts on this instance's folder: the harnessd calls carry
 * the folder's `projectId` through `HarnessdClient.projectScope`.
 */
export function createRpcHandlers(ports: RpcHandlerPorts) {
  const { client } = ports;

  /**
   * One status sub-call, bounded (B6): a slow or failing daemon answers the fallback after STATUS_STEP_MS, so the header
   * can never hang on a single read. The call keeps running in the background; its result is simply not used.
   */
  const bounded = <T,>(work: () => Promise<T>, fallback: T, step: string): Promise<T> =>
    withinMs(Promise.resolve().then(work), STATUS_STEP_MS, `status ${step} did not answer within ${STATUS_STEP_MS} ms`).catch(
      (error: unknown) => {
        const text = String(error);
        // A step that did not answer while the pipe is up means the daemon is busy, not gone (B8). The saved-plan read is
        // left out: `plan.get` waits for the pipeline to go idle, so it is slow for the whole of a build by design.
        if (text.includes("did not answer") && step !== "saved_plan") lastStepTimeoutAt = Date.now();
        ports.log("rpc.status_step_failed", { step, error: text });
        return fallback;
      },
    );
  /** When a status step last timed out: a recent one, with the pipe up, makes the header say the backend is busy (B8). */
  let lastStepTimeoutAt = 0;
  let summaryCache: { at: number; value: Record<string, unknown> } | null = null;
  const busyNow = (): boolean => Date.now() - lastStepTimeoutAt < BUSY_WINDOW_MS;

  /** Role models, saved connections: the inputs to the "Connect a model" gate. Unknown until harnessd answers. */
  const modelAccess = async (): Promise<ModelAccess> => {
    try {
      const roles = rec(await client.call("models.roles.get", {}, { timeoutMs: 10_000 })).roles;
      const roleCount = roles && typeof roles === "object" ? Object.values(roles as Record<string, unknown>).filter((model) => typeof model === "string" && model.length > 0).length : 0;
      const connections = await client.call<unknown>("connections.list", {}, { timeoutMs: 10_000 });
      const connectionCount = Array.isArray(connections) ? connections.length : 0;
      return { known: true, roleModels: roleCount, connections: connectionCount };
    } catch (error) {
      ports.log("rpc.models_failed", { error: String(error) });
      return NO_MODELS;
    }
  };

  /** Spend against the project's cap, and whether builds are parked for budget. */
  const budget = async (): Promise<BudgetStatus> => {
    try {
      const body = rec(await client.call("budget.status", {}, { timeoutMs: 10_000 }));
      const spent = typeof body.spentMicroUsd === "number" ? body.spentMicroUsd : 0;
      const cap = typeof body.capMicroUsd === "number" ? body.capMicroUsd : 0;
      const pct = typeof body.allowancePct === "number" && Number.isFinite(body.allowancePct) ? body.allowancePct : null;
      const reason = body.parkedReason === "project_budget" || body.parkedReason === "daily_spend" ? body.parkedReason : null;
      return {
        usdSpent: Math.max(0, spent) / 1_000_000,
        usdLimit: cap > 0 ? cap / 1_000_000 : null,
        allowancePct: pct === null ? null : Math.min(100, Math.max(0, pct)),
        parked: body.parked === true,
        parkedReason: reason,
      };
    } catch (error) {
      ports.log("rpc.budget_failed", { error: String(error) });
      return NO_BUDGET;
    }
  };

  /** The stage, Autopilot and open decisions: cached briefly, so a burst of status pushes makes one harnessd call. */
  let discoveryCache: { readonly at: number; readonly value: DiscoveryState | null } | null = null;
  let discoveryPending: Promise<DiscoveryState | null> | null = null;
  const discoveryLoad = (): Promise<DiscoveryState | null> => {
    if (discoveryPending) return discoveryPending;
    discoveryPending = ports.discovery
      .controls()
      .then((value) => {
        discoveryCache = { at: Date.now(), value };
        return value;
      })
      .catch((error: unknown) => {
        ports.log("rpc.discovery_failed", { error: String(error) });
        discoveryCache = { at: Date.now(), value: null };
        return null;
      })
      .finally(() => {
        discoveryPending = null;
      });
    return discoveryPending;
  };
  /**
   * The status push waits at most DISCOVERY_WAIT_MS for the stage. A slow or failing read answers null, and the chip
   * shows the default stage ("Stage: MVP (default)") instead of staying on loading. The read keeps running and fills the cache.
   */
  const discoveryState = async (): Promise<DiscoveryState | null> => {
    if (discoveryCache && Date.now() - discoveryCache.at < DISCOVERY_CACHE_MS) return discoveryCache.value;
    const load = discoveryLoad();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bounded = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), DISCOVERY_WAIT_MS);
    });
    try {
      return await Promise.race([load, bounded]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  /** "Taken from your text", plan changes and plan-only. `snapshot.get` is slow, so the last answer is kept a while. */
  let notesCache: { readonly at: number; readonly value: DiscoveryNotes | null } | null = null;
  let notesPending: Promise<DiscoveryNotes | null> | null = null;
  const discoveryNotes = async (): Promise<DiscoveryNotes | null> => {
    const last = notesCache?.value ?? null;
    if (notesCache && Date.now() - notesCache.at < NOTES_CACHE_MS) return last;
    notesPending ??= client
      .call<unknown>("snapshot.get", {}, { timeoutMs: 30_000 })
      .then(readDiscoveryNotes)
      .catch((error: unknown) => {
        ports.log("rpc.discovery_notes_failed", { error: String(error) });
        return last;
      })
      .then((value) => {
        notesCache = { at: Date.now(), value };
        notesPending = null;
        return value;
      });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bounded = new Promise<DiscoveryNotes | null>((resolve) => {
      timer = setTimeout(() => resolve(last), DISCOVERY_WAIT_MS);
    });
    try {
      return await Promise.race([notesPending, bounded]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  const changed = (): void => {
    notesCache = null;
    discoveryCache = null;
    ports.onChanged?.();
  };

  let savedPlan: { readonly at: number; readonly rejected: boolean } | null = null;
  /** Whether harnessd's saved plan was rejected. Read only when the header would otherwise say Discovering, and cached briefly. */
  const savedPlanRejected = async (): Promise<boolean> => {
    const now = Date.now();
    if (savedPlan && now - savedPlan.at < SAVED_PLAN_CACHE_MS) return savedPlan.rejected;
    // `plan.get` returns the plan section alone (B8). The whole snapshot (`snapshot.get`) runs startup probes, a sandbox
    // probe and the board, and did not answer inside the status bound on a healthy daemon.
    // `noWait`: the stored plan now, not after a running build goes idle (plan.get waits for idle otherwise).
    const details = await bounded(() => client.call<unknown>("plan.get", { noWait: true }, { timeoutMs: 15_000 }), undefined, "saved_plan");
    // No answer keeps the last known one, and is remembered for the cache window: a build keeps the pipeline busy, so
    // asking again on every status would wait the full bound each time.
    if (details === undefined) {
      const kept = savedPlan?.rejected ?? false;
      savedPlan = { at: now, rejected: kept };
      return kept;
    }
    const rejected = planRejectedIn({ sections: { plan: rec(rec(details).plan) } });
    savedPlan = { at: now, rejected };
    return rejected;
  };

  const status = async (): Promise<EfStatus> => {
    const result = await statusRaw();
    // The live failure event first; without one (after a restart, or a missed event) the saved plan says it.
    const live = ports.planningStopped?.() === true;
    const stopped = live || (DISCOVERY_PHASES.has(result.phase) && (await savedPlanRejected()));
    let phase = headerPhase(result.phase, stopped, planWritten && result.stopped == null);
    // A finished plan the owner asked for without code is not waiting for a build.
    if (phase === "plan_preview" && client.connected && result.projectId !== null && (await discoveryNotes())?.planOnly) phase = "plan_only";
    // Busy: the pipe is up but a status step did not answer, so the backend is working, not starting (B8).
    return { ...result, phase, busy: busyNow() };
  };

  let planWritten = false;

  /** Read from harnessd's saved state, so Retry is still offered after a restart or a missed failure event. */
  const stoppedRun = async (): Promise<StoppedRun | null> => {
    try {
      const resume = rec(await bounded(() => client.call("resume.status", {}, { timeoutMs: 15_000 }), {}, "stopped_run"));
      const stage = typeof resume.nextStage === "string" ? resume.nextStage : "";
      // A plan that was written, or tasks already built: what stopped after that is a build.
      planWritten = Array.isArray(resume.completedStages) && resume.completedStages.includes("planning") || Number(resume.completedTaskCount) > 0;
      const error = typeof resume.lastError === "string" && resume.lastError.length > 0 ? resume.lastError : null;
      if (resume.canResume !== true || !PLANNING_STAGES.has(stage) || (resume.interrupted !== true && error === null)) return null;
      return { stage, error };
    } catch (error) {
      ports.log("rpc.resume_status_failed", { error: String(error) });
      return null;
    }
  };

  /** The project's state moved: the next status reads the summary again, or a quick build's end is never shown. */
  let moves = 0;
  const projectMoved = (): void => {
    moves += 1;
    summaryCache = null;
  };

  /** `projects.summary`, reused for a few seconds. */
  const projectsSummary = async (): Promise<Record<string, unknown>> => {
    if (summaryCache && Date.now() - summaryCache.at < SUMMARY_REUSE_MS) return summaryCache.value;
    const movesBefore = moves;
    const summary = rec(await bounded(() => client.call("projects.summary", {}, { timeoutMs: 15_000 }), {}, "summary"));
    // One read before the state moved is not kept.
    if (moves === movesBefore && Array.isArray(summary.projects)) summaryCache = { at: Date.now(), value: summary };
    return summary;
  };

  const statusRaw = async (): Promise<EfStatus> => {
    // A session reopened after a restart has run nothing yet, so the folder's project is not known until asked.
    if (client.connected && ports.projects.projectId === null) await bounded(async () => ports.projects.lookup?.(), undefined, "lookup");
    const base: EfStatus = {
      connected: client.connected,
      directory: ports.directory,
      projectId: ports.projects.projectId,
      title: ports.projects.project?.title ?? null,
      phase: ports.projects.project?.phase ?? null,
      workers: 0,
      needsYou: 0,
      spentMicroUsd: null,
      building: false,
      sequence: client.sequence,
      backend: ports.backend(),
      models: NO_MODELS,
      budget: NO_BUDGET,
    };
    if (!client.connected) return base;
    // The reads are independent, so they run side by side: a cold harnessd answers each slowly, and one after another they added up.
    const hasProject = base.projectId !== null;
    const [models, spend, discovery, stopped, summary] = await Promise.all([
      bounded(modelAccess, NO_MODELS, "models"),
      bounded(budget, NO_BUDGET, "budget"),
      hasProject ? discoveryState() : null,
      hasProject ? stoppedRun() : null,
      hasProject ? projectsSummary() : ({} as Record<string, unknown>),
    ]);
    const withSpend: EfStatus = { ...base, models, budget: spend, spentMicroUsd: Math.round(spend.usdSpent * 1_000_000) || null };
    if (!hasProject) return withSpend;
    try {
      const rows = Array.isArray(summary.projects) ? summary.projects.map(rec) : [];
      const row = rows.find((candidate) => candidate.projectId === withSpend.projectId);
      const m1Degraded = typeof summary.m1Degraded === "string" && summary.m1Degraded.length > 0 ? summary.m1Degraded : null;
      if (!row) return { ...withSpend, discovery, stopped, m1Degraded };
      return {
        ...withSpend,
        title: typeof row.title === "string" ? row.title : withSpend.title,
        phase: typeof row.phase === "string" ? row.phase : withSpend.phase,
        workers: typeof row.workers === "number" ? row.workers : 0,
        needsYou: typeof row.needsYou === "number" ? row.needsYou : 0,
        spentMicroUsd: typeof row.spentMicroUsd === "number" ? row.spentMicroUsd : withSpend.spentMicroUsd,
        building: row.building === true,
        discovery,
        stopped,
        m1Degraded,
      };
    } catch (error) {
      ports.log("rpc.status_failed", { error: String(error) });
      return { ...withSpend, discovery, stopped };
    }
  };

  return {
    status,
    projectMoved,
    retryDaemon: async (): Promise<BackendState> => ports.retryBackend(),
    retryRun: async (input?: unknown) => {
      await ports.ensureProject();
      // Progress and the plan form are posted into the folder's EF sessions, so name the one the click came from.
      const sessionID = rec(input).sessionID;
      if (typeof sessionID === "string" && sessionID.length > 0) ports.projects.noteSession(sessionID);
      // A finished plan is only shown again: that reads the saved plan and calls no model.
      if (rec(input).showPlan === true) {
        const shown = typeof sessionID === "string" ? await ports.showPlan?.(sessionID) : undefined;
        if (!shown) throw new Error("The saved plan could not be shown. Say /retry to run planning again.");
        // One form per plan: a click while it is open posts nothing and says where it is (B8).
        if (shown.shown === "already") {
          return { triggered: false, alreadyShown: true, message: "The plan is already in this chat, above. Press it there to start the build." };
        }
        return { triggered: false, alreadyShown: false, message: "The saved plan is in the chat." };
      }
      try {
        const result = await retryPlanning(client);
        changed();
        return result;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { triggered: false, message: `Planning could not be restarted: ${message}` };
      }
    },
    /**
     * `plan.acceptWarnings`. Forwarded as-is. A daemon without this method rejects the call; that rejection is the result,
     * not a success.
     */
    acceptWarnings: async () => {
      await ports.ensureProject();
      return client.call("plan.acceptWarnings", { wait: false }, { timeoutMs: 30_000 });
    },
    snapshot: async () => {
      await ports.ensureProject();
      return client.call("snapshot.get", {}, { timeoutMs: 30_000 });
    },
    projects: () => client.call("projects.summary", {}, { timeoutMs: 30_000 }),
    setForeground: async (input?: unknown) => {
      await ports.ensureProject();
      const sessionID = rec(input).sessionID;
      if (typeof sessionID === "string" && sessionID.length > 0) {
        // Fire-and-forget: the opening hook makes its own calls and posts into the session; the window does not wait for it.
        void ports.onSessionOpen?.(sessionID).catch((error: unknown) => ports.log("rpc.open_hook_failed", { error: String(error) }));
      }
      const projectId = ports.projects.projectId;
      if (projectId === null) return { foregroundProjectId: null };
      return client.call("projects.setForeground", { projectId });
    },
    acceptRecommended: async () => {
      await ports.ensureProject();
      const result = await ports.discovery.acceptRecommended();
      changed();
      return { accepted: result.accepted, heldMustAsk: result.heldMustAsk, text: result.text };
    },
    setAutopilot: async (input: unknown) => {
      await ports.ensureProject();
      const enabled = rec(input).enabled;
      if (typeof enabled !== "boolean") throw new Error("enabled must be true or false");
      const result = await ports.discovery.setAutopilot(enabled);
      changed();
      return { enabled: result.enabled };
    },
    setStage: async (input: unknown) => {
      await ports.ensureProject();
      const stage = rec(input).stage;
      if (typeof stage !== "string" || !(PROJECT_STAGE_IDS as readonly string[]).includes(stage)) {
        throw new Error(`stage must be one of ${PROJECT_STAGE_IDS.join(", ")}`);
      }
      const result = await ports.discovery.setStage(stage as ProjectStageId);
      changed();
      return result;
    },
    /** `{ target }` replaces the held Canvas or Preview target; `{ target: null }` clears it (P1.3). Never reaches harnessd. */
    setChatTarget: async (input: unknown) => {
      const store = ports.chatTarget;
      if (!store) throw new Error("this folder has no chat target");
      const raw = rec(input).target;
      if (raw === null || raw === undefined) {
        store.clear();
        return { target: null };
      }
      const target = parseSelectTarget(raw);
      if (!target) throw new Error("target must name a Canvas node or a Preview element");
      store.point(target);
      return { target };
    },
    openPanel: async (input: unknown) => {
      const panel = rec(input).panel;
      if (typeof panel !== "string" || !(PANELS as readonly string[]).includes(panel)) {
        throw new Error(`unknown panel: ${String(panel)}`);
      }
      await ports.emitOpenPanel(panel as PanelId);
      return { opened: panel };
    },
    /**
     * The EF Context panel's read: the status, the project's context fill, and every asked discovery question. The fill
     * and the questions fail on their own; each failure is logged and shows as "not reported".
     */
    contextPanel: async (): Promise<EfContextPanel> => {
      const reading = status();
      // With the project already known, the questions are read while the status still is.
      const projectId = ports.projects.projectId ?? (await reading).projectId;
      const files = listProjectFiles(ports.directory);
      const git = insideGitRepo(ports.directory);
      if (projectId === null || !client.connected) return { status: await reading, fill: null, questions: null, files, git };
      const [current, fill, questions, notes] = await Promise.all([
        reading,
        readContextFill(client, projectId).catch((error: unknown) => {
          ports.log("rpc.context_fill_failed", { error: String(error) });
          return null;
        }),
        client.call("discovery.qa", {}, { timeoutMs: 15_000 }).then(readDiscoveryQaEntries, (error: unknown) => {
          ports.log("rpc.discovery_qa_failed", { error: String(error) });
          return null;
        }),
        discoveryNotes(),
      ]);
      return { status: current, fill, questions, notes, files, git };
    },
    /** Answers, or changes the answer of, one discovery question: the `discovery.answer` the Chosen-for-you override uses. */
    changeAnswer: async (input: unknown) => {
      const record = rec(input);
      const criterionId = typeof record.criterionId === "string" ? record.criterionId.trim() : "";
      const freeText = typeof record.freeText === "string" ? record.freeText.trim() : "";
      if (criterionId.length === 0) throw new Error("criterionId is required");
      if (freeText.length === 0) throw new Error("The answer is empty.");
      if (freeText.length > 4_000) throw new Error("The answer is longer than 4000 characters.");
      await ports.ensureProject();
      const result = rec(
        await client.call(
          "discovery.answer",
          { questionId: criterionId, freeText, ...(ports.projects.recentSessionID ? { threadId: ports.projects.recentSessionID } : {}) },
          { timeoutMs: 60_000, opId: opId("answer") },
        ),
      );
      changed();
      return { accepted: result.accepted === true };
    },
    roleModels: () => client.call("models.roles.get", {}),
    setRoleModels: (input: unknown) => client.call("models.roles.set", { roles: rec(input).roles ?? {} }),
    buildCrew: () => client.call("crew.get", {}),
    setBuildCrew: (input: unknown) => client.call("crew.set", { crew: rec(input).crew ?? {} }),
    planningEffort: () => client.call("planning.effort.get", {}),
    setPlanningEffort: (input: unknown) => {
      const record = rec(input);
      return client.call("planning.effort.set", { stage: record.stage, effort: record.effort ?? null });
    },
    setWebLookUp: (input: unknown) => client.call("planning.web.set", { on: rec(input).on }),
    saveKey: async (input: unknown) => {
      const record = rec(input);
      const provider = record.provider;
      const rawKey = record.rawKey;
      const trimmedKey = typeof rawKey === "string" ? rawKey.trim() : "";
      if (typeof provider !== "string" || trimmedKey.length === 0) {
        return { outcome: "failed", message: "Not saved: provider and API key are required." };
      }
      const label = typeof record.label === "string" && record.label.trim().length > 0 ? record.label.trim() : `${provider} key`;
      // Prefer the open folder's project id when one is active (BUG-043). When Settings is opened before any EF project
      // exists in the folder (or from a non-empty folder where ensureProject refuses to create one), fall back to the
      // machine-wide "global" scope instead of failing with an unhandled RPC defect.
      await ports.ensureProject().catch(() => undefined);
      const projectId = ports.projects.projectId ?? "global";
      try {
        const result = rec(await client.call("connections.saveKey", { projectId, label, rawKey: trimmedKey, provider }));
        // Only the outcome and the daemon's readable message go back to the window: never the key, never a vault reference.
        const message = typeof result.message === "string" && result.message.trim().length > 0 ? result.message.trim() : undefined;
        return { outcome: typeof result.outcome === "string" ? result.outcome : "unknown", ...(message ? { message } : {}) };
      } catch (error) {
        const raw = error instanceof Error ? error.message : String(error);
        const safe = raw.replaceAll(trimmedKey, "[redacted]").trim().slice(0, 240);
        return {
          outcome: "failed",
          message: safe.length > 0 ? `Not saved: ${safe}` : "Not saved: could not reach the EF service. Try again.",
        };
      }
    },
    approvePlan: async (input?: unknown) => {
      await ports.ensureProject();
      // Like the chat card: packages are downloaded and the app tried only when the click says so.
      return startBuild(client, rec(input).install === true ? "install" : "");
    },
    /** Allow once or Deny for a shell ask. The daemon refuses an ask that is no longer pending; that error comes back as is. */
    permissionAnswer: async (input: unknown) => {
      const params = rec(input);
      return client.call(
        "build.permissionAnswer",
        { attemptId: params.attemptId, requestId: params.requestId, decision: params.decision },
        { timeoutMs: 15_000 },
      );
    },
    buildControl: async (input: unknown) => {
      await ports.ensureProject();
      const action = rec(input).action;
      if (action === "pause") return client.call("build.pauseAll", {}, { opId: opId("pause") });
      if (action === "stop") return client.call("build.stop", {}, { opId: opId("stop") });
      if (action === "resume") return client.call("build.resume", { action: "Resume" }, { timeoutMs: 120_000 });
      throw new Error(`unknown build action: ${String(action)}`);
    },
  };
}

/** Events that change what the header slot shows; each one schedules a `status` push. */
export function changesStatus(event: HarnessdEvent): boolean {
  return (
    event.type.startsWith("pipeline.") ||
    event.type.startsWith("build.") ||
    event.type === "discovery.card" ||
    event.type === "spend.updated" ||
    event.type === "task.parked" ||
    event.type.startsWith("recovery.")
  );
}
