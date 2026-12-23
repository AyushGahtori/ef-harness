import ts from "typescript";
import {
  createCompletenessGateRunner,
  type ChangedFile,
  type CompletenessGateRunner,
  type LeafAuditInput,
  type StaticAuditFinding,
  type WorkspaceFile,
} from "@ef-harness/completeness-gate";

/**
 * "Nothing uses this export yet" needs the plan to name the future consumer. The build has no such list and no wiring
 * step, so a module written for a later task would always be rejected. Until the plan supplies consumers, these two
 * rules do not reject work. Every other hard rule still does.
 */
const ADVISORY_UNTIL_PLANNED = new Set(["check9.dead-export", "check9.unused-file"]);
const JS_TS_RE = /\.(?:ts|tsx|js|jsx|mjs|cjs)$/i;
const HTML_RE = /\.html?$/i;
const TEST_FILE_RE = /(?:^|\/)(?:tests?|__tests__)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i;
const DOM_EVENTS = new Set(["click", "submit", "change", "input"]);

function scriptKindFor(file: string): ts.ScriptKind {
  if (/\.tsx$/i.test(file)) return ts.ScriptKind.TSX;
  if (/\.jsx$/i.test(file)) return ts.ScriptKind.JSX;
  if (/\.[cm]?js$/i.test(file)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function allWorkspaceJs(input: LeafAuditInput): readonly WorkspaceFile[] {
  const byPath = new Map<string, string>();
  for (const wf of input.workspaceFiles ?? []) {
    if (JS_TS_RE.test(wf.path)) byPath.set(wf.path.replaceAll("\\", "/"), wf.content);
  }
  for (const cf of input.files) {
    if (cf.status !== "deleted" && JS_TS_RE.test(cf.path)) {
      byPath.set(cf.path.replaceAll("\\", "/"), cf.afterText ?? "");
    }
  }
  return [...byPath.entries()].map(([path, content]) => ({ path, content }));
}

function workspaceHasSubmitListener(jsFiles: readonly WorkspaceFile[]): boolean {
  return jsFiles.some(
    (f) => /addEventListener\(\s*["']submit["']/.test(f.content) || /\.onsubmit\s*=/.test(f.content),
  );
}

/** True when a JS file wires a real click/event listener for an HTML element id or selector. */
function jsWiresButtonId(jsFiles: readonly WorkspaceFile[], id: string): boolean {
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const file of jsFiles) {
    const text = file.content;
    if (!text.includes(id)) continue;
    // Direct inline chain: document.getElementById("x").addEventListener("click", ...) or .onclick = ...
    if (
      new RegExp(
        `(?:getElementById\\(\\s*["']${escaped}["']\\s*\\)|querySelector\\(\\s*["']#${escaped}["']\\s*\\))\\s*\\??\\.\\s*(?:addEventListener\\s*\\(|onclick\\s*=)`,
      ).test(text)
    ) {
      return true;
    }
    // Variable binding: const btn = document.getElementById("x"); ... btn.addEventListener("click", ...)
    const bindRe = new RegExp(
      `\\b(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*(?:document\\.)?(?:getElementById\\(\\s*["']${escaped}["']\\s*\\)|querySelector\\(\\s*["']#${escaped}["']\\s*\\))`,
      "g",
    );
    for (const match of text.matchAll(bindRe)) {
      const varName = match[1]!;
      const varEsc = varName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (new RegExp(`\\b${varEsc}\\s*\\??\\.\\s*(?:addEventListener\\s*\\(|onclick\\s*=)`).test(text)) {
        return true;
      }
    }
    // Delegated click handler referencing `#id` or `id === "x"`.
    if (
      /addEventListener\(\s*["']click["']/.test(text) &&
      new RegExp(`closest\\(\\s*["']#${escaped}["']\\s*\\)|\\.id\\s*===?\\s*["']${escaped}["']`).test(text)
    ) {
      return true;
    }
  }
  return false;
}

/** True when any button tag on the HTML line is wired via type="submit", inline onclick, or a JS listener. */
function htmlButtonIsWired(lineText: string, jsFiles: readonly WorkspaceFile[]): boolean {
  const tags = [...lineText.matchAll(/<button\b[^>]*>/gi)];
  if (tags.length === 0) return false;
  return tags.every((m) => {
    const tag = m[0];
    if (/\btype\s*=\s*["']submit["']/i.test(tag)) return true;
    if (/\bonclick\s*=/i.test(tag)) return true;
    const idMatch = /\bid\s*=\s*["']([^"']+)["']/i.exec(tag);
    if (idMatch?.[1] && jsWiresButtonId(jsFiles, idMatch[1])) return true;
    // Collection selector such as data-filter="..." wired via `data-filter` or `dataset.filter` + addEventListener("click", ...)
    const dataAttr = /\b(data-[a-z0-9-]+)\s*=/i.exec(tag)?.[1];
    if (dataAttr) {
      const camel = dataAttr.slice(5).replace(/-([a-z0-9])/gi, (_m, c: string) => c.toUpperCase());
      if (
        jsFiles.some(
          (f) =>
            (f.content.includes(dataAttr) || f.content.includes(`dataset.${camel}`)) &&
            /addEventListener\(\s*["']click["']/.test(f.content),
        )
      ) {
        return true;
      }
    }
    const clsMatch = /\bclass\s*=\s*["']([^"']+)["']/i.exec(tag);
    if (clsMatch?.[1]) {
      const classes = clsMatch[1].split(/\s+/).filter(Boolean);
      if (
        classes.some((cls) =>
          jsFiles.some(
            (f) => f.content.includes(`.${cls}`) && /addEventListener\(\s*["']click["']/.test(f.content),
          ),
        )
      ) {
        return true;
      }
    }
    return false;
  });
}

function isFalsePositiveFinding(
  finding: StaticAuditFinding,
  input: LeafAuditInput,
  jsFiles: readonly WorkspaceFile[],
  fileTextByPath: ReadonlyMap<string, string>,
): boolean {
  // Greenfield builds do not populate a canonical name registry; flagging every PORT / route / table is pure noise.
  if (finding.ruleId === "check10.unregistered-name" && input.registry.names.length === 0) {
    return true;
  }

  const normalizedPath = finding.file.replaceAll("\\", "/");
  const fullText = fileTextByPath.get(normalizedPath) ?? "";
  const lineText = fullText ? (fullText.split(/\r?\n/)[finding.line - 1] ?? finding.snippet) : finding.snippet;

  // Domain word "todo" in identifiers, HTML ids, imports, or JSDoc prose (not an uppercase TODO or `// todo:` directive).
  if (finding.ruleId === "ast.marker" && /Unfinished marker "todo"/i.test(finding.message)) {
    const hasUppercaseTodo = /\bTODO\b/.test(lineText);
    const hasTodoDirective = /(?:\/\/|\/\*|<!--|#)\s*todo(?:\s*[:\-(]|\s*$)/i.test(lineText);
    if (!hasUppercaseTodo && !hasTodoDirective) return true;
  }

  // `<input type="file" accept=".txt,.pdf,.png">` is a MIME/extension filter, not a missing public asset.
  if (
    finding.ruleId === "check10.missing-asset" &&
    HTML_RE.test(normalizedPath) &&
    /\baccept\s*=\s*["'][^"']*\.[a-z0-9]+/i.test(lineText)
  ) {
    return true;
  }

  // Plain HTML forms and buttons whose handlers are attached in JS via addEventListener / type="submit".
  if (finding.ruleId === "ast.dead-control" && HTML_RE.test(normalizedPath)) {
    if (finding.message.includes("Form has no onSubmit handler and no action") && workspaceHasSubmitListener(jsFiles)) {
      return true;
    }
    if (
      finding.message.includes('Button inside a form has neither onClick nor type="submit"') &&
      htmlButtonIsWired(lineText, jsFiles)
    ) {
      return true;
    }
  }

  return false;
}

function isNoopVoidExpr(expr: ts.Expression): boolean {
  if (!ts.isVoidExpression(expr)) return false;
  return ts.isIdentifier(expr.expression) || ts.isNumericLiteral(expr.expression) || expr.expression.kind === ts.SyntaxKind.NullKeyword;
}

function isEmptyOrVoidFunction(node: ts.Expression): boolean {
  if (!ts.isArrowFunction(node) && !ts.isFunctionExpression(node)) return false;
  if (!ts.isBlock(node.body)) {
    return isNoopVoidExpr(node.body) || (ts.isIdentifier(node.body) && node.body.text === "undefined");
  }
  const stmts = node.body.statements.filter((stmt) => !ts.isEmptyStatement(stmt));
  if (stmts.length === 0) return true;
  return stmts.every((stmt) => ts.isExpressionStatement(stmt) && isNoopVoidExpr(stmt.expression));
}

function scanEmptyDomListeners(file: ChangedFile): StaticAuditFinding[] {
  if (file.status === "deleted" || !JS_TS_RE.test(file.path) || TEST_FILE_RE.test(file.path)) return [];
  const text = file.afterText ?? "";
  if (!text.includes("addEventListener")) return [];
  const source = ts.createSourceFile(file.path, text, ts.ScriptTarget.Latest, true, scriptKindFor(file.path));
  const lines = text.split(/\r?\n/);
  const findings: StaticAuditFinding[] = [];

  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "addEventListener" &&
      node.arguments.length >= 2
    ) {
      const [eventArg, handlerArg] = node.arguments;
      if (
        eventArg &&
        (ts.isStringLiteral(eventArg) || ts.isNoSubstitutionTemplateLiteral(eventArg)) &&
        DOM_EVENTS.has(eventArg.text.toLowerCase()) &&
        handlerArg &&
        isEmptyOrVoidFunction(handlerArg)
      ) {
        const pos = source.getLineAndCharacterOfPosition(node.getStart(source));
        findings.push({
          ruleId: "ast.dead-control",
          severity: "hard",
          file: file.path.replaceAll("\\", "/"),
          line: pos.line + 1,
          column: pos.character + 1,
          snippet: lines[pos.line] ?? "",
          message: `Event listener for "${eventArg.text}" is wired to an empty function.`,
          remediation: "Implement the event handler or remove the dead control.",
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return findings;
}

function scanUnwiredHtmlButtons(
  files: readonly ChangedFile[],
  jsFiles: readonly WorkspaceFile[],
): StaticAuditFinding[] {
  const findings: StaticAuditFinding[] = [];
  for (const file of files) {
    if (file.status === "deleted" || !HTML_RE.test(file.path)) continue;
    const text = file.afterText ?? "";
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]!;
      for (const match of line.matchAll(/<button\b([^>]*)>/gi)) {
        const attrs = match[1] ?? "";
        if (/\btype\s*=\s*["']submit["']/i.test(attrs) || /\btype\s*=\s*["']reset["']/i.test(attrs)) continue;
        if (/\bonclick\s*=/i.test(attrs)) continue;
        const idMatch = /\bid\s*=\s*["']([^"']+)["']/i.exec(attrs);
        if (!idMatch?.[1]) continue;
        const id = idMatch[1];
        if (!jsWiresButtonId(jsFiles, id)) {
          findings.push({
            ruleId: "ast.dead-control",
            severity: "hard",
            file: file.path.replaceAll("\\", "/"),
            line: i + 1,
            column: (match.index ?? 0) + 1,
            snippet: line,
            message: `HTML button #${id} has no click event listener wired in JavaScript.`,
            remediation: `Attach a real click handler to #${id} or remove the button.`,
          });
        }
      }
    }
  }
  return findings;
}

function isConstantExpr(node: ts.Expression): boolean {
  if (
    ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    ts.isNumericLiteral(node) ||
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword ||
    node.kind === ts.SyntaxKind.NullKeyword
  ) {
    return true;
  }
  if (ts.isIdentifier(node) && node.text === "undefined") return true;
  if (ts.isParenthesizedExpression(node)) return isConstantExpr(node.expression);
  if (ts.isPrefixUnaryExpression(node)) return isConstantExpr(node.operand);
  if (ts.isArrayLiteralExpression(node)) {
    return node.elements.every((el) => !ts.isSpreadElement(el) && isConstantExpr(el));
  }
  if (ts.isObjectLiteralExpression(node)) {
    return node.properties.every(
      (prop) => ts.isPropertyAssignment(prop) && isConstantExpr(prop.initializer),
    );
  }
  if (ts.isBinaryExpression(node)) {
    return isConstantExpr(node.left) && isConstantExpr(node.right);
  }
  return false;
}

function scanTautologicalTestFile(file: ChangedFile): StaticAuditFinding[] {
  if (file.status === "deleted" || !JS_TS_RE.test(file.path) || !TEST_FILE_RE.test(file.path)) return [];
  const text = file.afterText ?? "";
  if (text.trim().length === 0) return [];
  const source = ts.createSourceFile(file.path, text, ts.ScriptTarget.Latest, true, scriptKindFor(file.path));
  const lines = text.split(/\r?\n/);

  const projectImports = new Set<string>();
  const calledIdentifiers = new Set<string>();
  let totalAssertions = 0;
  let constantAssertions = 0;
  let firstAssertionLine = 1;

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      if (spec.startsWith("./") || spec.startsWith("../")) {
        const clause = node.importClause;
        if (clause?.name) projectImports.add(clause.name.text);
        if (clause?.namedBindings) {
          if (ts.isNamedImports(clause.namedBindings)) {
            for (const el of clause.namedBindings.elements) projectImports.add(el.name.text);
          } else if (ts.isNamespaceImport(clause.namedBindings)) {
            projectImports.add(clause.namedBindings.name.text);
          }
        }
      }
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (ts.isIdentifier(callee)) {
        calledIdentifiers.add(callee.text);
        if (callee.text === "expect" && node.arguments.length > 0) {
          totalAssertions += 1;
          if (totalAssertions === 1) firstAssertionLine = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
          if (isConstantExpr(node.arguments[0]!)) constantAssertions += 1;
        }
        if (callee.text === "assert" && node.arguments.length > 0) {
          totalAssertions += 1;
          if (totalAssertions === 1) firstAssertionLine = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
          if (node.arguments.every(isConstantExpr)) constantAssertions += 1;
        }
      } else if (ts.isPropertyAccessExpression(callee)) {
        if (ts.isIdentifier(callee.expression)) {
          calledIdentifiers.add(callee.expression.text);
        }
        if (ts.isIdentifier(callee.expression) && callee.expression.text === "assert") {
          totalAssertions += 1;
          if (totalAssertions === 1) firstAssertionLine = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
          const exprArgs = node.arguments.slice(0, 2);
          if (exprArgs.length > 0 && exprArgs.every(isConstantExpr)) {
            constantAssertions += 1;
          }
        }
      }
    }
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) {
      calledIdentifiers.add(node.expression.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);

  if (totalAssertions === 0) return [];
  const allConstant = constantAssertions === totalAssertions;
  const importedNothingCalled =
    projectImports.size > 0 && ![...projectImports].some((name) => calledIdentifiers.has(name));

  if (allConstant || importedNothingCalled) {
    return [
      {
        ruleId: "check.tautological-test",
        severity: "hard",
        file: file.path.replaceAll("\\", "/"),
        line: firstAssertionLine,
        column: 1,
        snippet: lines[firstAssertionLine - 1] ?? "",
        message: allConstant
          ? "Test file only asserts constant/literal values (always-pass tautology) and never verifies project behavior."
          : "Test file imports project symbols without ever invoking them (existence-only test).",
        remediation: "Call the functions or endpoints under test and assert their real outputs.",
      },
    ];
  }
  return [];
}

/**
 * Rules that compare a file with one task's plan: which names and fixed data it may add, what it may touch, who uses its
 * exports. Each
 * task was held to them before it was merged. The finished app is no one task, so there they would call every file EF or
 * a worker made for the first time a fault. A project that existed before EF has a list of its names, and keeps that rule.
 */
const NEEDS_A_TASK = /^check(6\.hardcoded-records|7\.protected-path|9\.|11\.out-of-scope)/;
const NEEDS_KNOWN_NAMES = /^check10\./;

/** The static audit of the finished app. */
export function createFinalAuditRunner(knownNames: boolean): CompletenessGateRunner {
  return auditRunner((ruleId) => NEEDS_A_TASK.test(ruleId) || (!knownNames && NEEDS_KNOWN_NAMES.test(ruleId)));
}

/** The one static audit every build step uses: the task gate, the clean verifier and the feature landing. */
export function createBuildAuditRunner(): CompletenessGateRunner {
  return auditRunner((ruleId) => ADVISORY_UNTIL_PLANNED.has(ruleId));
}

/** The gate without the dropped rules and its known false alarms, plus the dead controls and empty tests it misses. */
function auditRunner(dropped: (ruleId: string) => boolean): CompletenessGateRunner {
  const runner = createCompletenessGateRunner();
  const leaf = runner.runLeafStaticAudit.bind(runner);
  const feature = runner.runFeatureStaticAudit.bind(runner);
  const review = (input: LeafAuditInput, report: ReturnType<typeof leaf>): ReturnType<typeof leaf> => {
    const jsFiles = allWorkspaceJs(input);
    const fileTextByPath = new Map<string, string>();
    for (const wf of input.workspaceFiles ?? []) {
      fileTextByPath.set(wf.path.replaceAll("\\", "/"), wf.content);
    }
    for (const cf of input.files) {
      if (cf.status !== "deleted") fileTextByPath.set(cf.path.replaceAll("\\", "/"), cf.afterText ?? "");
    }
    const kept = report.findings.filter((finding) => !dropped(finding.ruleId) && !isFalsePositiveFinding(finding, input, jsFiles, fileTextByPath));
    const extra: StaticAuditFinding[] = [
      ...input.files.flatMap(scanEmptyDomListeners),
      ...scanUnwiredHtmlButtons(input.files, jsFiles),
      ...input.files.flatMap(scanTautologicalTestFile),
    ];
    if (kept.length === report.findings.length && extra.length === 0) return report;
    const findings = [...kept, ...extra];
    return { ...report, findings, passed: !findings.some((finding) => finding.severity === "hard") };
  };
  runner.runLeafStaticAudit = (input) => review(input, leaf(input));
  runner.runFeatureStaticAudit = (input) => review(input, feature(input));
  return runner;
}
