import type { Rpc } from "@opencode/plugin/rpc";

/**
 * The typed contract between the EF plugin's server part (inside the OpenCode sidecar, one instance per project
 * folder) and its GUI and TUI parts (plan section 7, `src/rpc.ts`). The GUI calls it with
 * `ctx.client.rpc(EfRpc).<method>(input, { location: { directory } })`, so each call reaches the instance of the
 * session's folder and acts on that folder's EF project.
 *
 * Schemas are JSON Schema so the contract carries no runtime dependency into the GUI bundle; inputs are checked again
 * on the server side (`server/rpc-handlers.ts`) and by harnessd. It is a plain object checked against
 * `Rpc.PortableDefinition` at compile time (what `Rpc.define` returns unchanged), so the server bundle, the GUI bundle
 * and the TUI need no runtime import from `@opencode/plugin/rpc`.
 */
const anything = {} as const;
const object = { type: "object" } as const;

export const PANELS = ["center", "office", "board", "canvas", "spec-plan", "preview", "ship", "diagnostics", "projects", "xray", "combination", "swarm", "connections"] as const;
export type PanelId = (typeof PANELS)[number];

export const EfRpc = {
  id: "ef-harness",
  methods: {
    /** Connection, backend launch state, model access, budget, this folder's project: what the header, banner, gate and pill show. */
    status: { input: anything, output: anything },
    /** Launches harnessd again through the real launch path. Joins a launch already in flight; never starts two. */
    retryDaemon: { input: anything, output: anything },
    /** harnessd `plan.retry`: a stopped planning run continues from its saved work. */
    retryRun: { input: anything, output: anything },
    /**
     * harnessd `plan.acceptWarnings`: keep a stopped plan whose remaining gaps are only G4 or G5.
     * The daemon may not handle this yet. The plugin forwards the call and does not treat a missing method as success.
     */
    acceptWarnings: { input: anything, output: anything },
    /** harnessd `snapshot.get` for this folder's project. */
    snapshot: { input: anything, output: anything },
    /** harnessd `projects.summary`: every EF project, for sidebar badges and All projects. */
    projects: { input: anything, output: anything },
    /** Makes this folder's project harnessd's foreground (an OpenCode session switch). */
    setForeground: { input: anything, output: anything },
    /** Asks the GUI to show an EF panel (`/office`, `/board`, …): emits `openPanel`. */
    openPanel: { input: object, output: anything },
    /** harnessd `models.roles.get`. */
    roleModels: { input: anything, output: anything },
    /** harnessd `models.roles.set {roles}`. */
    setRoleModels: { input: object, output: anything },
    /** harnessd `crew.get`: agents at once, and the model and thinking level per task level. */
    buildCrew: { input: anything, output: anything },
    /** harnessd `crew.set {crew}`. */
    setBuildCrew: { input: object, output: anything },
    /** harnessd `planning.effort.get`: each planning stage's thinking level, its default, and the levels on offer. */
    planningEffort: { input: anything, output: anything },
    /** harnessd `planning.effort.set {stage, effort}`: `effort: null` goes back to the stage's default. */
    setPlanningEffort: { input: object, output: anything },
    /** harnessd `planning.web.set {on}`: the web look-up switch. */
    setWebLookUp: { input: object, output: anything },
    /** Phase A key hand-off: harnessd `connections.saveKey` into its vault. The key never comes back out. */
    saveKey: { input: object, output: anything },
    /** The explicit Start build click: `plan.approveStart` then `build.start`. */
    approvePlan: { input: anything, output: anything },
    /** `{ action: "pause" | "stop" | "resume" }` for this folder's build. */
    buildControl: { input: object, output: anything },
    /** Accept every recommended answer in the open batch (must-ask questions stay open): the same call as `/accept`. */
    acceptRecommended: { input: anything, output: anything },
    /** `{ enabled }`: turns Autopilot on or off (`discovery.autopilot`). Off stops it before its next decision. */
    setAutopilot: { input: object, output: anything },
    /** `{ stage: "prototype" | "mvp" | "production" }`: the project stage (`discovery.setStage`). */
    setStage: { input: object, output: anything },
    /**
     * `{ target }`: the Canvas node or Preview element the next chat message is about (P1.3); `{ target: null }` clears
     * it. The server part keeps one target per folder, and `chat.send` carries it as `selectTarget`.
     */
    setChatTarget: { input: object, output: anything },
    /** Allow once or Deny for a shell ask of this folder's build: `{ attemptId, requestId, decision }`. */
    permissionAnswer: { input: object, output: anything },
    /** The EF Context panel: this folder's status, the context fill, and every asked discovery question with its answer. */
    contextPanel: { input: anything, output: anything },
    /** `{ criterionId, freeText }`: answers a discovery question, or changes the answer it settled on (harnessd `discovery.answer`). */
    changeAnswer: { input: object, output: anything },
  },
  events: {
    /** The folder's status changed (connection, phase, workers, spend, backend launch, budget). */
    status: { schema: object },
    /** A harnessd event the GUI mirrors (milestones). */
    milestone: { schema: object },
    /** This folder's project needs the person: the GUI raises a desktop notification. */
    needsYou: { schema: object },
    /** The shell asks of this folder's build that wait for an answer: `{ projectId, cards }`. */
    permissionCards: { schema: object },
    /** Show an EF panel in the session of this folder. */
    openPanel: { schema: object },
    /** Open the EF Harness settings page (a model choice, from the park form). */
    openSettings: { schema: object },
    /** The planning-repair block under the header: passes, gaps, files, and the stop card. */
    planningRepair: { schema: object },
  },
} as const satisfies Rpc.PortableDefinition;

export type EfRpcDefinition = typeof EfRpc;

/** Where the plugin's harnessd launch stands. `idle` before the first attempt; `retrying` while an attempt is in flight after a failure or waiting for its backoff. */
export type BackendStateName = "idle" | "starting" | "retrying" | "ready" | "failed";

/** Why a launch failed, in terms the banner can explain. */
export type LaunchFailureCode = "missing_node" | "missing_entry" | "port_busy" | "timeout" | "spawn_failed" | "profile_mismatch" | "newer_data" | "unknown";

export interface BackendState {
  readonly state: BackendStateName;
  /** Launch attempts made so far, manual retries included. */
  readonly attempt: number;
  /** Automatic attempts allowed in a row before the banner waits for a manual Retry. */
  readonly maxAutoAttempts: number;
  /** The last failure, in plain words; null while healthy. */
  readonly reason: string | null;
  readonly code: LaunchFailureCode | null;
  /** Epoch ms of the next automatic attempt; null when none is scheduled. */
  readonly nextRetryAt: number | null;
  /** False after a missing binary or after the automatic attempts ran out: only a manual Retry starts again. */
  readonly autoRetry: boolean;
  /** While starting: the step the daemon is in, in words ("Opening databases…"). */
  readonly step?: string;
}

/** Whether this folder's model setup is usable. `known` is false until the first answer, so the gate never flickers. */
export interface ModelAccess {
  readonly known: boolean;
  /** Role models chosen in EF settings. */
  readonly roleModels: number;
  /** Saved connections (API keys and subscriptions) in harnessd's vault. */
  readonly connections: number;
}

export interface BudgetStatus {
  readonly usdSpent: number;
  /** Null means no limit. A limit of zero also reads as no limit, never as exceeded. */
  readonly usdLimit: number | null;
  /** Subscription allowance pacing, 0 to 100; null when there is no pacing data for the connection. */
  readonly allowancePct: number | null;
  readonly parked: boolean;
  readonly parkedReason: "project_budget" | "daily_spend" | null;
}

export const PROJECT_STAGE_IDS = ["prototype", "mvp", "production"] as const;
export type ProjectStageId = (typeof PROJECT_STAGE_IDS)[number];

/** The discovery controls of this folder's project: the stage, Autopilot, and what "accept recommended" covers. */
export interface DiscoveryState {
  readonly stage: ProjectStageId;
  readonly stageLabel: "Prototype" | "MVP" | "Production";
  readonly autopilot: {
    readonly enabled: boolean;
    readonly halted: boolean;
    readonly haltReason: string | null;
    readonly remainingBlockers: number;
  };
  readonly batchId: string | null;
  /** Open questions in the current batch that are not must-ask. */
  readonly recommendedOpen: number;
  /** Open must-ask questions: accept-all leaves these open. */
  readonly mustAskOpen: number;
}

export interface EfStatus {
  readonly connected: boolean;
  readonly directory: string;
  readonly projectId: string | null;
  readonly title: string | null;
  readonly phase: string | null;
  readonly workers: number;
  readonly needsYou: number;
  readonly spentMicroUsd: number | null;
  readonly building: boolean;
  readonly sequence: number;
  readonly backend: BackendState;
  readonly models: ModelAccess;
  readonly budget: BudgetStatus;
  /** Null or absent until harnessd answers for this project's discovery. */
  readonly discovery?: DiscoveryState | null;
  /** Set while a planning run is stopped short of a result and can continue from its saved work. */
  readonly stopped?: StoppedRun | null;
  /** True while the pipe is up but harnessd did not answer a status read lately: the backend is busy, not starting (B8). */
  readonly busy?: boolean;
  /** Set when the daemon started with a damaged m1 database. Projects still open. */
  readonly m1Degraded?: string | null;
}

export interface StoppedRun {
  readonly stage: string;
  /** Null when the run was cut off (a crash or restart) rather than failed. */
  readonly error: string | null;
}

/** One discovery question that has been asked, as the EF Context panel lists it. */
export interface DiscoveryQaEntry {
  /** The criterion the question settles. Pass it back as `criterionId` to change the answer. */
  readonly criterionId: string;
  readonly question: string;
  /** The chosen option's label, or the typed value; empty while the question waits. */
  readonly answer: string;
  readonly status: string;
  /** How the answer was settled: explicit, delegated, defaulted and so on; null when unknown. */
  readonly basis: string | null;
  readonly recommended: boolean;
  /** Autopilot, delegation or a default chose it, not the person. */
  readonly chosenForYou: boolean;
  readonly mustAsk: boolean;
  /** "message": read out of the person's own message, so no question was put to them. Absent from an older harnessd. */
  readonly source?: "asked" | "message";
  /** "Taken from your text": the file, or "your message", the answer was read from. */
  readonly fromText?: string;
}

/** An answer read out of the owner's long text or documents, with the words it came from. */
export interface TakenFromText {
  /** Pass it back as `criterionId` to change the answer. */
  readonly criterionId: string;
  readonly criterionLabel: string;
  readonly value: string;
  readonly from: string;
  readonly quote: string;
}

/** A change asked for while planning: waiting until a finished plan has it. */
export interface PlanChange {
  readonly id: string;
  readonly text: string;
  readonly state: "waiting" | "used";
}

export interface DiscoveryNotes {
  /** The owner asked for a plan and no code, and has not started a build. */
  readonly planOnly: boolean;
  readonly takenFromText: readonly TakenFromText[];
  readonly planChanges: readonly PlanChange[];
}

/** The EF Context panel's data for one folder. `fill` and `questions` are null when harnessd could not answer for them. */
export interface EfContextPanel {
  readonly status: EfStatus;
  /** The project context fill, 0 to 1: the Reef's "Bottle fill". Null until the swarm log has one. */
  readonly fill: number | null;
  readonly questions: readonly DiscoveryQaEntry[] | null;
  /** Null or absent when harnessd could not answer. */
  readonly notes?: DiscoveryNotes | null;
  /** The files EF created in the folder, relative to it. */
  readonly files?: readonly string[];
  /** True when the folder is inside a git repository, so OpenCode's Review tab can show changes. */
  readonly git?: boolean;
}

export interface NeedsYouNotice {
  readonly projectId: string;
  readonly title: string;
  readonly reason: string;
  readonly text: string;
  readonly sessionID: string | null;
}
