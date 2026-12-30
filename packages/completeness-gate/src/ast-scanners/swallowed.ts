import ts from "typescript";
import type { ProducedSymbol, StaticAuditConventions, StaticAuditFinding } from "./types.js";
import { makeFinding } from "./locate.js";
import { unwrapExpression } from "./ts-utils.js";

type HandlerOutcome = "empty" | "null" | "log-only" | "other";

export function requiresStructuredErrors(conventions: StaticAuditConventions): boolean {
  if (conventions.requireStructuredErrors === true) return true;
  return (conventions.conventionRuleIds ?? []).includes("X-11");
}

export function scanSwallowedErrors(
  file: string,
  sourceFile: ts.SourceFile,
  conventions: StaticAuditConventions,
  produces: readonly ProducedSymbol[],
): StaticAuditFinding[] {
  const findings: StaticAuditFinding[] = [];
  const structured = requiresStructuredErrors(conventions);
  const visit = (node: ts.Node): void => {
    if (ts.isCatchClause(node)) {
      const outcome = blockOutcome(node.block);
      const allowed =
        swallowAllowed(node, conventions, produces) ||
        hasExplicitSwallowAllow(sourceFile, node) ||
        (outcome === "empty" && (isSafeCleanupCatch(node) || isUnreadableParseTryCatch(node))) ||
        (outcome === "log-only" && isFireAndForgetCleanup(node));
      if (!allowed && outcome === "empty") {
        findings.push(swallowedFinding(file, sourceFile, node, "Empty catch swallows an error."));
      } else if (!allowed && outcome === "log-only" && structured) {
        findings.push(
          swallowedFinding(
            file,
            sourceFile,
            node,
            "Catch only logs, and X-11 requires the error to be surfaced, rethrown, or returned as a structured error.",
          ),
        );
      }
    }
    if (ts.isCallExpression(node) && isPromiseCatch(node)) {
      const callback = node.arguments[0];
      if (callback && isHandlerFunction(callback)) {
        const outcome = handlerOutcome(callback);
        const allowed = swallowAllowed(node, conventions, produces) || (outcome === "null" && isUnreadableBodyHandled(node));
        if (!allowed && (outcome === "empty" || outcome === "null")) {
          findings.push(swallowedFinding(file, sourceFile, node, "Promise catch swallows the rejection."));
        } else if (!allowed && outcome === "log-only" && structured) {
          findings.push(
            swallowedFinding(file, sourceFile, node, "Promise catch only logs, and X-11 requires a surfaced error."),
          );
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return findings;
}

function swallowedFinding(file: string, sourceFile: ts.SourceFile, node: ts.Node, message: string): StaticAuditFinding {
  const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  const snippet = sourceFile.getFullText().split(/\r?\n/)[position.line] ?? "";
  return makeFinding({
    ruleId: "swallowed-error",
    severity: "hard",
    file,
    line: position.line + 1,
    column: position.character + 1,
    snippet,
    message,
    remediation: "Rethrow, return a structured error, or surface it. Do not drop it in an empty catch.",
  });
}

function swallowAllowed(node: ts.Node, conventions: StaticAuditConventions, produces: readonly ProducedSymbol[]): boolean {
  const name = enclosingFunctionName(node);
  if (!name) return false;
  if ((conventions.cleanupHelperNames ?? []).includes(name)) return true;
  const symbol = produces.find((item) => item.name === name);
  return symbol?.allowsSwallowedErrors === true;
}

/**
 * Explicit policy comment `// ef-allow:swallow(<non-empty reason>)` on or inside the catch block.
 */
function hasExplicitSwallowAllow(sourceFile: ts.SourceFile, node: ts.CatchClause): boolean {
  const full = sourceFile.getFullText();
  const blockStart = node.getFullStart();
  const blockEnd = node.getEnd();
  const slice = full.slice(blockStart, blockEnd);
  return /\/\/\s*ef-allow:swallow\s*\(\s*[^)\s][^)]*\)/i.test(slice);
}

/**
 * `try { db.exec("ROLLBACK"); } catch {}` or `try { stream.close(); } catch {}` inside an enclosing
 * `catch` or `finally` block is a standard cleanup idiom where the outer error is handled or rethrown.
 */
function isSafeCleanupCatch(node: ts.CatchClause): boolean {
  const tryStmt = node.parent;
  if (!ts.isTryStatement(tryStmt)) return false;
  const tryText = tryStmt.tryBlock.getText();
  const isCleanupOp =
    /\bROLLBACK\b/i.test(tryText) ||
    /\.(?:rollback|abort|close|dispose|destroy|end|release|unlock|rmSync|unlinkSync|kill)\s*\(/i.test(tryText);
  if (!isCleanupOp) return false;
  let current: ts.Node | undefined = tryStmt.parent;
  while (current) {
    if (ts.isCatchClause(current)) return true;
    if (ts.isTryStatement(current) && current.finallyBlock && isDescendant(tryStmt, current.finallyBlock)) return true;
    if (ts.isFunctionLike(current)) return false;
    current = current.parent;
  }
  return false;
}

function isDescendant(node: ts.Node, ancestor: ts.Node): boolean {
  let current: ts.Node | undefined = node;
  while (current) {
    if (current === ancestor) return true;
    current = current.parent;
  }
  return false;
}

/** Log-only catch inside a `finally` block or fire-and-forget cleanup/telemetry helper. */
function isFireAndForgetCleanup(node: ts.CatchClause): boolean {
  const name = enclosingFunctionName(node);
  if (name && /^(?:cleanup|dispose|close|teardown|flush|report|track|recordTelemetry|logMetric)/i.test(name)) {
    return true;
  }
  let current: ts.Node | undefined = node.parent;
  while (current) {
    if (ts.isTryStatement(current) && current.finallyBlock && isDescendant(node, current.finallyBlock)) return true;
    if (ts.isFunctionLike(current)) return false;
    current = current.parent;
  }
  return false;
}

/**
 * `let body: unknown = null; try { body = await req.json(); } catch {}` (or `JSON.parse(...)` / `new URL(...)`)
 * followed by a null/falsy check on `body` — the `try/catch` equivalent of `await req.json().catch(() => null)`.
 */
function isUnreadableParseTryCatch(node: ts.CatchClause): boolean {
  const tryStmt = node.parent;
  if (!ts.isTryStatement(tryStmt)) return false;
  const stmts = tryStmt.tryBlock.statements.filter((s) => !ts.isEmptyStatement(s));
  if (stmts.length === 0 || stmts.length > 2) return false;
  const tryText = tryStmt.tryBlock.getText();
  if (!/(?:\.json\s*\(\s*\)|JSON\.parse\s*\(|new\s+URL\s*\()/.test(tryText)) return false;
  // Find an assigned identifier in the try block (e.g. `body = await req.json()` or `parsed = JSON.parse(raw)`).
  let assignedName: string | null = null;
  for (const stmt of stmts) {
    if (
      ts.isExpressionStatement(stmt) &&
      ts.isBinaryExpression(stmt.expression) &&
      stmt.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(stmt.expression.left)
    ) {
      assignedName = stmt.expression.left.text;
    }
  }
  if (!assignedName) return false;
  let scope: ts.Node = tryStmt.parent;
  while (!ts.isBlock(scope) && !ts.isSourceFile(scope)) scope = scope.parent;
  const afterPos = tryStmt.getEnd();
  const uses: ts.Identifier[] = [];
  const look = (child: ts.Node): void => {
    if (
      ts.isIdentifier(child) &&
      child.getStart() >= afterPos &&
      child.text === assignedName &&
      !isMemberName(child)
    ) {
      uses.push(child);
    }
    ts.forEachChild(child, look);
  };
  look(scope);
  return uses.length > 0 && (uses.some(meetsNull) || !uses.some(readsInto));
}

function enclosingFunctionName(node: ts.Node): string | undefined {
  let current: ts.Node | undefined = node;
  while (current) {
    if (ts.isFunctionDeclaration(current) && current.name) return current.name.text;
    if (ts.isMethodDeclaration(current) && ts.isIdentifier(current.name)) return current.name.text;
    if (ts.isFunctionExpression(current) && current.name) return current.name.text;
    if ((ts.isArrowFunction(current) || ts.isFunctionExpression(current)) && ts.isVariableDeclaration(current.parent)) {
      if (ts.isIdentifier(current.parent.name)) return current.parent.name.text;
    }
    current = current.parent;
  }
  return undefined;
}

/**
 * `const body = await response.json().catch(() => null)`: an answer without readable JSON becomes null, and the code
 * after it decides what that means. Only a later use that can meet the null counts.
 */
function isUnreadableBodyHandled(node: ts.CallExpression): boolean {
  const target = ts.isPropertyAccessExpression(node.expression) ? unwrapExpression(node.expression.expression) : node;
  if (!ts.isCallExpression(target) || target.arguments.length > 0) return false;
  if (!ts.isPropertyAccessExpression(target.expression) || target.expression.name.text !== "json") return false;
  let holder: ts.Node = node.parent;
  while (ts.isAwaitExpression(holder) || ts.isParenthesizedExpression(holder) || ts.isAsExpression(holder)) holder = holder.parent;
  if (!ts.isVariableDeclaration(holder) || !ts.isIdentifier(holder.name)) return false;
  const own = holder.name;
  let scope: ts.Node = holder;
  while (!ts.isBlock(scope) && !ts.isSourceFile(scope)) scope = scope.parent;
  const uses: ts.Identifier[] = [];
  const look = (child: ts.Node): void => {
    if (ts.isIdentifier(child) && child !== own && child.text === own.text && !isMemberName(child)) uses.push(child);
    ts.forEachChild(child, look);
  };
  look(scope);
  // Unused, nothing ever looks. A test of the value covers the rest; without one only reading into the null breaks.
  return uses.length > 0 && (uses.some(meetsNull) || !uses.some(readsInto));
}

const isMemberName = (name: ts.Identifier): boolean =>
  (ts.isPropertyAccessExpression(name.parent) || ts.isPropertyAssignment(name.parent)) && name.parent.name === name;

/** `body.x`, `body[x]` or `const { x } = body`: each throws on null. */
function readsInto(use: ts.Expression): boolean {
  let node: ts.Node = use;
  while (ts.isParenthesizedExpression(node.parent) || ts.isAsExpression(node.parent) || ts.isNonNullExpression(node.parent)) node = node.parent;
  const parent = node.parent;
  if ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === node) return true;
  return ts.isVariableDeclaration(parent) && parent.initializer === node && !ts.isIdentifier(parent.name);
}

/** A test for it, optional access, a fallback or a comparison: ways of looking that also work when it is null. */
function meetsNull(use: ts.Expression): boolean {
  let node: ts.Node = use;
  while (ts.isParenthesizedExpression(node.parent) || ts.isAsExpression(node.parent) || ts.isNonNullExpression(node.parent)) node = node.parent;
  const parent = node.parent;
  if ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === node) return parent.questionDotToken !== undefined;
  if (ts.isPrefixUnaryExpression(parent)) return parent.operator === ts.SyntaxKind.ExclamationToken;
  if (ts.isTypeOfExpression(parent)) return true;
  if (ts.isConditionalExpression(parent)) return parent.condition === node;
  if (ts.isIfStatement(parent) || ts.isWhileStatement(parent)) return parent.expression === node;
  if (!ts.isBinaryExpression(parent)) return false;
  const kind = parent.operatorToken.kind;
  if (kind >= ts.SyntaxKind.LessThanToken && kind <= ts.SyntaxKind.ExclamationEqualsEqualsToken) return true;
  if (kind === ts.SyntaxKind.InstanceOfKeyword) return true;
  if (kind === ts.SyntaxKind.AmpersandAmpersandToken || kind === ts.SyntaxKind.BarBarToken || kind === ts.SyntaxKind.QuestionQuestionToken) return true;
  return false;
}

function isPromiseCatch(node: ts.CallExpression): boolean {
  const expression = node.expression;
  if (!ts.isPropertyAccessExpression(expression)) return false;
  return expression.name.text === "catch";
}

function isHandlerFunction(node: ts.Node): node is ts.ArrowFunction | ts.FunctionExpression {
  const expression = ts.isExpression(node) ? unwrapExpression(node) : node;
  return ts.isArrowFunction(expression) || ts.isFunctionExpression(expression);
}

function handlerOutcome(node: ts.ArrowFunction | ts.FunctionExpression): HandlerOutcome {
  const unwrapped = unwrapExpression(node);
  if (!ts.isArrowFunction(unwrapped) && !ts.isFunctionExpression(unwrapped)) return "other";
  const body = unwrapped.body;
  if (!ts.isBlock(body)) {
    if (isNullish(body)) return "null";
    if (isConsoleLogOrError(body)) return "log-only";
    return "other";
  }
  return blockOutcome(body);
}

function blockOutcome(block: ts.Block): HandlerOutcome {
  const statements = block.statements.filter((statement) => !ts.isEmptyStatement(statement));
  if (statements.length === 0) return "empty";
  if (
    statements.length === 1 &&
    statements[0] &&
    ts.isReturnStatement(statements[0]) &&
    statements[0].expression &&
    isNullish(statements[0].expression)
  ) {
    return "null";
  }
  if (statements.every((statement) => ts.isExpressionStatement(statement) && isConsoleLogOrError(statement.expression))) {
    return "log-only";
  }
  return "other";
}

function isNullish(expression: ts.Expression): boolean {
  const node = unwrapExpression(expression);
  if (node.kind === ts.SyntaxKind.NullKeyword) return true;
  if (ts.isIdentifier(node) && node.text === "undefined") return true;
  if (ts.isVoidExpression(node)) {
    const operand = unwrapExpression(node.expression);
    if (ts.isNumericLiteral(operand) && operand.text === "0") return true;
  }
  return false;
}

function isConsoleLogOrError(expression: ts.Expression): boolean {
  const node = unwrapExpression(expression);
  const call = ts.isVoidExpression(node) ? unwrapExpression(node.expression) : node;
  if (!ts.isCallExpression(call)) return false;
  if (!ts.isPropertyAccessExpression(call.expression)) return false;
  if (!ts.isIdentifier(call.expression.expression) || call.expression.expression.text !== "console") return false;
  return call.expression.name.text === "log" || call.expression.name.text === "error";
}
