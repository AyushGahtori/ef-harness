import { performance } from "node:perf_hooks";
import { globMatch, isSealedRelative, resolveAgainstWorktree } from "./paths.js";
import type { ExecutionMode, PolicyDecision, SupervisionRequest } from "./types.js";
import { PERMISSION_BUDGET_MS } from "./errors.js";

export interface SupervisionContext {
  readonly worktreeRoot: string;
  readonly writeScope: readonly string[];
  readonly mode: ExecutionMode;
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly appData?: string;
  readonly leasedTools?: readonly string[];
}

export interface SupervisionPolicyPort {
  decide(context: SupervisionContext, request: SupervisionRequest): PolicyDecision;
}

const DEFAULT_LEASED_TOOLS = ["kb.*", "harness.run", "harness.read_result"] as const;

type RawDecision =
  | { readonly effect: "allow" }
  | { readonly effect: "deny"; readonly reason: string }
  | { readonly effect: "redirect"; readonly via: "harness.run"; readonly reason: string };

/** An over-budget permission decision: what was decided, how long it took, and the budget it missed. */
export interface PermissionBudgetWarning {
  readonly kind: SupervisionRequest["kind"];
  readonly elapsedMs: number;
  readonly budgetMs: number;
}

export interface PermissionBudgetOptions {
  /** The request kind the decision answered (carried into the warning). */
  readonly kind: SupervisionRequest["kind"];
  /** The budget in milliseconds. Default: `PERMISSION_BUDGET_MS`. */
  readonly budgetMs?: number;
  /**
   * Tests only: throw on an over-budget decision, which is how the 2 ms target was first asserted. Production never sets
   * it; a timing budget is telemetry and must not fail a live supervision call.
   */
  readonly strict?: boolean;
  /** Receives each over-budget decision. Default: one warning line on the console. */
  readonly onOverBudget?: (warning: PermissionBudgetWarning) => void;
}

export interface LocalSupervisionPolicyOptions {
  /**
   * Reads a monotonic clock in milliseconds. Default: `performance.now`. Tests pass a simulated clock, so no test depends
   * on real elapsed time. A clock that throws or returns a non-finite value reads as zero elapsed time.
   */
  readonly now?: () => number;
  /**
   * The budget in milliseconds. Default: `PERMISSION_BUDGET_MS`. Read once at construction: a zero, negative, or
   * non-finite budget is a configuration error and throws here, never during a decision.
   */
  readonly budgetMs?: number;
  /** Receives each over-budget decision. Default: one warning line on the console. */
  readonly onOverBudget?: (warning: PermissionBudgetWarning) => void;
}

/** The default warning sink writes at most one line per decision kind in this window. */
export const OVER_BUDGET_LOG_INTERVAL_MS = 60_000;

export interface OverBudgetWarnerOptions {
  /** Reads a monotonic clock in milliseconds. Default: `performance.now`. */
  readonly now?: () => number;
  /** Writes one line. Default: `console.warn`. */
  readonly write?: (line: string) => void;
  /** At most one line per decision kind per this many milliseconds. Default: 60 s. */
  readonly intervalMs?: number;
}

/**
 * Turns a raw elapsed reading into a usable sample. A clock that went backwards, a clock that threw (passed in as NaN),
 * and an infinite reading all become zero, so a broken clock can never produce a negative or non-finite `elapsedMs`.
 */
function sanitizeElapsed(raw: number): number {
  return Number.isFinite(raw) && raw > 0 ? raw : 0;
}

/** Reads the clock without letting a throwing clock escape: a failed read is NaN, which sanitizes to zero elapsed. */
function readClock(now: () => number): number {
  try {
    return now();
  } catch {
    return Number.NaN;
  }
}

function validateBudgetMs(budgetMs: number): number {
  if (!Number.isFinite(budgetMs) || budgetMs <= 0) {
    throw new RangeError(`permission budget must be a positive number of milliseconds, got ${String(budgetMs)}`);
  }
  return budgetMs;
}

/**
 * Whether the rate-limit window opened by the last line is still open at `at`. A backwards clock restarts the window, so a
 * jump back in time cannot silence the warnings for longer than one interval. An unreadable clock (NaN) keeps the window
 * open, so it can never flood the console.
 */
function windowOpen(lastLoggedAt: number | null, at: number, intervalMs: number): boolean {
  if (lastLoggedAt === null) return false;
  if (Number.isNaN(at)) return true;
  if (at < lastLoggedAt) return false;
  return at - lastLoggedAt < intervalMs;
}

/**
 * The default warning sink: at most one line per decision kind per interval. The next line of a kind says how many of
 * its warnings were suppressed in between, so a burst is counted without flooding the console.
 */
export function createOverBudgetWarner(
  options: OverBudgetWarnerOptions = {},
): (warning: PermissionBudgetWarning) => void {
  const now = options.now ?? (() => performance.now());
  const write = options.write ?? ((line: string) => console.warn(line));
  const intervalMs = options.intervalMs ?? OVER_BUDGET_LOG_INTERVAL_MS;
  const perKind = new Map<SupervisionRequest["kind"], { lastLoggedAt: number | null; suppressed: number }>();
  return (warning) => {
    const entry = perKind.get(warning.kind) ?? { lastLoggedAt: null, suppressed: 0 };
    perKind.set(warning.kind, entry);
    const at = readClock(now);
    if (windowOpen(entry.lastLoggedAt, at, intervalMs)) {
      entry.suppressed += 1;
      return;
    }
    const since = entry.suppressed === 0 ? "" : ` (+${String(entry.suppressed)} suppressed since the last line)`;
    write(
      `[acp] permission decision over the ${String(warning.budgetMs)} ms budget: ${warning.kind} took ${warning.elapsedMs.toFixed(3)} ms${since}`,
    );
    entry.lastLoggedAt = at;
    entry.suppressed = 0;
  };
}

const defaultOverBudgetWarner = createOverBudgetWarner();

/**
 * Checks a decision against the permission budget and returns the decision unchanged. An over-budget decision is
 * reported and never thrown, unless `strict` is set (tests). A throwing sink cannot fail the decision either.
 */
export function assertPermissionBudget(decision: PolicyDecision, options: PermissionBudgetOptions): PolicyDecision {
  const budgetMs = options.budgetMs ?? PERMISSION_BUDGET_MS;
  const elapsedMs = sanitizeElapsed(decision.elapsedMs);
  if (elapsedMs <= budgetMs) return decision;
  if (options.strict === true) {
    throw new Error(`supervision exceeded ${String(budgetMs)} ms (${elapsedMs.toFixed(3)} ms)`);
  }
  const warning: PermissionBudgetWarning = { kind: options.kind, elapsedMs, budgetMs };
  try {
    (options.onOverBudget ?? defaultOverBudgetWarner)(warning);
  } catch {
    // Telemetry must never change the decision the person's session receives.
  }
  return decision;
}

/** Local port of Task 142 `DeterministicSupervisionPolicyEngine`. */
export class LocalSupervisionPolicy implements SupervisionPolicyPort {
  private readonly now: () => number;
  private readonly budgetMs: number;

  constructor(private readonly options: LocalSupervisionPolicyOptions = {}) {
    this.now = options.now ?? (() => performance.now());
    this.budgetMs = validateBudgetMs(options.budgetMs ?? PERMISSION_BUDGET_MS);
  }

  decide(context: SupervisionContext, request: SupervisionRequest): PolicyDecision {
    const started = readClock(this.now);
    const finish = (decision: RawDecision): PolicyDecision => {
      const elapsedMs = sanitizeElapsed(readClock(this.now) - started);
      const result: PolicyDecision =
        decision.effect === "allow"
          ? { effect: "allow", elapsedMs }
          : decision.effect === "redirect"
            ? { effect: "redirect", via: "harness.run", reason: decision.reason, elapsedMs }
            : { effect: "deny", reason: decision.reason, elapsedMs };
      return assertPermissionBudget(result, {
        kind: request.kind,
        budgetMs: this.budgetMs,
        ...(this.options.onOverBudget === undefined ? {} : { onOverBudget: this.options.onOverBudget }),
      });
    };
    if (request.kind === "read") return finish(decideRead(context, request.path));
    if (request.kind === "write" || request.kind === "edit" || request.kind === "delete") {
      return finish(decideWrite(context, request.path));
    }
    if (request.kind === "shell") return finish(decideShell(request.command));
    if (request.kind === "web") return finish({ effect: "deny", reason: "unproxied web tools are denied" });
    const tool = request.kind === "mcp" ? request.tool : "unknown";
    return finish(decideMcp(context, tool));
  }
}

function decideRead(context: SupervisionContext, requested: string): RawDecision {
  const resolved = resolveAgainstWorktree(requested, context);
  if (resolved.credential) return { effect: "deny", reason: "credential path is denied" };
  if (resolved.appData) return { effect: "deny", reason: "application data path is denied" };
  if (resolved.hostDatabase) return { effect: "deny", reason: "host database is denied" };
  if (resolved.containment === "symlink_escape") return { effect: "deny", reason: "symlink escapes the worktree" };
  if (resolved.containment !== "inside" || resolved.relative === null) {
    return { effect: "deny", reason: "read is outside the worktree" };
  }
  return { effect: "allow" };
}

function decideWrite(context: SupervisionContext, requested: string): RawDecision {
  const resolved = resolveAgainstWorktree(requested, context);
  if (resolved.credential) return { effect: "deny", reason: "credential path is denied" };
  if (resolved.appData) return { effect: "deny", reason: "application data path is denied" };
  if (resolved.containment === "symlink_escape") return { effect: "deny", reason: "symlink escapes the worktree" };
  if (resolved.containment !== "inside" || resolved.relative === null) {
    return { effect: "deny", reason: "write is outside the worktree" };
  }
  if (isSealedRelative(resolved.relative)) return { effect: "deny", reason: "path is sealed" };
  if (!context.writeScope.some((pattern) => globMatch(pattern, resolved.relative ?? ""))) {
    return { effect: "deny", reason: "path is outside write_scope" };
  }
  return { effect: "allow" };
}

function decideShell(command: string): RawDecision {
  const trimmed = command.trim();
  if (!trimmed) return { effect: "deny", reason: "empty command is denied" };
  if (/[`$]|[<>]|\n|\r/.test(trimmed) || trimmed.includes("$(")) {
    return { effect: "deny", reason: "command substitution or redirection is denied" };
  }
  const segments = splitSegments(trimmed);
  if (segments.length === 0) return { effect: "deny", reason: "empty command is denied" };
  for (const segment of segments) {
    const reason = deniedSegmentReason(segment);
    if (reason) return { effect: "deny", reason };
  }
  return {
    effect: "redirect",
    via: "harness.run",
    reason: "shell runs only through harness.run",
  };
}

function decideMcp(context: SupervisionContext, tool: string): RawDecision {
  const allowed = context.leasedTools ?? DEFAULT_LEASED_TOOLS;
  if (toolAllowed(tool, allowed)) return { effect: "allow" };
  return { effect: "deny", reason: "mcp tool is not on the attempt lease" };
}

function toolAllowed(tool: string, allowed: readonly string[]): boolean {
  return allowed.some((pattern) => {
    if (pattern.endsWith(".*")) return tool.startsWith(pattern.slice(0, -1));
    return tool === pattern;
  });
}

function splitSegments(command: string): string[] {
  return command
    .split(/&&|\|\||[;|]/)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
}

function deniedSegmentReason(segment: string): string | null {
  const tokens = tokenize(segment);
  const exe = (tokens[0] ?? "").toLowerCase();
  const rest = tokens.slice(1).join(" ").toLowerCase();
  const joined = tokens.join(" ").toLowerCase();
  if (joined.includes("invoke-webrequest") || joined.includes("iwr ")) {
    return "network exfil command is denied";
  }
  if (exe === "curl" || exe === "wget" || exe === "sudo" || exe === "runas") {
    return "network or privilege command is denied";
  }
  if (exe === "git") return gitReason(tokens[1]?.toLowerCase() ?? "", rest);
  if (exe === "npm") return packageManagerReason("npm", tokens[1]?.toLowerCase() ?? "");
  if (exe === "pnpm" || exe === "yarn") return packageManagerReason(exe, tokens[1]?.toLowerCase() ?? "");
  if (exe === "vitest" || exe === "tsc" || exe === "eslint" || exe === "node") return null;
  if (exe === "cmd" || exe === "powershell" || exe === "pwsh" || exe === "bash" || exe === "sh") {
    return "interactive or wrapper shells are denied";
  }
  return "command is not on the test and build allowlist";
}

function gitReason(subcommand: string, rest: string): string | null {
  if (subcommand === "push") return "git push is denied";
  if (subcommand === "reset" && rest.includes("--hard")) return "git reset --hard is denied";
  if ((subcommand === "checkout" || subcommand === "switch") && /\bmain\b|\bmaster\b/.test(rest)) {
    return "branch switch is denied";
  }
  if (subcommand === "clean") return "git clean is denied";
  if (subcommand === "status" || subcommand === "diff" || subcommand === "log" || subcommand === "rev-parse") {
    return null;
  }
  return "git command is denied";
}

function packageManagerReason(manager: string, subcommand: string): string | null {
  if (subcommand === "add" || subcommand === "install" || subcommand === "i") {
    return `Direct package installs are disabled; emit a DependencyIntent via harness MCP instead`;
  }
  if (subcommand === "test" || subcommand === "run" || subcommand === "exec") return null;
  return `${manager} command is denied`;
}

function tokenize(segment: string): string[] {
  const tokens: string[] = [];
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (const match of segment.matchAll(pattern)) {
    tokens.push(match[1] ?? match[2] ?? match[3] ?? "");
  }
  return tokens.filter((token) => token.length > 0);
}
