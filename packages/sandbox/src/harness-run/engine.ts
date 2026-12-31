import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createProcessRunner, type CommandRunner } from "../tier-c-d-selector/command-runner.js";
import { sealedTempPathOf, type IsolationResolver as IsolationTierSelector } from "../worktree-isolation/selector.js";
import type { CommandSpec, SandboxLaunchSpec, SandboxTierProvider } from "../tier-c-d-selector/types.js";
import { LocalArtifactManager } from "./artifacts.js";
import { CommandOutputCapture } from "./capture.js";
import { CommandPolicyEvaluator, type PolicySegment } from "./command-policy.js";
import {
  DEFAULT_MAX_ARTIFACT_BYTES,
  DEFAULT_MEMORY_BYTES,
  DEFAULT_PROCESS_LIMIT,
  DEFAULT_TIMEOUT_MS,
} from "./constants.js";
import { resolveContainedCwd, resolveInsideWorktree } from "./cwd.js";
import { MemoryDenialLogger } from "./denial-log.js";
import { buildScrubbedEnv, markNodeModulesReadOnly } from "./env.js";
import { CommandDeniedError, CommandLaunchError, CwdEscapeDeniedError, SandboxTierHoldError } from "./errors.js";
import { computeFailureFingerprint } from "./fingerprint.js";
import { WarmExecutionPool } from "./pool.js";
import { StreamingSecretRedactor } from "./redactor.js";
import { serverRejectionHint } from "./server-hint.js";
import {
  buildChainSegments,
  guardBlockReason,
  isBuildTool,
  missingPnpmNote,
  packageScriptLaunch,
  projectToolLaunch,
} from "./package-manager.js";
import { OutputSummarizer } from "./summarizer.js";
import { InMemoryLocalTracer, TelemetryDb } from "./telemetry.js";
import type {
  ArtifactManager,
  DenialLogger,
  JobLimits,
  LocalTracer,
  RunGuard,
  SandboxTier,
  SandboxTierSelector,
  SandboxedCommandRequest,
  SandboxedCommandResult,
  TelemetrySink,
  TerminationReason,
} from "./types.js";

export interface HarnessRunEngineDeps {
  /** Files of the app's own that node may load from outside the attempt folder, pinned by path and content. */
  readonly trustedNodeFiles?: readonly string[];
  readonly selector?: SandboxTierSelector;
  readonly isolation?: IsolationTierSelector;
  readonly artifacts?: ArtifactManager;
  readonly tracer?: LocalTracer;
  readonly denialLog?: DenialLogger;
  readonly telemetry?: TelemetrySink;
  readonly artifactRoot?: string;
  readonly telemetryDbPath?: string;
  /**
   * A command the Windows guard stopped is run once more without it, in the same folder, under the same command policy
   * and time limit, with a scrubbed environment. Only for code that holds the person's consent to run the project's
   * code with their own rights. It is set here and nowhere else: no request, project file or model can turn it on.
   */
  readonly unguardedFallback?: boolean;
  /** Starts a command that runs on the host. A test passes its own. */
  readonly hostRunner?: CommandRunner;
}

function commandTextOf(command: string | readonly string[]): string {
  return typeof command === "string" ? command : command.join(" ");
}

/** One start of a command: the whole command, or one segment of a chain of build tools. */
interface ChainUnit {
  /** The command as the caller wrote it (the whole text), or one segment's words. Keys the guard's stopped map. */
  readonly command: string | readonly string[];
  /** The argv the command policy checked for this unit. */
  readonly policyArgv: readonly string[];
  /** The argv as it starts on Windows, before the guard's rewrite. */
  readonly argv: readonly string[];
  readonly useShell: boolean;
}

/** What a provider or the host runner returned for one unit. */
interface UnitOutput {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut?: boolean;
}

const GUARD_RANK: Readonly<Record<RunGuard, number>> = { C: 0, low: 1, none: 2 };

/** Said in the command's error output, so it is worded for the agent that reads it. */
const LOW_GUARD_NOTE = "\nEF: ran in the sandbox's compatibility mode, which lets tools start helper programs.\n";

function safeId(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned.length > 0 ? cleaned.slice(0, 80) : "attempt";
}

export class HarnessRunEngine {
  private readonly selector: SandboxTierSelector;
  private readonly artifacts: ArtifactManager;
  private readonly tracer: LocalTracer;
  private readonly denialLog: DenialLogger;
  private readonly telemetry: TelemetrySink;
  private readonly policy: CommandPolicyEvaluator;
  private readonly ownsTelemetry: boolean;
  private readonly pool: WarmExecutionPool | null;
  private readonly isolation: IsolationTierSelector | null;
  private readonly unguardedFallback: boolean;
  private readonly hostRunner: CommandRunner;
  /**
   * Commands the strict guard stopped, per attempt and folder. They start in the low guard from then on. The value is
   * the line that showed the low guard stopped them too, or null.
   */
  private readonly stopped = new Map<string, string | null>();

  constructor(deps: HarnessRunEngineDeps = {}) {
    this.policy = new CommandPolicyEvaluator(deps.trustedNodeFiles);
    this.pool = deps.selector === undefined ? new WarmExecutionPool() : null;
    this.selector = deps.selector ?? this.pool ?? new WarmExecutionPool();
    this.isolation = deps.isolation ?? null;
    this.unguardedFallback = deps.unguardedFallback === true;
    this.hostRunner = deps.hostRunner ?? createProcessRunner();
    this.artifacts =
      deps.artifacts ??
      new LocalArtifactManager(
        deps.artifactRoot ?? process.env.EF_HARNESS_ARTIFACT_ROOT ?? path.join(os.tmpdir(), "ef-harness-artifacts"),
      );
    this.tracer = deps.tracer ?? new InMemoryLocalTracer();
    this.denialLog = deps.denialLog ?? new MemoryDenialLogger();
    if (deps.telemetry !== undefined) {
      this.telemetry = deps.telemetry;
      this.ownsTelemetry = false;
    } else {
      this.telemetry = new TelemetryDb(
        deps.telemetryDbPath ??
          process.env.EF_HARNESS_TELEMETRY_DB ??
          path.join(os.tmpdir(), "ef-harness-telemetry", "telemetry.db"),
      );
      this.ownsTelemetry = true;
    }
  }

  async executeSandboxedCommand(request: SandboxedCommandRequest): Promise<SandboxedCommandResult> {
    const started = performance.now();
    const span =
      request.traceParentId !== undefined
        ? this.tracer.startSpan("harness.run", request.traceParentId)
        : this.tracer.startSpan("harness.run");
    // Stays "none" when the command is refused before any tier binds (there is no unsandboxed path).
    let tier: SandboxTier | "none" = "none";
    let mode = "own_loop";
    try {
      const result = await this.run(request, (binding) => {
        tier = binding.tier;
        mode = binding.mode;
      });
      span.end(result.exitCode === 0 && !result.timedOut && !result.outputLimitExceeded ? "ok" : "error", {
        tier: result.tier,
        mode: result.mode,
        durationMs: result.durationMs,
        exitCode: result.exitCode,
        peakMemoryBytes: result.peakMemoryBytes,
        truncated: result.truncated,
        omittedLines: result.omittedLines,
        artifactId: result.artifactId,
      });
      return result;
    } catch (error) {
      const redactor = new StreamingSecretRedactor(request.secrets ?? []);
      span.end("error", {
        tier,
        mode,
        durationMs: Math.max(0, performance.now() - started),
        exitCode: -1,
        peakMemoryBytes: 0,
        truncated: false,
        omittedLines: 0,
        artifactId: "",
        message: redactor.redact(error instanceof Error ? error.message : String(error)),
      });
      throw error;
    }
  }

  close(): void {
    if (this.ownsTelemetry) this.telemetry.close();
    this.pool?.close();
  }

  private async run(
    input: SandboxedCommandRequest,
    bind: (binding: { tier: SandboxTier; mode: SandboxedCommandResult["mode"] }) => void,
  ): Promise<SandboxedCommandResult> {
    // A sealed attempt folder always runs with its own temp folder, which is what puts it under the guard.
    const sealedTemp = sealedTempPathOf(input.worktreePath);
    const request = sealedTemp === null ? input : { ...input, attemptTempDir: sealedTemp };
    const started = performance.now();
    const commandId = randomBytes(8).toString("hex");
    const text = commandTextOf(request.command);
    const safeCommand = new StreamingSecretRedactor(request.secrets ?? []).redact(text);
    const at = new Date().toISOString();
    let cwd: string;
    try {
      cwd = resolveContainedCwd(request.worktreePath, request.cwd);
    } catch (error) {
      if (error instanceof CwdEscapeDeniedError) {
        this.denialLog.logDenial({
          rule: error.rule,
          reason: error.reason,
          command: safeCommand,
          attemptId: request.attemptId,
          at,
        });
      }
      throw error;
    }
    const decision = this.policy.evaluate({
      command: request.command,
      worktreePath: request.worktreePath,
      cwd,
    });
    if (!decision.allowed) {
      for (const denial of decision.denials) {
        this.denialLog.logDenial({
          rule: denial.rule,
          reason: denial.reason,
          command: safeCommand,
          attemptId: request.attemptId,
          at,
        });
      }
      const first = decision.denials[0];
      throw new CommandDeniedError(first?.rule ?? "not_allowlisted", first?.reason ?? "command denied");
    }
    // Checked as written above; started the way Windows can start it.
    const segments = decision.segments.map(startableOnWindows);
    const slot = await this.selector.acquire({
      priority: request.priority ?? "worker",
      attemptId: request.attemptId,
    });
    const limits: JobLimits = {
      memoryBytes: request.memoryBytes ?? DEFAULT_MEMORY_BYTES,
      activeProcessLimit: request.processLimit ?? DEFAULT_PROCESS_LIMIT,
      killOnJobClose: true,
      timeoutMs: request.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    };
    let reportedTier: SandboxTier;
    let reportedMode = slot.mode;
    let reportedGuard: RunGuard | undefined;
    let ranUnguarded: string | undefined;
    try {
      const resolved = await this.resolveIsolation(request, commandId, segments);
      markNodeModulesReadOnly(request.worktreePath);
      const attemptTemp =
        request.attemptTempDir ?? path.join(os.tmpdir(), "ef-harness-attempts", safeId(request.attemptId));
      fs.mkdirSync(attemptTemp, { recursive: true });
      const summarizer = new OutputSummarizer();
      const capture = new CommandOutputCapture(
        request.maxArtifactBytes ?? DEFAULT_MAX_ARTIFACT_BYTES,
        request.secrets ?? [],
        summarizer,
        (event) => this.telemetry.writeProgress(request.attemptId, event),
        commandId,
      );
      let run: {
        readonly exitCode: number;
        readonly timedOut: boolean;
        readonly oomKilled: boolean;
        readonly peakMemoryBytes: number;
        readonly outputLimitExceeded: boolean;
        readonly terminationReason: TerminationReason;
      };
      if (resolved?.provider || resolved?.direct === true) {
        // On Windows a chain of build tools (`pnpm run lint && pnpm run typecheck`) is started one segment at a time, each
        // as a single command is started, because the command shell cannot run it under the guard. Any other command is
        // one unit, exactly as before.
        const chain = process.platform === "win32" ? buildChainSegments(decision.segments, request.worktreePath) : null;
        const units: readonly ChainUnit[] =
          chain !== null
            ? chain.map((segment) => ({
                command: segment.argv,
                policyArgv: segment.argv,
                argv: startableOnWindows(segment).argv,
                useShell: false,
              }))
            : [
                {
                  command: request.command,
                  policyArgv: decision.segments[0]?.argv ?? [],
                  argv: segments[0]?.argv ?? [],
                  useShell: segments.length !== 1 || (segments[0]?.redirects.length ?? 0) > 0,
                },
              ];
        const signalPart = request.signal !== undefined ? { signal: request.signal } : {};
        const runUnit = async (
          unit: ChainUnit,
          timeoutMs: number,
        ): Promise<{ readonly output: UnitOutput; readonly guard?: RunGuard; readonly unguarded?: string }> => {
          const text = commandTextOf(unit.command);
          let argv = unit.argv;
          if (resolved.guard === "C" && process.platform === "win32" && !unit.useShell) {
            // From the command as the policy checked it: the guard's PATH has no npm.cmd or pnpm.cmd.
            argv = packageScriptLaunch(unit.policyArgv, request.worktreePath) ?? argv;
            // The guard's PATH has no `node`; this is the Node the engine itself runs on.
            const [file, ...args] = argv;
            if (/^node(\.exe)?$/i.test(file ?? "")) argv = [process.execPath, ...args];
          }
          const ownTool = unit.useShell ? null : projectToolLaunch(unit.policyArgv, request.worktreePath);
          if (ownTool !== null) argv = ownTool;
          const commandSpec: CommandSpec = unit.useShell
            ? {
                commandId,
                executable: process.platform === "win32" ? "cmd.exe" : "sh",
                args: process.platform === "win32" ? ["/d", "/s", "/c", text] : ["-c", text],
                timeoutMs,
                ...signalPart,
              }
            : {
                commandId,
                executable: argv[0] ?? text,
                args: argv.slice(1),
                timeoutMs,
                ...signalPart,
              };
          const stoppedKey = JSON.stringify([request.attemptId, request.worktreePath, unit.command]);
          // A worker names its own commands. Only a build tool may leave the guard for it, never a file it just wrote.
          const mayLeaveGuard = this.unguardedFallback && (request.priority !== "worker" || isBuildTool(unit.command));
          const known = resolved.guard === "C" ? this.stopped.get(stoppedKey) : undefined;
          // The command as the policy checked it, on the host: a scrubbed environment and its own temp folder.
          const runWithoutGuard = async (reason: string): Promise<UnitOutput> => {
            console.warn(
              `[harness] ran without the sandbox, which had blocked it: attempt ${safeId(request.attemptId)}, ${new StreamingSecretRedactor(request.secrets ?? []).redact(text).slice(0, 200)} (${reason})`,
            );
            const env = buildScrubbedEnv(process.env, path.join(os.tmpdir(), "ef-harness-attempts", safeId(request.attemptId)));
            env.NoDefaultCurrentDirectoryInExePath = "1";
            const direct = ownTool ?? unit.argv;
            const output = await this.hostRunner.run(
              unit.useShell ? commandSpec.executable : (direct[0] ?? text),
              unit.useShell ? commandSpec.args : direct.slice(1),
              { cwd, env, timeoutMs, ...signalPart },
            );
            const note = `\nEF: ran outside the sandbox, which had blocked this command (${reason}).\n`;
            return { exitCode: output.code ?? 1, stdout: output.stdout, stderr: `${output.stderr}${note}`, timedOut: output.timedOut };
          };
          const leave = async (reason: string) => ({ output: await runWithoutGuard(reason), guard: "none" as const, unguarded: reason });
          if (mayLeaveGuard && typeof known === "string") return leave(known);
          if (resolved.direct === true) {
            // Worktree isolation with no OS guard: the command runs on the host, inside its worktree, with the same
            // timeout and cancellation as a sandboxed run. It is reported as tier worktree with guard none in the receipt.
            const env = buildScrubbedEnv(process.env, attemptTemp);
            env.NoDefaultCurrentDirectoryInExePath = "1";
            const output = await this.hostRunner.run(commandSpec.executable, commandSpec.args, {
              cwd,
              env,
              timeoutMs,
              ...signalPart,
            });
            return {
              output: { exitCode: output.code ?? 1, stdout: output.stdout, stderr: output.stderr, timedOut: output.timedOut },
              ...(resolved.guard !== undefined ? { guard: resolved.guard } : {}),
            };
          }
          const provider = resolved.provider as SandboxTierProvider;
          const launchSpec: SandboxLaunchSpec = {
            projectId: request.projectId ?? request.attemptId,
            attemptId: request.attemptId,
            taskId: request.taskId ?? request.attemptId,
            worktreePath: request.worktreePath,
            tempPath: attemptTemp,
            projectPath: request.worktreePath,
            mode: resolved.mode,
            limits: {
              memoryBytes: limits.memoryBytes,
              pidsLimit: limits.activeProcessLimit,
            },
          };
          const runGuarded = async (low: boolean): Promise<UnitOutput> => {
            const instance = await provider.acquireWarmInstance(launchSpec);
            try {
              return await provider.executeCommand(instance, low ? { ...commandSpec, guard: "low" } : commandSpec);
            } finally {
              await provider.disposeInstance(instance);
            }
          };
          if (resolved.guard !== "C") {
            const output = await runGuarded(false);
            return { output, ...(resolved.guard !== undefined ? { guard: resolved.guard } : {}) };
          }
          const blockedBy = (output: UnitOutput): string | null =>
            output.exitCode !== 0 && output.timedOut !== true ? guardBlockReason(`${output.stdout}\n${output.stderr}`) : null;
          let low = known !== undefined;
          let output = await runGuarded(low);
          // First the low guard, which still refuses writes outside, so any command may use it.
          if (!low && blockedBy(output) !== null) {
            this.stopped.set(stoppedKey, null);
            low = true;
            output = await runGuarded(true);
          }
          if (!low) return { output, guard: "C" };
          const reason = blockedBy(output);
          if (mayLeaveGuard && reason !== null) {
            this.stopped.set(stoppedKey, reason);
            return leave(reason);
          }
          return { output: { ...output, stderr: `${output.stderr}${LOW_GUARD_NOTE}` }, guard: "low" };
        };
        // The units run in order. The first failure, timeout or output limit ends the command, as `&&` would. The timeout is
        // for the whole command: each unit gets the time that is left.
        let lastExit = 0;
        let chainTimedOut = false;
        let chainGuard: RunGuard | undefined;
        const chainStarted = performance.now();
        for (const [index, unit] of units.entries()) {
          const left = index === 0 ? limits.timeoutMs : limits.timeoutMs - (performance.now() - chainStarted);
          if (index > 0 && (left <= 0 || request.signal?.aborted === true)) {
            // Out of time, or cancelled, before this segment started: the command did not finish.
            lastExit = 1;
            chainTimedOut = left <= 0;
            break;
          }
          const { output, guard, unguarded } = await runUnit(unit, left);
          if (output.stdout.length > 0) capture.onStdout(Buffer.from(output.stdout, "utf8"));
          if (output.stderr.length > 0) capture.onStderr(Buffer.from(output.stderr, "utf8"));
          if (unguarded !== undefined && ranUnguarded === undefined) ranUnguarded = unguarded;
          if (guard !== undefined && (chainGuard === undefined || GUARD_RANK[guard] > GUARD_RANK[chainGuard])) chainGuard = guard;
          const guarded = guard === "C" || guard === "low";
          const note = guarded && output.exitCode !== 0 ? missingPnpmNote(`${output.stdout}\n${output.stderr}`) : null;
          if (note !== null) capture.onStderr(Buffer.from(note, "utf8"));
          lastExit = output.exitCode;
          if (output.timedOut === true) chainTimedOut = true;
          if (chainTimedOut || lastExit !== 0 || capture.shouldAbort().abort) break;
        }
        run = {
          exitCode: lastExit,
          timedOut: chainTimedOut,
          oomKilled: false,
          peakMemoryBytes: 0,
          outputLimitExceeded: capture.shouldAbort().abort,
          terminationReason: chainTimedOut ? "timeout" : "completed",
        };
        reportedTier = resolved.tier;
        reportedMode = resolved.mode;
        reportedGuard = chainGuard;
        bind({ tier: reportedTier, mode: reportedMode });
      } else {
        // No sandbox provider resolved (no isolation configured, or no tier available). The command is refused, never
        // run directly: there is no unsandboxed execution path in the engine.
        throw new CommandLaunchError(
          this.isolation === null
            ? "No isolation selector is attached to this harness run engine, so no sandbox tier was asked to run the command. The command was not run."
            : "The isolation selector resolved no sandbox provider for this command. The command was not run.",
        );
      }
      const finished = capture.finish();
      const artifact = await this.artifacts.storeArtifact({
        body: finished.body,
        retention: "ephemeral",
        attemptId: request.attemptId,
        kind: "command_output",
      });
      const summary = summarizer.finalize(artifact.artifactId);
      const output = finished.body.toString("utf8");
      const timedOut = run.timedOut;
      const guardBlock =
        (reportedGuard === "C" || reportedGuard === "low") && run.exitCode !== 0 ? guardBlockReason(output) : null;
      const outputLimitExceeded = run.outputLimitExceeded || finished.outputLimited;
      const terminationReason: TerminationReason = outputLimitExceeded
        ? "output_limit_exceeded"
        : run.oomKilled
          ? "memory_limit_exceeded"
          : timedOut
            ? "timeout"
            : "completed";
      const failing = run.exitCode !== 0;
      return {
        tier: reportedTier,
        mode: reportedMode,
        ...(reportedGuard !== undefined ? { guard: reportedGuard } : {}),
        ...(guardBlock !== null ? { guardBlock } : {}),
        ...(ranUnguarded !== undefined ? { unguarded: ranUnguarded } : {}),
        exitCode: run.exitCode,
        timedOut,
        oomKilled: run.oomKilled,
        artifactId: artifact.artifactId,
        omittedLines: summary.omittedLines,
        failureFingerprint: failing
          ? computeFailureFingerprint({
              exitCode: run.exitCode,
              commandText: text,
              output,
              timedOut,
              outputLimitExceeded,
            })
          : null,
        durationMs: Math.max(0, performance.now() - started),
        peakMemoryBytes: run.peakMemoryBytes,
        truncated: summary.truncated || outputLimitExceeded,
        outputLimitExceeded,
        terminationReason,
        summary: summary.summary,
        stdoutSummary: summary.stdoutSummary,
        stderrSummary: summary.stderrSummary,
        toolSummary: summary.toolSummary,
        hint: serverRejectionHint(text, output, timedOut),
        nodeModulesReadOnly: true,
        commandId,
      };
    } finally {
      slot.release();
    }
  }

  private async resolveIsolation(
    request: SandboxedCommandRequest,
    commandId: string,
    segments: readonly PolicySegment[],
  ): Promise<{
    readonly tier: SandboxTier;
    readonly mode: SandboxedCommandResult["mode"];
    readonly provider?: SandboxTierProvider;
    readonly direct?: true;
    readonly guard?: "C" | "none";
  } | null> {
    if (!this.isolation) return null;
    const argv = segments[0]?.argv ?? [];
    const executable = argv[0] ?? commandTextOf(request.command);
    const decision = await this.isolation.resolve({
      task: {
        taskId: request.taskId ?? request.attemptId,
        attemptId: request.attemptId,
        projectId: request.projectId ?? request.attemptId,
        projectPath: request.worktreePath,
        worktreePath: request.worktreePath,
        tempPath: request.attemptTempDir ?? request.worktreePath,
        commands: [request.command],
      },
      runtime: { kind: "own_loop", runtimeId: "harness-run" },
      command: {
        commandId,
        executable,
        args: argv.slice(1),
      },
    });
    if (decision.kind === "hold") throw new SandboxTierHoldError(decision.hold.explanation);
    return {
      tier: decision.tier,
      mode: decision.mode,
      ...(decision.provider ? { provider: decision.provider } : {}),
      ...(decision.direct === true ? { direct: true as const } : {}),
      ...(decision.guard !== undefined ? { guard: decision.guard } : {}),
    };
  }
}

/** npm and pnpm are .cmd files on Windows, which only the command shell can start. Plain arguments only. */
function startableOnWindows(segment: PolicySegment): PolicySegment {
  const [file, ...args] = segment.argv;
  if (process.platform !== "win32" || (file !== "npm" && file !== "pnpm")) return segment;
  if (!args.every((arg) => /^[\w.:=-]+$/.test(arg))) return segment;
  // The shell looks in the current folder first: without this, a project's own npm.cmd would run instead.
  const guard = ["set", "NoDefaultCurrentDirectoryInExePath=1&&"];
  return { ...segment, argv: [process.env.ComSpec ?? "cmd.exe", "/d", "/s", "/c", ...guard, file, ...args] };
}
