import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createProcessRunner } from "../tier-c-d-selector/command-runner.js";
import type { IsolationResolver as IsolationTierSelector } from "../worktree-isolation/selector.js";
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
import { markNodeModulesReadOnly } from "./env.js";
import { CommandDeniedError, CommandLaunchError, CwdEscapeDeniedError, SandboxTierHoldError } from "./errors.js";
import { computeFailureFingerprint } from "./fingerprint.js";
import { WarmExecutionPool } from "./pool.js";
import { StreamingSecretRedactor } from "./redactor.js";
import { serverRejectionHint } from "./server-hint.js";
import { missingPnpmNote, packageScriptLaunch } from "./package-manager.js";
import { OutputSummarizer } from "./summarizer.js";
import { InMemoryLocalTracer, TelemetryDb } from "./telemetry.js";
import type {
  ArtifactManager,
  DenialLogger,
  JobLimits,
  LocalTracer,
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
}

function commandTextOf(command: string | readonly string[]): string {
  return typeof command === "string" ? command : command.join(" ");
}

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

  constructor(deps: HarnessRunEngineDeps = {}) {
    this.policy = new CommandPolicyEvaluator(deps.trustedNodeFiles);
    this.pool = deps.selector === undefined ? new WarmExecutionPool() : null;
    this.selector = deps.selector ?? this.pool ?? new WarmExecutionPool();
    this.isolation = deps.isolation ?? null;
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
    request: SandboxedCommandRequest,
    bind: (binding: { tier: SandboxTier; mode: SandboxedCommandResult["mode"] }) => void,
  ): Promise<SandboxedCommandResult> {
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
    let reportedGuard: "C" | "none" | undefined;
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
        let firstSegment = segments[0];
        const useShell =
          segments.length !== 1 || (firstSegment?.redirects.length ?? 0) > 0;
        if (resolved.guard === "C" && process.platform === "win32" && !useShell) {
          // From the command as the policy checked it: the guard's PATH has no npm.cmd or pnpm.cmd.
          const argv = packageScriptLaunch(decision.segments[0]?.argv ?? [], request.worktreePath);
          if (argv !== null && firstSegment !== undefined) firstSegment = { ...firstSegment, argv };
        }
        const signalPart = request.signal !== undefined ? { signal: request.signal } : {};
        const commandSpec: CommandSpec = useShell
          ? {
              commandId,
              executable: process.platform === "win32" ? "cmd.exe" : "sh",
              args: process.platform === "win32" ? ["/d", "/s", "/c", text] : ["-c", text],
              timeoutMs: limits.timeoutMs,
              ...signalPart,
            }
          : {
              commandId,
              executable: firstSegment?.argv[0] ?? text,
              args: firstSegment?.argv.slice(1) ?? [],
              timeoutMs: limits.timeoutMs,
              ...signalPart,
            };
        let providerResult: {
          readonly exitCode: number;
          readonly stdout: string;
          readonly stderr: string;
          readonly timedOut?: boolean;
        };
        if (resolved.direct === true) {
          // Worktree isolation with no OS guard: the command runs on the host, inside its worktree, with the same
          // timeout and cancellation as a sandboxed run. It is reported as tier worktree with guard none in the receipt.
          const output = await createProcessRunner().run(commandSpec.executable, commandSpec.args, {
            cwd,
            timeoutMs: limits.timeoutMs,
            ...signalPart,
          });
          providerResult = {
            exitCode: output.code ?? 1,
            stdout: output.stdout,
            stderr: output.stderr,
            timedOut: output.timedOut,
          };
        } else {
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
          const instance = await provider.acquireWarmInstance(launchSpec);
          try {
            providerResult = await provider.executeCommand(instance, commandSpec);
          } finally {
            await provider.disposeInstance(instance);
          }
        }
        if (providerResult.stdout.length > 0) {
          capture.onStdout(Buffer.from(providerResult.stdout, "utf8"));
        }
        if (providerResult.stderr.length > 0) {
          capture.onStderr(Buffer.from(providerResult.stderr, "utf8"));
        }
        const note = resolved.guard === "C" && providerResult.exitCode !== 0 ? missingPnpmNote(`${providerResult.stdout}\n${providerResult.stderr}`) : null;
        if (note !== null) capture.onStderr(Buffer.from(note, "utf8"));
        const timedOut = providerResult.timedOut === true;
        run = {
          exitCode: providerResult.exitCode,
          timedOut,
          oomKilled: false,
          peakMemoryBytes: 0,
          outputLimitExceeded: capture.shouldAbort().abort,
          terminationReason: timedOut ? "timeout" : "completed",
        };
        reportedTier = resolved.tier;
        reportedMode = resolved.mode;
        reportedGuard = resolved.guard;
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
