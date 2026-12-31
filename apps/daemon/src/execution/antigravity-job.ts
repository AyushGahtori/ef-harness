/**
 * The whole-task path to `agy`: the attempt's own MCP tools, and the jobs outside the plan that change files (a merge
 * conflict, wiring, a repair, a quick change). Each is one whole job on a folder, never one step of EF's worker.
 */
import crypto from "node:crypto";
import type { GitWorkspace } from "@ef-harness/planner";
import { acp as runtimeAcp } from "@ef-harness/runtime-adapters";
import { ANTIGRAVITY_OFF } from "../connections/cli-antigravity-policy.js";
import { CliTurnError } from "../connections/cli-structured-turn.js";
import { readConnectionRouting } from "../connections/routing-settings.js";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";
import {
  antigravityBuild,
  antigravityChosenForWorkers,
  readAntigravityConversation,
  refuseAntigravity,
  type AntigravityConversation,
} from "./antigravity-build.js";
import { closeCheckSandbox } from "./build-coordinator-verify.js";
import type { BuildCoordinator } from "./build-coordinator.js";
import { recordReportedSpend } from "./coding-run.js";
import { grantDependency, registerDependencyHost } from "./dependency-grant.js";
import { dispatchForeignRuntimeAttempt, type ForeignRuntimeDispatchInput } from "./foreign-runtime-registry.js";
import { createWorkerKnowledge, fileWorkerNote, recordDependencyRequest, recordWorkerAssumption } from "./worker-tools.js";

interface Attempt {
  readonly git: GitWorkspace;
  readonly taskId: string;
  readonly featureId: string;
  readonly attemptId: string;
  readonly worktreePath: string;
  readonly writeScope: readonly string[];
}

/** The note and package tools of EF's own worker, for the one attempt that holds the lease. */
export function antigravityTools(self: BuildCoordinator, runtime: ActiveProjectRuntime, attempt: Attempt) {
  const { stateDb } = runtime;
  const { taskId, featureId, attemptId } = attempt;
  registerDependencyHost(self, runtime);
  let blocked: string | null = null;
  const note = (subject: string, detail: string): void => void fileWorkerNote(stateDb, { taskId, subject, detail, now: Date.now() });
  const filed = () => ({ mailboxId: `note-${crypto.randomBytes(4).toString("hex")}` });
  const tools = [
    "kb.get",
    "kb.search",
    "harness.run",
    "harness.read_result",
    "harness.request_dependency",
    "harness.record_assumption",
    "harness.ask_owner",
    "harness.dispute_test",
    "harness.flag_blocked",
  ] as const;
  const ports: NonNullable<Parameters<typeof runtimeAcp.createAttemptToolbox>[0]["ports"]> = {
    dependencyIntents: {
      async append(intent) {
        const answer = await grantDependency(
          { ...attempt, stateDb },
          { packageName: intent.packageName, version: intent.versionRange, reason: intent.rationale, dev: intent.devOnly },
          recordDependencyRequest,
        );
        return { intentId: answer.summary, ok: answer.ok, message: answer.message };
      },
    },
    assumptions: {
      async record({ topic, assumption, impact, kbQuery }) {
        const result = recordWorkerAssumption(stateDb, { taskId, attemptId, feature: featureId, topic, assumption, impact, kbQuery: kbQuery ?? null, now: Date.now() });
        self.emit([{ type: "assumption.recorded", payload: { taskId, featureId, topic, assumption, impact, code: result.code } }]);
        return { ok: result.ok, message: result.message };
      },
    },
    askOwner: {
      async askOwner({ question }) {
        note(question, question);
        const related = createWorkerKnowledge(stateDb, { attemptId, defaultFeature: featureId }).lookup({ query: question }).slice(0, 3);
        const message = [
          "Question saved for the owner (they do not answer mid-attempt). Review any related authoritative records below first. For an unstated low/medium detail, call harness.record_assumption. For a high-impact unknown (auth, billing, security, data deletion), call harness.flag_blocked instead of guessing.",
          ...related.map((record) => `Related record ${record.id} (${record.kind}): ${record.title}. ${record.text}`),
        ].join("\n");
        return { ...filed(), message };
      },
    },
    disputeTest: {
      async disputeTest({ checkId, counterexample }) {
        note(`Disputed check ${checkId}`, counterexample);
        return filed();
      },
    },
    blocked: {
      async flagBlocked({ reason }) {
        blocked = reason.trim() || "blocked";
        note(`Blocked: ${blocked}`, blocked);
        return { alertId: filed().mailboxId };
      },
    },
  };
  return { tools, ports, blocked: (): string | null => blocked };
}

/** What a dispatch needs besides the brief and the folder. */
export function antigravityDispatch(
  self: BuildCoordinator,
  job: {
    readonly taskId: string;
    readonly conversation: AntigravityConversation | null;
    readonly followUp: string;
    readonly onConversation: (conversation: AntigravityConversation) => void;
  },
): Pick<ForeignRuntimeDispatchInput, "antigravityOptIn" | "antigravity"> {
  const broker = self.opts.getBroker();
  return {
    antigravityOptIn: antigravityChosenForWorkers(self),
    antigravity: {
      conversation: job.conversation,
      followUp: job.followUp,
      maxConcurrency: broker ? readConnectionRouting(broker).connectionDefaults["cli:antigravity"]?.maxConcurrency : undefined,
      signal: AbortSignal.any([self.stopSignal(), antigravityBuild(self).abort.signal]),
      onConversation: job.onConversation,
      onToolStep: (model, name, args) => self.opts.onToolCall?.({ taskId: job.taskId, model, name, args }),
    },
  };
}

/** Why no `agy` may be given a job now, or null. */
export function antigravityUnusable(self: BuildCoordinator): string | null {
  return antigravityBuild(self).refused ?? (antigravityChosenForWorkers(self) ? null : ANTIGRAVITY_OFF);
}

/** Why Antigravity is over for this build, or null when the error was only a failed turn. */
export function antigravityStopped(self: BuildCoordinator, error: unknown): string | null {
  const kind = error instanceof CliTurnError ? error.failureClass : null;
  if (kind === "quota_exhausted" || kind === "account_refused" || kind === "auth_required" || kind === "binary_not_found") {
    refuseAntigravity(self, `EF stopped using Antigravity for this build. ${(error as Error).message}`);
  }
  return antigravityBuild(self).refused;
}

/**
 * One job outside the plan, in its own folder. It continues the task's saved conversation when there is one, and never
 * replaces it. `stop` says why Antigravity cannot be used; any other failed turn is thrown.
 */
export async function runAntigravityJob(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  job: Attempt & {
    readonly baseCommit: string;
    readonly title: string;
    readonly brief: string;
    readonly connection: ForeignRuntimeDispatchInput["connection"];
    readonly runRefused?: string;
  },
): Promise<{ readonly stop: string | null; readonly blocked: string | null }> {
  const unusable = antigravityUnusable(self);
  if (unusable !== null) return { stop: unusable, blocked: null };
  const sandbox = await self.createCheckSandbox(runtime);
  try {
    const toolbox = antigravityTools(self, runtime, job);
    const lease = await runtimeAcp.openAttemptMcpLease({
      projectId: runtime.projectId,
      taskId: job.taskId,
      attemptId: job.attemptId,
      epoch: 1,
      worktreePath: job.worktreePath,
      baseCommit: job.baseCommit,
      goal: job.title,
      writeScope: job.writeScope,
      tools: toolbox.tools,
      dependencies: runtimeAcp.createAttemptToolbox({
        stateDb: runtime.stateDb,
        projectId: runtime.projectId,
        taskId: job.taskId,
        attemptId: job.attemptId,
        epoch: 1,
        worktreePath: job.worktreePath,
        engine: sandbox.engine,
        artifacts: sandbox.artifacts,
        ports: toolbox.ports,
        ...(job.runRefused === undefined ? {} : { runRefused: job.runRefused }),
      }),
    });
    const brief = `${job.brief}\n\nYou have no submit tool: where this says to submit, stop.`;
    const followUp = `This is a new job, in a different copy of the project: the folder you are in now. Use paths relative to it and read a file again before you change it.\n\n${brief}\n\nWrite scope: ${job.writeScope.join(", ")}. Edit only files within the write scope, then stop.`;
    try {
      await dispatchForeignRuntimeAttempt({
        runtime: "antigravity",
        ...antigravityDispatch(self, {
          taskId: job.taskId,
          conversation: readAntigravityConversation(runtime, job.taskId),
          followUp,
          onConversation: () => undefined,
        }),
        attemptId: job.attemptId,
        taskId: job.taskId,
        worktreePath: job.worktreePath,
        configDir: job.worktreePath,
        brief,
        writeScope: job.writeScope,
        mustChecklist: [job.title],
        pinnedBaseCommitSha: job.baseCommit,
        connection: job.connection,
        mcp: { url: lease.url, bearerToken: lease.bearerToken },
        openCodeBinaryPath: "",
        openCodeJobs: self.jobs,
        onBilled: (spend) =>
          recordReportedSpend(runtime, { featureId: job.featureId, taskId: job.taskId, tool: "antigravity", model: job.connection.model, at: self.now() }, spend),
      });
    } catch (error) {
      if (self.paused || self.stopped) return { stop: null, blocked: null };
      const stop = antigravityStopped(self, error);
      if (stop === null) throw error;
      return { stop, blocked: null };
    } finally {
      await lease.close();
    }
    return { stop: null, blocked: toolbox.blocked() };
  } finally {
    closeCheckSandbox(self, sandbox);
  }
}
