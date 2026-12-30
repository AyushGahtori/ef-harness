/**
 * W2.1 Clean-Context Feature-Boundary Spec-Compliance Critic.
 *
 * Runs once per feature before merge with ZERO worker conversation history.
 * Reads ONLY:
 *   1. Active `basis='explicit'` owner decisions & rules
 *   2. Active contracts owned/consumed by the feature
 *   3. Recorded worker assumptions in the `assumptions` ledger
 *   4. The feature's Git diff
 *
 * Enforces a strict citation schema: every violation MUST cite an existing project record ID
 * (decision, rule, contract, or assumption) and a concrete file path + evidence snippet.
 * Uncited style opinions or hallucinated citations are automatically discarded.
 */
import type { ProjectStateDb } from "@ef-harness/db";
import { listProjectAssumptions, type AssumptionLedgerEntry } from "./worker-tools.js";

export interface AuthoritativeSpecRecord {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly text: string;
  readonly basis: string | null;
  readonly feature: string | null;
}

export interface SpecCriticViolation {
  readonly recordId: string;
  readonly severity: "blocker" | "warning";
  readonly filePath: string;
  readonly summary: string;
  readonly evidence: string;
}

export interface FeatureSpecCriticResult {
  readonly ok: boolean;
  readonly featureId: string;
  readonly citedViolations: readonly SpecCriticViolation[];
  readonly discardedUncitedCount: number;
  readonly checkedRecordIds: readonly string[];
  readonly checkedAssumptionIds: readonly string[];
  readonly prompt: { readonly system: string; readonly user: string };
}

export function loadFeatureSpecContext(
  stateDb: ProjectStateDb,
  featureId: string,
): {
  readonly records: readonly AuthoritativeSpecRecord[];
  readonly assumptions: readonly AssumptionLedgerEntry[];
} {
  const rows = stateDb.writer.all(
    `SELECT id, kind, title, text, basis, feature
       FROM nodes
      WHERE status = 'active'
        AND (
          (kind IN ('decision', 'rule') AND (basis = 'explicit' OR feature = ? OR feature IS NULL))
          OR (kind = 'contract' AND (feature = ? OR feature IS NULL))
        )
      ORDER BY CASE WHEN basis = 'explicit' THEN 0 ELSE 1 END, nid ASC
      LIMIT 80`,
    [featureId, featureId],
  ) as Array<{
    id: string;
    kind: string;
    title: string | null;
    text: string | null;
    basis: string | null;
    feature: string | null;
  }>;

  const records: AuthoritativeSpecRecord[] = rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    title: r.title ?? "",
    text: (r.text ?? "").slice(0, 1200),
    basis: r.basis,
    feature: r.feature,
  }));

  const assumptions = listProjectAssumptions(stateDb, 100).filter(
    (a) => a.feature === null || a.feature === featureId,
  );

  return { records, assumptions };
}

/**
 * Parses a critic model's JSON response and discards any finding that fails strict citation checks
 * (missing/unknown recordId, missing filePath, or missing evidence).
 */
export function parseSpecCriticVerdict(
  raw: unknown,
  validRecordIds: ReadonlySet<string>,
): { readonly violations: SpecCriticViolation[]; readonly discardedCount: number } {
  const obj = typeof raw === "string" ? safeJsonParse(raw) : raw;
  const list =
    obj !== null && typeof obj === "object" && Array.isArray((obj as { violations?: unknown }).violations)
      ? ((obj as { violations: unknown[] }).violations as unknown[])
      : [];

  const violations: SpecCriticViolation[] = [];
  let discardedCount = 0;
  for (const item of list) {
    if (!item || typeof item !== "object") {
      discardedCount += 1;
      continue;
    }
    const rec = item as Record<string, unknown>;
    const recordId = typeof rec.recordId === "string" ? rec.recordId.trim() : "";
    const filePath = typeof rec.filePath === "string" ? rec.filePath.trim() : "";
    const summary = typeof rec.summary === "string" ? rec.summary.trim() : "";
    const evidence = typeof rec.evidence === "string" ? rec.evidence.trim() : "";
    const severity = rec.severity === "warning" ? "warning" : "blocker";
    if (!recordId || !validRecordIds.has(recordId) || !filePath || !summary || !evidence) {
      discardedCount += 1;
      continue;
    }
    violations.push({ recordId, severity, filePath, summary, evidence });
  }
  return { violations, discardedCount };
}

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(text.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

/** Deterministic fast-path checks against explicit owner decisions in the diff (zero model tokens). */
function deterministicSpecChecks(
  records: readonly AuthoritativeSpecRecord[],
  diffText: string,
  changedFiles: readonly string[],
): SpecCriticViolation[] {
  const violations: SpecCriticViolation[] = [];
  const addedLines = diffText
    .split(/\r?\n/)
    .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
    .map((line) => line.slice(1))
    .join("\n");
  const primaryFile = changedFiles[0] ?? "(diff)";

  for (const rec of records) {
    const body = `${rec.title} ${rec.text}`.toLowerCase();

    // 1. Explicit no-online-payments / no-Stripe decision violated by Stripe import/dependency
    if (/\bno\s+(online\s+)?payments?\b|\bno\s+stripe\b/.test(body)) {
      const stripeHit = /(?:from\s+["']stripe["']|require\(["']stripe["']\)|"stripe"\s*:)/.exec(addedLines);
      if (stripeHit) {
        violations.push({
          recordId: rec.id,
          severity: "blocker",
          filePath: primaryFile,
          summary: `Diff introduces Stripe/payment dependency despite explicit decision ${rec.id} ("${rec.title}").`,
          evidence: stripeHit[0],
        });
      }
    }

    // 2. Explicit soft-delete / archive decision violated by raw SQL hard DELETE on domain table
    if (/\bsoft[- ]?delet|\barchived_at\b|\b30[- ]?day\s+restor/.test(body)) {
      const hardDelete = /\bDELETE\s+FROM\s+(products|orders|items|catalog)\b/i.exec(addedLines);
      if (hardDelete && !/archived_at/i.test(addedLines)) {
        violations.push({
          recordId: rec.id,
          severity: "blocker",
          filePath: primaryFile,
          summary: `Diff executes hard SQL DELETE without soft-delete archiving required by ${rec.id}.`,
          evidence: hardDelete[0],
        });
      }
    }

    // 3. Explicit no-public-signup decision violated by public registration route
    if (/\bno\s+public\s+(self[- ]?)?(sign[- ]?up|registr)/.test(body)) {
      const signupRoute = changedFiles.find((f) => /\/(?:register|signup)\/route\.[jt]sx?$/i.test(f.replaceAll("\\", "/")));
      if (signupRoute) {
        violations.push({
          recordId: rec.id,
          severity: "blocker",
          filePath: signupRoute,
          summary: `Public signup/register route added despite explicit decision ${rec.id}.`,
          evidence: signupRoute,
        });
      }
    }
  }
  return violations;
}

export function buildFeatureSpecCriticPrompt(input: {
  readonly featureId: string;
  readonly records: readonly AuthoritativeSpecRecord[];
  readonly assumptions: readonly AssumptionLedgerEntry[];
  readonly diffText: string;
}): { readonly system: string; readonly user: string } {
  const system = [
    "You are EF Harness's clean-context Feature Spec-Compliance Critic.",
    "Audit ONLY whether the feature diff violates any listed authoritative owner decision, rule, or contract, or relies on an unsafe assumption.",
    "Every reported violation MUST cite an exact recordId from the provided list, a concrete filePath, and direct evidence from the diff.",
    "Do NOT report uncited style preferences or refactoring nits.",
    'Return ONLY JSON: {"violations":[{"recordId":"...","severity":"blocker|warning","filePath":"...","summary":"...","evidence":"..."}]}',
  ].join("\n");

  const user = [
    `Feature: ${input.featureId}`,
    `Authoritative Records (${String(input.records.length)}):`,
    ...input.records.map((r) => `- [${r.id}] (${r.kind}${r.basis ? `/${r.basis}` : ""}) ${r.title}: ${r.text}`),
    `Recorded Assumptions (${String(input.assumptions.length)}):`,
    ...(input.assumptions.length > 0
      ? input.assumptions.map((a) => `- [${a.id}] (${a.impact}/${a.status}) ${a.topic}: ${a.assumption}`)
      : ["- (none)"]),
    `Feature Diff (bounded):\n${input.diffText.slice(0, 24_000)}`,
  ].join("\n");

  return { system, user };
}

/**
 * Evaluates a feature diff before merge against explicit owner decisions, contracts, and assumptions.
 * Optionally delegates to a clean-context model evaluator whose output is filtered through the strict citation schema.
 */
export async function runFeatureSpecCritic(input: {
  readonly stateDb: ProjectStateDb;
  readonly featureId: string;
  readonly diffText: string;
  readonly changedFiles: readonly string[];
  readonly evaluateModel?: (prompt: { readonly system: string; readonly user: string }) => Promise<unknown>;
}): Promise<FeatureSpecCriticResult> {
  const { records, assumptions } = loadFeatureSpecContext(input.stateDb, input.featureId);
  const validIds = new Set<string>([...records.map((r) => r.id), ...assumptions.map((a) => a.id)]);
  const prompt = buildFeatureSpecCriticPrompt({
    featureId: input.featureId,
    records,
    assumptions,
    diffText: input.diffText,
  });

  const detViolations = deterministicSpecChecks(records, input.diffText, input.changedFiles);
  let modelViolations: SpecCriticViolation[] = [];
  let discardedUncitedCount = 0;

  if (input.evaluateModel && validIds.size > 0) {
    const raw = await input.evaluateModel(prompt);
    const parsed = parseSpecCriticVerdict(raw, validIds);
    modelViolations = parsed.violations;
    discardedUncitedCount = parsed.discardedCount;
  }

  const citedViolations = [...detViolations, ...modelViolations];
  const hasBlocker = citedViolations.some((v) => v.severity === "blocker");
  return {
    ok: !hasBlocker,
    featureId: input.featureId,
    citedViolations,
    discardedUncitedCount,
    checkedRecordIds: records.map((r) => r.id),
    checkedAssumptionIds: assumptions.map((a) => a.id),
    prompt,
  };
}
