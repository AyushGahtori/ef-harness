// Vitest reporter for the time budgets (TEST-SPEED-PLAN 3.1 and 3.3).
//  - prints the 10 slowest files and each tier's wall clock;
//  - writes test-results/timings.json (per-file times, used to balance the system shards);
//  - writes test-results/last-run.json (the failing files, used by `pnpm test:failed`).
// Warn-only by default. Set EF_TEST_BUDGET=strict to fail the run on a budget violation.
import fs from "node:fs";
import path from "node:path";
import type { Reporter, TestModule } from "vitest/node";
import { repoRoot } from "./aliases.js";

export type Tier = "fast" | "system" | "release";

export const BUDGET_LIMITS = {
  fastFileWarnMs: 1_000,
  fastFileFailMs: 2_000,
  fastTierMs: 60_000,
  systemFileDefaultMs: 15_000,
  systemTierMs: 120_000,
} as const;

export interface FileTiming {
  /** Repo-relative path with forward slashes. */
  readonly file: string;
  readonly tier: Tier;
  readonly ms: number;
  readonly state: "passed" | "failed" | "skipped" | "other";
}

export interface BudgetFile {
  readonly shards?: number;
  /** Tier wall-clock limit for the system tier, in seconds. */
  readonly systemTierSeconds?: number;
  /** Per-file limit for a system file that is not listed in `files`, in seconds. */
  readonly systemFileDefaultSeconds?: number;
  /** Per-file limits in seconds, keyed by repo-relative path. */
  readonly files?: Readonly<Record<string, number>>;
}

export interface BudgetViolation {
  readonly severity: "warn" | "fail";
  readonly message: string;
}

export interface BudgetSummary {
  readonly slowest: readonly FileTiming[];
  readonly violations: readonly BudgetViolation[];
  /** Sum of each tier's file times. It is work, not wall clock, so it can exceed the tier budget under parallelism. */
  readonly workMsByTier: Readonly<Partial<Record<Tier, number>>>;
}

export function tierOfFile(file: string): Tier {
  if (/\.system\.test\.[cm]?[jt]sx?$/.test(file)) return "system";
  if (/\.release\.test\.[cm]?[jt]sx?$/.test(file)) return "release";
  return "fast";
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(2)}s`;
}

/** Pure: sorts, finds the violations, and names the files that broke a budget. */
export function summarizeBudget(
  files: readonly FileTiming[],
  budget: BudgetFile = {},
  limits: typeof BUDGET_LIMITS = BUDGET_LIMITS,
): BudgetSummary {
  const violations: BudgetViolation[] = [];
  const workMsByTier: Partial<Record<Tier, number>> = {};
  const systemDefaultMs = budget.systemFileDefaultSeconds !== undefined ? budget.systemFileDefaultSeconds * 1000 : limits.systemFileDefaultMs;
  for (const item of files) {
    workMsByTier[item.tier] = (workMsByTier[item.tier] ?? 0) + item.ms;
    if (item.tier === "fast") {
      if (item.ms > limits.fastFileFailMs) {
        violations.push({ severity: "fail", message: `fast file over ${seconds(limits.fastFileFailMs)}: ${item.file} took ${seconds(item.ms)}` });
      } else if (item.ms > limits.fastFileWarnMs) {
        violations.push({ severity: "warn", message: `fast file over ${seconds(limits.fastFileWarnMs)}: ${item.file} took ${seconds(item.ms)}` });
      }
    }
    if (item.tier === "system") {
      const listed = budget.files?.[item.file];
      const allowed = listed !== undefined ? listed * 1000 : systemDefaultMs;
      if (item.ms > allowed) {
        violations.push({ severity: "fail", message: `system file over its ${seconds(allowed)} budget: ${item.file} took ${seconds(item.ms)}` });
      }
    }
  }
  const slowest = [...files].sort((a, b) => b.ms - a.ms).slice(0, 10);
  return { slowest, violations, workMsByTier };
}

/** Pure: the tier wall-clock budget, checked once per run when the run held one tier. */
export function tierWallViolation(
  tier: Tier,
  wallMs: number,
  limits: typeof BUDGET_LIMITS = BUDGET_LIMITS,
  budget: BudgetFile = {},
): BudgetViolation | null {
  const systemLimit = budget.systemTierSeconds !== undefined ? budget.systemTierSeconds * 1000 : limits.systemTierMs;
  const limit = tier === "fast" ? limits.fastTierMs : tier === "system" ? systemLimit : null;
  if (limit === null || wallMs <= limit) return null;
  return { severity: "fail", message: `${tier} tier took ${seconds(wallMs)}, over its ${seconds(limit)} budget` };
}

export interface TimingsFile {
  readonly updatedAt: string;
  readonly files: Readonly<Record<string, { readonly tier: Tier; readonly ms: number }>>;
}

/** Pure: timings of the files that ran now, merged over the previous file so a partial run keeps the rest. */
export function mergeTimings(previous: TimingsFile | null, ran: readonly FileTiming[], updatedAt: string): TimingsFile {
  const files: Record<string, { tier: Tier; ms: number }> = { ...(previous?.files ?? {}) };
  for (const item of ran) files[item.file] = { tier: item.tier, ms: item.ms };
  return { updatedAt, files };
}

export interface LastRunFile {
  readonly updatedAt: string;
  readonly failedFiles: readonly string[];
  readonly passedFiles: readonly string[];
}

/**
 * Pure: the failing files after this run. A file that did not run keeps its previous status, so `pnpm test:file` on one
 * file does not hide the failures of the others.
 */
export function mergeLastRun(previous: LastRunFile | null, ran: readonly FileTiming[], updatedAt: string): LastRunFile {
  const ranSet = new Set(ran.map((item) => item.file));
  const failing = new Set((previous?.failedFiles ?? []).filter((file) => !ranSet.has(file)));
  for (const item of ran) if (item.state === "failed") failing.add(item.file);
  const passed = new Set((previous?.passedFiles ?? []).filter((file) => !ranSet.has(file) && !failing.has(file)));
  for (const item of ran) if (item.state === "passed") passed.add(item.file);
  return { updatedAt, failedFiles: [...failing].sort(), passedFiles: [...passed].sort() };
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

function toRelative(root: string, moduleId: string): string {
  return path.relative(root, moduleId).split(path.sep).join("/");
}

function stateOf(module: TestModule): FileTiming["state"] {
  const state = module.state();
  if (state === "passed" || state === "failed" || state === "skipped") return state;
  return "other";
}

/** The reporter. Vitest creates it from the `reporters` entry of vitest.config.ts. */
export default class BudgetReporter implements Reporter {
  private startedAt = Date.now();
  // Vitest constructs a reporter with its own options object, so the root is always the repository root.
  private readonly root: string = repoRoot();

  onInit(): void {
    this.startedAt = Date.now();
  }

  onTestRunEnd(testModules: ReadonlyArray<TestModule>): void {
    const files: FileTiming[] = testModules.map((module) => {
      const file = toRelative(this.root, module.moduleId);
      return { file, tier: tierOfFile(file), ms: Math.round(module.diagnostic().duration), state: stateOf(module) };
    });
    const budget = readJson<BudgetFile>(path.join(this.root, "tests", "system", "budget.json")) ?? {};
    const summary = summarizeBudget(files, budget);
    const tiers = new Set(files.map((item) => item.tier));
    const wallMs = Date.now() - this.startedAt;
    const violations = [...summary.violations];
    if (tiers.size === 1) {
      const [only] = [...tiers];
      const tierViolation = only ? tierWallViolation(only, wallMs, BUDGET_LIMITS, budget) : null;
      if (tierViolation) violations.push(tierViolation);
    }

    const lines: string[] = [];
    lines.push("");
    lines.push(`Budget: ${files.length} files, run wall clock ${seconds(wallMs)}, tiers ${[...tiers].join(", ") || "none"}`);
    lines.push("10 slowest files:");
    for (const item of summary.slowest) {
      lines.push(`  ${seconds(item.ms).padStart(8)}  [${item.tier}] ${item.file}  ${item.state}`);
    }
    for (const violation of violations) {
      const strictMode = process.env.EF_TEST_BUDGET === "strict";
      const label = violation.severity === "fail" ? (strictMode ? "FAIL" : "WARN (would fail in strict)") : "WARN";
      lines.push(`  BUDGET ${label}: ${violation.message}`);
    }
    if (violations.length === 0) lines.push("  no budget violations");
    console.log(lines.join("\n"));
    const list = process.env.EF_BUDGET_LIST;
    const overruns = violations.filter((violation) => violation.severity === "fail");
    if (list && overruns.length > 0) {
      fs.mkdirSync(path.dirname(list), { recursive: true });
      fs.appendFileSync(list, overruns.map((violation) => `${violation.message}\n`).join(""));
    }

    const updatedAt = new Date().toISOString();
    const resultsDir = path.join(this.root, "test-results");
    fs.mkdirSync(resultsDir, { recursive: true });
    const timingsFile = path.join(resultsDir, "timings.json");
    fs.writeFileSync(timingsFile, `${JSON.stringify(mergeTimings(readJson<TimingsFile>(timingsFile), files, updatedAt), null, 2)}\n`);
    const lastRunFile = path.join(resultsDir, "last-run.json");
    fs.writeFileSync(lastRunFile, `${JSON.stringify(mergeLastRun(readJson<LastRunFile>(lastRunFile), files, updatedAt), null, 2)}\n`);

    const strict = process.env.EF_TEST_BUDGET === "strict";
    if (strict && violations.some((violation) => violation.severity === "fail")) {
      process.exitCode = 1;
    }
  }
}
