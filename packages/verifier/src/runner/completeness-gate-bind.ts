import {
  CompletenessGateRunner,
  type ChangedFile,
  type LeafAuditInput,
  type ProducedContract,
} from "@ef-harness/completeness-gate";
import ts from "typescript";
import type { CompletenessGateRunnerPort } from "./ports.js";

const CODE_FILE_RE = /\.(?:ts|tsx|js|jsx|mjs|cjs)$/i;
const SKIP_PRODUCE_RE = /(?:^|\/)(?:tests?|__tests__|__mocks__|fixtures?)\/|\.(?:test|spec|stories|config)\.[cm]?[jt]sx?$/i;
/** A function with no input named for work it has to do; `getInitialItems` returning `[]` is simply right. */
const WORKS_RE = /^(?:load|fetch|read|save|delete|remove|update)(?=[A-Z])/;
const MEANS_EMPTY_RE = /initial|empty|default|blank|noop/i;

/**
 * Whether an empty or constant body would be wrong here. Ordinary code is full of small functions that return a plain
 * value, so only these are held: one that takes input and does nothing with it, one named for work it cannot do
 * without doing something, the app's root component, and a body that only says it is not written yet.
 */
function couldBeStub(name: string, node: ts.FunctionLikeDeclaration): boolean {
  const body = node.body;
  if (body === undefined || /^_?no_?op/i.test(name)) return false;
  const statements = ts.isBlock(body) ? body.statements.filter((statement) => !ts.isEmptyStatement(statement)) : null;
  if (statements?.length === 1 && ts.isThrowStatement(statements[0]!)) return true;
  const empty = statements !== null && (statements.length === 0 || (statements.length === 1 && ts.isReturnStatement(statements[0]!) && statements[0]!.expression === undefined));
  // A parameter written `_x` is ignored on purpose; nothing at all done with any input is still nothing done.
  const takesInput = node.parameters.some((parameter) => empty || !(ts.isIdentifier(parameter.name) && parameter.name.text.startsWith("_")));
  return takesInput || name === "App" || (node.parameters.length === 0 && WORKS_RE.test(name) && !MEANS_EMPTY_RE.test(name));
}

/** Names exported functions of changed code, so `ast.stub` runs even when callers omit `produces`. */
function inferProducedFunctions(files: readonly ChangedFile[]): ProducedContract[] {
  const produced = new Map<string, ProducedContract>();
  for (const file of files) {
    if (file.status === "deleted") continue;
    const normalized = file.path.replaceAll("\\", "/");
    if (!CODE_FILE_RE.test(normalized) || SKIP_PRODUCE_RE.test(normalized) || !file.afterText) continue;
    const source = ts.createSourceFile(normalized, file.afterText, ts.ScriptTarget.Latest, true);
    const add = (name: string, node: ts.FunctionLikeDeclaration): void => {
      if (couldBeStub(name, node)) produced.set(name, { kind: "function", name });
    };
    for (const statement of source.statements) {
      if (!ts.canHaveModifiers(statement) || !ts.getModifiers(statement)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) continue;
      if (ts.isFunctionDeclaration(statement)) add(statement.name?.text ?? "default", statement);
      else if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          const value = declaration.initializer;
          if (ts.isIdentifier(declaration.name) && value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value))) add(declaration.name.text, value);
        }
      }
    }
  }
  return [...produced.values()];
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
    // Without a list from the caller there is nothing to hold a name to: localStorage keys and routes would all fail.
    ...(overrides.registry === undefined ? { namesUnlisted: true } : {}),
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
