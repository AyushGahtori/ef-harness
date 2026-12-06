import { FeaturePlanError } from "./errors.js";
import type { CheckKind, Diversity, HeldBackCase } from "./types.js";

export interface LintIssue {
  readonly code:
    | "tautology"
    | "zero_assertions"
    | "flaky_clock"
    | "flaky_sleep"
    | "flaky_timer"
    | "live_network"
    | "private_path"
    | "tailwind_selector"
    | "public_contract";
  readonly message: string;
}

const EXPECT_MATCHER =
  /expect\(\s*([^()\n]*?)\s*\)\s*(\.not)?\s*\.\s*(toBeDefined|toBeUndefined|toBeTruthy|toBeFalsy|toBeNull|toBe|toEqual)\s*\(\s*([^()\n]*?)\s*\)/g;

const PRIVATE_PATH = /(?:^|[\s"'`(])((?:src|app|packages)\/[A-Za-z0-9_./-]+\.(?:ts|tsx|js|jsx))/g;
const TAILWIND =
  /className\s*[:=]|tailwind|\b(?:bg|text|flex|grid|px|py|pt|pb|pl|pr|rounded|shadow|w|h)-[A-Za-z0-9[\]/-]+/;
const UI_HOOK = /getByRole\s*\(|getByLabelText\s*\(|getByTestId\s*\(|\brole\s*[:=]|aria-label|data-testid/;
const STATUS = /\b[1-5]\d{2}\b/;
const ROUTE = /\/[A-Za-z0-9_./{}:-]+/;

export function caseText(parts: {
  readonly assertion: string;
  readonly input: string;
  readonly expected: string;
  readonly entryPoint: string;
}): string {
  return [parts.assertion, parts.input, parts.expected, parts.entryPoint].join("\n");
}

export function lintOracleCase(
  parts: {
    readonly assertion: string;
    readonly input: string;
    readonly expected: string;
    readonly entryPoint: string;
    readonly kind: CheckKind;
  },
  publicPaths: readonly string[] = [],
): LintIssue[] {
  const text = caseText(parts);
  const issues: LintIssue[] = [];
  if (isTautology(text)) {
    issues.push({
      code: "tautology",
      message:
        "Demand a concrete observation. Reject an assertion that cannot fail, a value compared with itself, and vacuous matchers such as toBeDefined(). toBeUndefined() on the value under test is allowed.",
    });
  }
  const assertions = text.match(/\bexpect\s*\(|\bassert\s*\(/g)?.length ?? 0;
  if (assertions === 0) {
    issues.push({ code: "zero_assertions", message: "Demand at least one concrete assertion" });
  }
  if (/Date\.now\s*\(/.test(text)) {
    issues.push({
      code: "flaky_clock",
      message: "Demand deterministic clock or event awaits; reject Date.now()",
    });
  }
  if (/\bsleep\s*\(/.test(text)) {
    issues.push({
      code: "flaky_sleep",
      message: "Demand deterministic clock or event awaits; reject sleep()",
    });
  }
  if (/\bsetTimeout\s*\(|\bsetInterval\s*\(/.test(text)) {
    issues.push({
      code: "flaky_timer",
      message: "Demand deterministic clock or event awaits; reject setTimeout()",
    });
  }
  for (const url of text.match(/https?:\/\/[^\s"'`)]+/gi) ?? []) {
    if (!isLoopback(url)) {
      issues.push({
        code: "live_network",
        message: `Reject live external URL ${url}; use a loopback mock endpoint`,
      });
    }
  }
  for (const match of text.matchAll(PRIVATE_PATH)) {
    const found = match[1];
    if (!found) continue;
    const allowed = publicPaths.some((path) => path.replaceAll("\\", "/") === found);
    if (!allowed || found.includes("/internal/") || found.includes("/private/")) {
      issues.push({
        code: "private_path",
        message: `Assertion references private path ${found} instead of a public contract`,
      });
    }
  }
  if (TAILWIND.test(text)) {
    issues.push({
      code: "tailwind_selector",
      message: "Target a semantic role, label, or test-contract hook instead of a Tailwind class",
    });
  }
  issues.push(...addressingIssues(parts.kind, text));
  return issues;
}

export function lintHeldBack(check: HeldBackCase, publicPaths: readonly string[] = []): LintIssue[] {
  return lintOracleCase(
    {
      assertion: check.assertion,
      input: check.input,
      expected: check.expected,
      entryPoint: check.entryPoint,
      kind: check.kind,
    },
    publicPaths,
  );
}

export function isTautology(text: string): boolean {
  EXPECT_MATCHER.lastIndex = 0;
  for (const match of text.matchAll(EXPECT_MATCHER)) {
    const subject = collapse(match[1] ?? "");
    const negated = Boolean(match[2]);
    const matcher = match[3] ?? "";
    const expected = collapse(match[4] ?? "");
    if (negated) {
      if (matcher === "toBeDefined" && subject === "undefined") return true;
      continue;
    }
    if ((matcher === "toBe" || matcher === "toEqual") && subject.length > 0 && subject === expected) return true;
    if (matcher === "toBeTruthy" && (subject === "true" || isAlwaysTruthyLiteral(subject))) return true;
    if (matcher === "toBeFalsy" && (subject === "false" || isAlwaysFalsyLiteral(subject))) return true;
    if (matcher === "toBeUndefined" && subject === "undefined") return true;
    if (matcher === "toBeNull" && subject === "null") return true;
    if (matcher === "toBeDefined") return true;
    if ((matcher === "toBeTruthy" || matcher === "toBeFalsy") && !isFieldObservation(subject)) return true;
  }
  return false;
}

function isFieldObservation(subject: string): boolean {
  if (/\bstatus$/.test(subject)) return false;
  const dotted = subject.split(".").filter((part) => part.length > 0);
  return dotted.length >= 3;
}

function isAlwaysTruthyLiteral(subject: string): boolean {
  return subject === "true" || /^["'`].+["'`]$/.test(subject) || /^[1-9]\d*$/.test(subject);
}

function isAlwaysFalsyLiteral(subject: string): boolean {
  return subject === "false" || subject === "0" || subject === "null" || subject === "undefined" || subject === '""' || subject === "''";
}

function collapse(value: string): string {
  return value.replace(/\s+/g, "");
}

function addressingIssues(kind: CheckKind, text: string): LintIssue[] {
  if (kind === "ui" && !UI_HOOK.test(text)) {
    return [
      {
        code: "public_contract",
        message: "UI checks must target an accessible role, label, or data-testid hook",
      },
    ];
  }
  if (kind === "api" && (!ROUTE.test(text) || !STATUS.test(text))) {
    return [
      {
        code: "public_contract",
        message: "API checks must target a canonical route and an HTTP status code",
      },
    ];
  }
  if (kind === "unit" && text.trim().length === 0) {
    return [{ code: "public_contract", message: "Unit checks must target the public entry point" }];
  }
  return [];
}

export function isLoopback(raw: string): boolean {
  let host = "";
  try {
    host = new URL(raw).hostname.toLowerCase();
  } catch {
    return false;
  }
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
}

export function repairReasons(issues: readonly LintIssue[]): string[] {
  const reasons: string[] = [];
  if (issues.some((issue) => issue.code === "tautology" || issue.code === "zero_assertions")) {
    reasons.push("Demand concrete value assertions and deterministic clock or event awaits");
  }
  if (issues.some((issue) => issue.code === "flaky_clock" || issue.code === "flaky_sleep" || issue.code === "flaky_timer")) {
    reasons.push("Demand deterministic clock or event awaits");
  }
  if (issues.some((issue) => issue.code === "live_network")) {
    reasons.push("Use local loopback test env or mocks; reject live external URLs");
  }
  if (issues.some((issue) => issue.code === "public_contract" || issue.code === "tailwind_selector" || issue.code === "private_path")) {
    reasons.push("Target semantic accessible roles or canonical routes and JSON schemas");
  }
  if (reasons.length === 0) {
    reasons.push("Demand concrete value assertions and deterministic clock or event awaits");
  }
  return reasons;
}

export function assertLintClean(issues: readonly LintIssue[], checkId: string): void {
  if (issues.length === 0) return;
  throw new FeaturePlanError("oracle_lint", `Hidden check ${checkId} failed oracle lint`, {
    checkId,
    issues: issues.map((issue) => ({ code: issue.code, message: issue.message })),
  });
}

export function diversityGap(present: ReadonlySet<Diversity>): string[] {
  const missing: string[] = [];
  if (!present.has("happy")) missing.push("happy");
  if (!present.has("boundary")) missing.push("boundary");
  if (!present.has("negative") && !present.has("adversarial")) missing.push("negative");
  return missing;
}
