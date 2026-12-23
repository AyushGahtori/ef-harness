import {
  CompletenessGateRunner,
  type ChangedFile,
  type LeafAuditInput,
  type ProducedContract,
} from "@ef-harness/completeness-gate";
import type { CompletenessGateRunnerPort } from "./ports.js";

const CODE_FILE_RE = /\.(?:ts|tsx|js|jsx|mjs|cjs)$/i;
const SKIP_PRODUCE_RE = /(?:^|\/)(?:tests?|__tests__|__mocks__|fixtures?)\/|\.(?:test|spec|stories|config)\.[cm]?[jt]sx?$/i;

/** Infers exported function names from changed code files so `ast.stub` runs even when callers omit `produces`. */
function inferProducedFunctions(files: readonly ChangedFile[]): ProducedContract[] {
  const seen = new Set<string>();
  const produced: ProducedContract[] = [];
  const add = (name: string): void => {
    if (!name || seen.has(name)) return;
    seen.add(name);
    produced.push({ kind: "function", name });
  };
  for (const file of files) {
    if (file.status === "deleted") continue;
    const normalized = file.path.replaceAll("\\", "/");
    if (!CODE_FILE_RE.test(normalized) || SKIP_PRODUCE_RE.test(normalized)) continue;
    const text = file.afterText ?? "";
    if (!text) continue;
    for (const m of text.matchAll(/\bexport\s+(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/g)) {
      add(m[1]!);
    }
    if (/\bexport\s+default\s+(?:async\s+)?function\s*\(/.test(text)) {
      add("default");
    }
    for (const m of text.matchAll(
      /\bexport\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/g,
    )) {
      add(m[1]!);
    }
    for (const m of text.matchAll(
      /\bexport\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?function\b/g,
    )) {
      add(m[1]!);
    }
  }
  return produced;
}

export function verifierLeafAudit(
  overrides: Partial<LeafAuditInput> & Pick<LeafAuditInput, "taskId" | "files">,
): LeafAuditInput {
  const produces: readonly ProducedContract[] =
    overrides.produces !== undefined && overrides.produces.length > 0
      ? overrides.produces
      : inferProducedFunctions(overrides.files);
  return {
    featureId: "feature",
    actor: "worker",
    baseRef: "base",
    candidateRef: "candidate",
    schemaFields: [],
    staticData: [],
    approvedDeferralIds: [],
    excludedGeneratedPaths: [],
    seedFixturePaths: [],
    protectedTestPaths: [],
    protectedTestConfigPaths: [],
    lockedSnapshotPaths: [],
    verificationScopeGrant: false,
    writeScope: ["**"],
    integratorConflictHunks: [],
    declaredSharedFiles: [],
    errorHandlingRequiresSurface: true,
    entryPoints: [],
    registeredAssets: [],
    publicFiles: [],
    assetModuleSources: [],
    visibleExampleLiterals: [],
    deletionDeclared: false,
    justifiedTaskNotes: [],
    registry: { names: [] },
    vaultSecrets: [],
    ...overrides,
    produces,
  };
}

/**
 * `CleanVerifierRunner.verifyCandidate` calls `CompletenessGateRunnerPort`.
 * This bind runs that call on `CompletenessGateRunner.runLeafStaticAudit`.
 * `leafFor` sees the clean checkout path, not the worker slot.
 */
export function bindCompletenessGate(
  runner: CompletenessGateRunner,
  leafFor: (input: {
    readonly taskId: string;
    readonly attemptId: string;
    readonly commitSha: string;
    readonly checkoutPath: string;
  }) => LeafAuditInput,
): CompletenessGateRunnerPort {
  return {
    async runLeafStaticAudit(input) {
      const leaf = leafFor(input);
      const report = runner.runLeafStaticAudit({
        ...leaf,
        taskId: input.taskId,
        candidateRef: input.commitSha,
      });
      return {
        passed: report.passed,
        findings: report.findings.map(
          (finding) => `${finding.ruleId} ${finding.file}:${String(finding.line)} ${finding.message}`,
        ),
        fingerprint: report.fingerprint,
      };
    },
  };
}
