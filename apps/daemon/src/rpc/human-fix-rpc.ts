import { HumanFixFlowEngine, HumanFixStateDb } from "@ef-harness/integrator";

/**
 * `humanFix.start` and `humanFix.status` (MUST 2, `/fix-myself`). A person takes a task over, edits it, and asks for it to be
 * verified clean. `humanFix.start` runs the integrator's HumanFixFlowEngine for one project: it takes the task over for the
 * person, commits the person's edits with their own git identity and the human-fix trailers, and runs the clean verifier. The
 * result says pass or fail and lists what was checked. Nothing is pushed or merged here.
 */

type EngineOptions = ConstructorParameters<typeof HumanFixFlowEngine>[0];
export type HumanFixVerifier = EngineOptions["verifier"];
type VerifyResult = Awaited<ReturnType<HumanFixVerifier["run"]>>;
type EntryKind = Parameters<HumanFixFlowEngine["takeover"]["enter"]>[0]["entry"];

export interface CheckedStage {
  readonly id: string;
  readonly label: string;
  readonly ok: boolean;
  readonly detail: string | null;
}

export interface HumanFixStartResult {
  readonly status: "pass" | "fail";
  readonly taskId: string;
  readonly commitSha: string;
  readonly checked: readonly CheckedStage[];
  readonly failedCheckIds: readonly string[];
  readonly reason: string;
}

export interface HumanFixStatusResult {
  readonly found: boolean;
  readonly taskId: string;
  readonly state: string | null;
  readonly verificationStatus: string | null;
  readonly humanAuthoredPaths: readonly string[];
  readonly overriddenCheckIds: readonly string[];
}

export interface HumanFixHost {
  /** The project's checkout: the person's edits are made here, and the commit lands here. */
  readonly repo: string;
  /** The human-fix state DB for this project. */
  readonly stateFile: string;
  readonly verifier: HumanFixVerifier;
}

/**
 * The clean verifier used until one is connected to the daemon. It checks nothing and says so, so a fix is never reported as
 * verified without a check having run.
 */
export const unconnectedCleanVerifier: HumanFixVerifier = {
  async run(_taskId: string, commitSha: string): Promise<VerifyResult> {
    return {
      ok: false,
      stages: [
        {
          id: "clean_verifier",
          label: "Clean verification",
          ok: false,
          detail: "No clean verifier is connected to this daemon yet, so nothing was checked.",
        },
      ],
      commitSha,
      author: { name: "", email: "" },
      trailers: {},
    };
  },
};

const notConnected = (what: string) => (): never => {
  throw new Error(`${what} is not connected to this daemon yet`);
};

/** Ports the start and status paths never reach (they belong to the reconcile, override and merge steps). */
function unusedPorts(): Pick<EngineOptions, "slots" | "overlap" | "mergeQueue" | "hintLadder"> {
  return {
    slots: { resolveTaskWorktree: notConnected("Task worktrees") },
    overlap: { findCollidingActiveTask: notConnected("Scope overlap detection") },
    mergeQueue: { enqueueHumanFix: notConnected("The merge queue") },
    hintLadder: { repairStaleCheck: notConnected("The verification hint ladder") },
  };
}

function readTaskId(params: Record<string, unknown>): string {
  const taskId = typeof params.taskId === "string" ? params.taskId.trim() : "";
  if (taskId.length === 0) throw new Error("humanFix needs a taskId");
  return taskId;
}

function stagesOf(stages: readonly { readonly id: string; readonly label: string; readonly ok: boolean; readonly detail?: string }[]): CheckedStage[] {
  return stages.map((stage) => ({ id: stage.id, label: stage.label, ok: stage.ok, detail: stage.detail ?? null }));
}

/** Takes the task over for the person, verifies the edits they made, and reports what was checked. */
export async function runHumanFixStart(host: HumanFixHost, params: Record<string, unknown>): Promise<HumanFixStartResult> {
  const taskId = readTaskId(params);
  const entry: EntryKind = params.entry === "chat" ? "chat_steering" : "card_inspector";
  const message = typeof params.message === "string" && params.message.trim().length > 0 ? params.message.trim() : undefined;
  const paths = Array.isArray(params.paths) ? params.paths.filter((path): path is string => typeof path === "string") : undefined;

  // The verifier's last answer is kept, so a failed verification can still say what was checked.
  let lastVerify: VerifyResult | null = null;
  const recordingVerifier: HumanFixVerifier = {
    run: async (id, sha) => {
      lastVerify = await host.verifier.run(id, sha);
      return lastVerify;
    },
  };
  const engine = new HumanFixFlowEngine({
    repo: host.repo,
    stateFile: host.stateFile,
    mainCheckoutPath: host.repo,
    verifier: recordingVerifier,
    ...unusedPorts(),
  });
  try {
    engine.takeover.enter({ taskId, entry });
    const baseSha = engine.git.revParse("HEAD");
    try {
      await engine.cleanVerifier.verifyAndContinue({
        taskId,
        repo: engine.git,
        baseSha,
        ...(message !== undefined ? { message } : {}),
        ...(paths !== undefined ? { paths } : {}),
      });
      return {
        status: "pass",
        taskId,
        commitSha: engine.git.revParse("HEAD"),
        checked: stagesOf((lastVerify as VerifyResult | null)?.stages ?? []),
        failedCheckIds: [],
        reason: "Every clean check passed.",
      };
    } catch (error) {
      if (error instanceof Error && error.name === "VerificationFailedError") {
        const failedCheckIds = (error as Error & { readonly failedCheckIds?: readonly string[] }).failedCheckIds ?? [];
        return {
          status: "fail",
          taskId,
          commitSha: engine.git.revParse("HEAD"),
          checked: stagesOf((lastVerify as VerifyResult | null)?.stages ?? []),
          failedCheckIds,
          reason: `Failed checks: ${failedCheckIds.join(", ")}.`,
        };
      }
      throw error;
    }
  } finally {
    engine.close();
  }
}

/** What the state DB says about one task. A task the DB does not know reads as not found, not as an error. */
export function runHumanFixStatus(host: Pick<HumanFixHost, "stateFile">, params: Record<string, unknown>): HumanFixStatusResult {
  const taskId = readTaskId(params);
  const state = HumanFixStateDb.open(host.stateFile);
  try {
    const task = state.getTask(taskId);
    if (!task) {
      return { found: false, taskId, state: null, verificationStatus: null, humanAuthoredPaths: [], overriddenCheckIds: [] };
    }
    return {
      found: true,
      taskId,
      state: task.state,
      verificationStatus: task.verificationStatus || null,
      humanAuthoredPaths: [...task.humanAuthoredPaths],
      overriddenCheckIds: [...task.overriddenCheckIds],
    };
  } finally {
    state.close();
  }
}
