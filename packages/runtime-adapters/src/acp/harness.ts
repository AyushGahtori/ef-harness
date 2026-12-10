import { spawn } from "node:child_process";
import { HarnessRunEngine, WarmExecutionPool, createHostSandboxSelector } from "@ef-harness/sandbox";
import type { IsolationResolver } from "@ef-harness/sandbox";
import { settleJob, signalProcess } from "./job.js";
import type { WindowsJobPort } from "./job.js";
import type { RegisteredSecret } from "./types.js";

export interface SandboxedCommandRequest {
  readonly attemptId: string;
  readonly taskId: string;
  readonly worktreePath: string;
  /** The sealed sibling temp folder of `worktreePath` (sandbox `attemptSiblingPaths`). Required by Tier C. */
  readonly attemptTempDir?: string;
  readonly command: string;
  readonly cwd?: string;
  readonly timeoutMs?: number;
  readonly jobId?: string;
  readonly signal?: AbortSignal;
  readonly secrets?: readonly RegisteredSecret[];
}

export interface SandboxedCommandResult {
  readonly exitCode: number;
  readonly timedOut: boolean;
  readonly stdoutSummary: string;
  readonly stderrSummary: string;
  readonly commandId: string;
  readonly durationMs: number;
}

/**
 * Local port of `harness.run`.
 * The published engine is Task 047 `HarnessRunEngine.executeSandboxedCommand`
 * (Task 143's text names this Task 048).
 */
export interface HarnessRunPort {
  executeSandboxedCommand(request: SandboxedCommandRequest): Promise<SandboxedCommandResult>;
  /** Releases the port's resources (warm pools, telemetry). Called from the adapter's dispose. */
  close?(): Promise<void> | void;
}

export interface HarnessRunDependencies {
  readonly jobs?: WindowsJobPort;
  readonly redact?: (text: string) => string;
}

export class LocalHarnessRunEngine implements HarnessRunPort {
  private nextId = 1;

  constructor(private readonly deps: HarnessRunDependencies = {}) {}

  executeSandboxedCommand(request: SandboxedCommandRequest): Promise<SandboxedCommandResult> {
    const commandId = `cmd-${this.nextId}`;
    this.nextId += 1;
    const started = Date.now();
    const parsed = splitCommand(request.command);
    const cwd = request.cwd ?? request.worktreePath;
    return new Promise((resolve) => {
      const child = spawn(parsed.file, parsed.args, {
        cwd,
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: scrubbedProcessEnv(),
      });
      if (request.jobId && child.pid && this.deps.jobs) void settleJob(this.deps.jobs.attach(request.jobId, child.pid));
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
      child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
      let timedOut = false;
      const timer =
        request.timeoutMs === undefined
          ? null
          : setTimeout(() => {
              timedOut = true;
              if (child.pid) stopChild(this.deps.jobs, request.jobId, child.pid);
            }, request.timeoutMs);
      const onAbort = () => {
        if (child.pid) stopChild(this.deps.jobs, request.jobId, child.pid);
      };
      if (request.signal) {
        if (request.signal.aborted) onAbort();
        else request.signal.addEventListener("abort", onAbort, { once: true });
      }
      child.on("error", () => {
        if (timer) clearTimeout(timer);
        resolve(this.finish(commandId, started, 127, timedOut, "", "spawn failed"));
      });
      child.on("close", (code) => {
        if (timer) clearTimeout(timer);
        if (request.signal) request.signal.removeEventListener("abort", onAbort);
        resolve(
          this.finish(
            commandId,
            started,
            code ?? 1,
            timedOut,
            Buffer.concat(stdout).toString("utf8"),
            Buffer.concat(stderr).toString("utf8"),
          ),
        );
      });
    });
  }

  private finish(
    commandId: string,
    started: number,
    exitCode: number,
    timedOut: boolean,
    stdout: string,
    stderr: string,
  ): SandboxedCommandResult {
    const redact = this.deps.redact ?? ((text: string) => text);
    return {
      commandId,
      exitCode,
      timedOut,
      stdoutSummary: redact(boundText(stdout)),
      stderrSummary: redact(boundText(stderr)),
      durationMs: Date.now() - started,
    };
  }
}

function boundText(text: string): string {
  const lines = text.split(/\r?\n/);
  const head = lines.slice(0, 100);
  const tail = lines.length > 300 ? lines.slice(-200) : [];
  const omitted = Math.max(0, lines.length - head.length - tail.length);
  const banner = omitted > 0 ? `\n${omitted} lines omitted; use harness.read_log(...)` : "";
  return `${head.join("\n")}${banner}${tail.length > 0 ? `\n${tail.join("\n")}` : ""}`;
}

function scrubbedProcessEnv(): NodeJS.ProcessEnv {
  const allow = ["PATH", "Path", "PATHEXT", "SystemRoot", "SYSTEMROOT", "COMSPEC", "WINDIR", "TEMP", "TMP"];
  const env: NodeJS.ProcessEnv = {};
  for (const key of allow) {
    const value = process.env[key];
    if (typeof value === "string") env[key] = value;
  }
  return env;
}

function stopChild(jobs: WindowsJobPort | undefined, jobId: string | undefined, pid: number): void {
  if (jobId && jobs) {
    void settleJob(jobs.kill(jobId, "timeout"));
    return;
  }
  signalProcess(pid);
}

export function splitCommand(command: string): { file: string; args: string[] } {
  const tokens: string[] = [];
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (const match of command.trim().matchAll(pattern)) {
    tokens.push(match[1] ?? match[2] ?? match[3] ?? "");
  }
  const file = tokens[0] ?? "";
  return { file, args: tokens.slice(1) };
}

/**
 * Sandboxed harness: every command runs through the host tier selector (A, B, C or D) in the sandbox engine. It never
 * spawns a command directly. The request's abort signal is forwarded to the sandbox engine, which stops the command on
 * Tier C (the suspended process is terminated and its job closed) and Tier D (the container client is stopped). The ACP
 * job handle (`jobId`) is not used here: the sandbox tiers own their process lifecycle.
 */
export class SandboxedHarnessRunEngine implements HarnessRunPort {
  private readonly engine: HarnessRunEngine;

  constructor(private readonly deps: { readonly isolation: IsolationResolver; readonly redact?: (text: string) => string }) {
    this.engine = new HarnessRunEngine({ selector: new WarmExecutionPool({ size: 2 }), isolation: deps.isolation });
  }

  async executeSandboxedCommand(request: SandboxedCommandRequest): Promise<SandboxedCommandResult> {
    const result = await this.engine.executeSandboxedCommand({
      attemptId: request.attemptId,
      taskId: request.taskId,
      worktreePath: request.worktreePath,
      ...(request.cwd !== undefined ? { cwd: request.cwd } : {}),
      command: request.command,
      ...(request.timeoutMs !== undefined ? { timeoutMs: request.timeoutMs } : {}),
      ...(request.secrets !== undefined ? { secrets: request.secrets } : {}),
      ...(request.attemptTempDir !== undefined ? { attemptTempDir: request.attemptTempDir } : {}),
      ...(request.signal !== undefined ? { signal: request.signal } : {}),
    });
    const redact = this.deps.redact ?? ((text: string) => text);
    return {
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      stdoutSummary: redact(result.stdoutSummary),
      stderrSummary: redact(result.stderrSummary),
      commandId: result.commandId,
      durationMs: result.durationMs,
    };
  }

  close(): void {
    this.engine.close();
  }
}

/** Refuses every command. Used when no enforcing tier is available and the caller did not opt in to unsandboxed runs. */
export class RefusingHarnessRunPort implements HarnessRunPort {
  constructor(private readonly reason: string) {}

  async executeSandboxedCommand(_request: SandboxedCommandRequest): Promise<SandboxedCommandResult> {
    throw new Error(`Command not run: ${this.reason}. Set up Tier B or Tier D, or pass allowUnsandboxed explicitly.`);
  }
}

export interface DefaultAcpHarness {
  readonly harness: HarnessRunPort;
  readonly mode: "sandboxed" | "unsandboxed" | "refused";
  /** The enforcing tier in use, or "none" when unsandboxed. */
  readonly tier: string;
  readonly reason: string;
}

/**
 * Resolves the default harness for this host. A host with an enforcing tier always runs commands sandboxed.
 * Unsandboxed execution happens only when explicitly allowed (the allowUnsandboxed option or
 * EF_HARNESS_ALLOW_UNSANDBOXED=1). With no enforcing tier and no opt-in, commands are refused, never run unsandboxed.
 */
export async function resolveDefaultAcpHarness(options: {
  readonly allowUnsandboxed?: boolean;
  readonly jobs?: WindowsJobPort;
  readonly redact?: (text: string) => string;
}): Promise<DefaultAcpHarness> {
  const explicit = options.allowUnsandboxed === true || process.env.EF_HARNESS_ALLOW_UNSANDBOXED === "1";
  if (explicit) {
    const reason = "explicit allowUnsandboxed opt-in";
    console.warn(`[acp] UNSANDBOXED command execution: ${reason}. Commands run without an OS-enforced sandbox.`);
    return {
      harness: new LocalHarnessRunEngine({ ...(options.jobs ? { jobs: options.jobs } : {}), ...(options.redact ? { redact: options.redact } : {}) }),
      mode: "unsandboxed",
      tier: "none",
      reason,
    };
  }
  const selector = createHostSandboxSelector({ settings: { pinTierDForLinuxParity: false } });
  await selector.ensureProbed();
  const active = selector.activeTier();
  if (active !== "none") {
    return {
      harness: new SandboxedHarnessRunEngine({ isolation: selector, ...(options.redact ? { redact: options.redact } : {}) }),
      mode: "sandboxed",
      tier: active,
      reason: `enforcing tier ${active} is available`,
    };
  }
  const reason = "no enforcing sandbox tier is available on this host";
  console.warn(`[acp] command execution refused: ${reason}. Pass allowUnsandboxed to run without an OS-enforced sandbox.`);
  return {
    harness: new RefusingHarnessRunPort(reason),
    mode: "refused",
    tier: "none",
    reason,
  };
}

/**
 * Defers the default harness until the first command, because tier probing is asynchronous. A rejected resolution is
 * not cached, so the next command probes again instead of failing forever.
 */
export class DeferredHarnessRunPort implements HarnessRunPort {
  private resolved: Promise<HarnessRunPort> | null = null;

  constructor(private readonly resolve: () => Promise<HarnessRunPort>) {}

  resolvePort(): Promise<HarnessRunPort> {
    this.resolved ??= this.resolve().catch((error: unknown) => {
      this.resolved = null;
      throw error;
    });
    return this.resolved;
  }

  executeSandboxedCommand(request: SandboxedCommandRequest): Promise<SandboxedCommandResult> {
    return this.resolvePort().then((port) => port.executeSandboxedCommand(request));
  }

  async close(): Promise<void> {
    const pending = this.resolved;
    this.resolved = null;
    if (!pending) return;
    try {
      const port = await pending;
      await port.close?.();
    } catch {
      // Nothing to close when the initial resolution failed.
    }
  }
}
