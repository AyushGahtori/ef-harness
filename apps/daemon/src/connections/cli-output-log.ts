import type { SubscriptionCliId } from "./cli-command-catalog.js";

/**
 * Secret-redacted ring buffer of recent CLI invocations & live terminal output streams.
 * Broadcasts incremental chunks so both OpenCode chat and EF Center's Live CLI Output Console
 * display real progress and full post-run terminal transcripts for every subscription CLI call.
 */

export type CliFailureClass =
  | "binary_not_found"
  | "auth_required"
  | "rate_limited"
  | "quota_exhausted"
  | "interactive_prompt_hang"
  | "flag_incompatible"
  | "malformed_json"
  | "timeout_or_stall"
  | "empty_answer"
  | "account_refused"
  | "nonzero_exit_crash";

export interface CliRunLogEntry {
  readonly runId: string;
  readonly cliId: SubscriptionCliId;
  readonly stage: string;
  readonly role: string;
  readonly model: string;
  readonly effort: string;
  readonly commandDisplay: string;
  readonly startedAt: number;
  readonly finishedAt: number | null;
  readonly elapsedMs: number;
  readonly status: "running" | "completed" | "failed";
  readonly exitCode: number | null;
  readonly failureClass: CliFailureClass | null;
  readonly failureHint: string | null;
  readonly outputLines: readonly string[];
  readonly totalBytes: number;
}

export interface CliOutputEvent {
  readonly type: "cli.run.started" | "cli.output.chunk" | "cli.run.finished";
  readonly payload: Record<string, unknown>;
}

const MAX_RUNS = 200;
const MAX_LINES_PER_RUN = 160;
const MAX_LINE_LEN = 500;

// Redact common bearer tokens, API keys, and auth headers before storing or broadcasting.
const SECRET_PATTERNS: readonly RegExp[] = [
  /\b(sk-(?:ant-|or-v1-|proj-)?[A-Za-z0-9_-]{12,})\b/g,
  /\b(AIza[0-9A-Za-z_-]{20,})\b/g,
  /\b(gh[pousr]_[A-Za-z0-9_]{20,})\b/g,
  /\b(Bearer\s+[A-Za-z0-9._-]{16,})\b/gi,
  /((?:api[_-]?key|token|secret|password)\s*[=:]\s*["']?)([^\s"',;]{10,})/gi,
];

const ANSI_ESCAPE_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;

export function stripAnsiAndRedact(raw: string, extraSecrets: readonly string[] = []): string {
  let clean = raw.replace(ANSI_ESCAPE_RE, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  for (const secret of extraSecrets) {
    if (secret && secret.length >= 8) {
      clean = clean.split(secret).join("[REDACTED]");
    }
  }
  for (const pattern of SECRET_PATTERNS) {
    clean = clean.replace(pattern, (_match, g1?: unknown, g2?: unknown) => {
      if (typeof g1 === "string" && typeof g2 === "string") return `${g1}[REDACTED]`;
      return "[REDACTED]";
    });
  }
  return clean;
}

interface MutableCliRun {
  runId: string;
  cliId: SubscriptionCliId;
  stage: string;
  role: string;
  model: string;
  effort: string;
  commandDisplay: string;
  startedAt: number;
  finishedAt: number | null;
  status: "running" | "completed" | "failed";
  exitCode: number | null;
  failureClass: CliFailureClass | null;
  failureHint: string | null;
  outputLines: string[];
  totalBytes: number;
}

export class CliOutputRingBuffer {
  private readonly runs: MutableCliRun[] = [];
  private readonly byId = new Map<string, MutableCliRun>();
  private readonly listeners = new Set<(event: CliOutputEvent) => void>();

  subscribe(listener: (event: CliOutputEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: CliOutputEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Never let a UI subscriber crash a CLI turn.
      }
    }
  }

  startRun(input: {
    readonly runId: string;
    readonly cliId: SubscriptionCliId;
    readonly stage: string;
    readonly role: string;
    readonly model: string;
    readonly effort: string;
    readonly commandDisplay: string;
    readonly startedAt?: number;
  }): void {
    const entry: MutableCliRun = {
      runId: input.runId,
      cliId: input.cliId,
      stage: input.stage,
      role: input.role,
      model: input.model,
      effort: input.effort,
      commandDisplay: stripAnsiAndRedact(input.commandDisplay),
      startedAt: input.startedAt ?? Date.now(),
      finishedAt: null,
      status: "running",
      exitCode: null,
      failureClass: null,
      failureHint: null,
      outputLines: [],
      totalBytes: 0,
    };
    this.runs.push(entry);
    this.byId.set(entry.runId, entry);
    while (this.runs.length > MAX_RUNS) {
      const evicted = this.runs.shift();
      if (evicted) this.byId.delete(evicted.runId);
    }
    this.emit({
      type: "cli.run.started",
      payload: {
        runId: entry.runId,
        cliId: entry.cliId,
        stage: entry.stage,
        role: entry.role,
        model: entry.model,
        effort: entry.effort,
        commandDisplay: entry.commandDisplay,
        startedAt: entry.startedAt,
      },
    });
  }

  appendChunk(runId: string, stream: "stdout" | "stderr" | "info", text: string, extraSecrets: readonly string[] = []): void {
    const entry = this.byId.get(runId);
    if (!entry || text.length === 0) return;
    entry.totalBytes += Buffer.byteLength(text, "utf8");
    const redacted = stripAnsiAndRedact(text, extraSecrets);
    const lines = redacted
      .split("\n")
      .map((l) => l.trimEnd())
      .filter((l) => l.length > 0)
      .map((l) => {
        const prefix = stream === "stderr" ? "[stderr] " : stream === "info" ? "[ef] " : "";
        const combined = `${prefix}${l}`;
        return combined.length > MAX_LINE_LEN ? `${combined.slice(0, MAX_LINE_LEN - 1)}…` : combined;
      });
    if (lines.length === 0) return;
    entry.outputLines.push(...lines);
    if (entry.outputLines.length > MAX_LINES_PER_RUN) {
      entry.outputLines.splice(0, entry.outputLines.length - MAX_LINES_PER_RUN);
    }
    this.emit({
      type: "cli.output.chunk",
      payload: {
        runId,
        cliId: entry.cliId,
        stream,
        lines,
        totalBytes: entry.totalBytes,
        elapsedMs: Date.now() - entry.startedAt,
      },
    });
  }

  finishRun(
    runId: string,
    result: {
      readonly status: "completed" | "failed";
      readonly exitCode: number | null;
      readonly failureClass?: CliFailureClass | null;
      readonly failureHint?: string | null;
    },
  ): void {
    const entry = this.byId.get(runId);
    if (!entry) return;
    entry.finishedAt = Date.now();
    entry.status = result.status;
    entry.exitCode = result.exitCode;
    entry.failureClass = result.failureClass ?? null;
    entry.failureHint = result.failureHint ?? null;
    this.emit({
      type: "cli.run.finished",
      payload: {
        runId,
        cliId: entry.cliId,
        status: entry.status,
        exitCode: entry.exitCode,
        elapsedMs: entry.finishedAt - entry.startedAt,
        failureClass: entry.failureClass,
        failureHint: entry.failureHint,
      },
    });
  }

  list(limit = 40): readonly CliRunLogEntry[] {
    const now = Date.now();
    return this.runs
      .slice(-Math.max(1, Math.min(MAX_RUNS, limit)))
      .reverse()
      .map((entry) => ({
        runId: entry.runId,
        cliId: entry.cliId,
        stage: entry.stage,
        role: entry.role,
        model: entry.model,
        effort: entry.effort,
        commandDisplay: entry.commandDisplay,
        startedAt: entry.startedAt,
        finishedAt: entry.finishedAt,
        elapsedMs: (entry.finishedAt ?? now) - entry.startedAt,
        status: entry.status,
        exitCode: entry.exitCode,
        failureClass: entry.failureClass,
        failureHint: entry.failureHint,
        outputLines: [...entry.outputLines],
        totalBytes: entry.totalBytes,
      }));
  }
}

export const sharedCliOutputLog = new CliOutputRingBuffer();
