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
  const scripts = [...byPath.entries()].map(([path, content]) => ({ path, content }));
  const pages = [...(input.workspaceFiles ?? []), ...input.files.filter((file) => file.status !== "deleted").map((file) => ({ path: file.path, content: file.afterText ?? "" }))];
  for (const page of pages) {
    if (!HTML_RE.test(page.path)) continue;
    const inline = [...page.content.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((match) => match[1]!).join("\n;\n");
    if (inline.trim() !== "") scripts.push({ path: `${page.path}.inline.js`, content: inline });
  }
  return scripts;
}

function workspaceHasSubmitListener(jsFiles: readonly WorkspaceFile[]): boolean {
  return jsFiles.some(
    (f) => /addEventListener\(\s*["']submit["']/.test(f.content) || /\.onsubmit\s*=/.test(f.content),
  );
}

const WIRES_RE = /^(?:addEventListener|addListener|on[a-z]+|click)$/;

/** True when the variable an element was put in is only read or styled: nothing could attach a listener through it. */
function staysInert(source: ts.SourceFile, name: string): boolean {
  let inert = true;
  const visit = (node: ts.Node): void => {
    if (!inert) return;
    if (ts.isIdentifier(node) && node.text === name) {
      const parent = node.parent;
      const named = (ts.isVariableDeclaration(parent) && parent.name === node) || (ts.isPropertyAccessExpression(parent) && parent.name === node);
      const assigned = ts.isBinaryExpression(parent) && parent.left === node && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;
      const read =
        (ts.isPropertyAccessExpression(parent) && parent.expression === node && !WIRES_RE.test(parent.name.text)) ||
        ts.isVoidExpression(parent) ||
        ts.isTypeOfExpression(parent) ||
        ts.isPrefixUnaryExpression(parent) ||
        (ts.isIfStatement(parent) && parent.expression === node) ||
        (ts.isBinaryExpression(parent) && parent.operatorToken.kind !== ts.SyntaxKind.EqualsToken);
      if (!named && !assigned && !read) inert = false;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return inert;
}

/** True when a script names this id in any way that could give it a listener: looked up and wired, listed, switched on. */
function jsWiresButtonId(jsFiles: readonly WorkspaceFile[], id: string): boolean {
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const bySelector = new RegExp(`#${escaped}(?![\\w-])`);
  return jsFiles.some((file) => {
    if (!file.content.includes(id)) return false;
    // Browsers also offer an element under its id as a global name.
    if (new RegExp(`(?<![\\w.$-])${escaped}\\s*\\??\\.\\s*(?:addEventListener|onclick)\\b`).test(file.content)) return true;
    const source = ts.createSourceFile(file.path, file.content, ts.ScriptTarget.Latest, true, scriptKindFor(file.path));
    let wired = false;
    const visit = (node: ts.Node): void => {
      if (wired) return;
      const text = ts.isStringLiteralLike(node) || ts.isTemplateHead(node) ? node.text : null;
      if (text !== null && (text === id || bySelector.test(text))) {
        const call = node.parent;
        if (!ts.isCallExpression(call) || !/(?:^|\.)(?:getElementById|querySelector)$/.test(call.expression.getText(source))) {
          wired = true;
          return;
        }
        let result: ts.Node = call;
        while (ts.isNonNullExpression(result.parent) || ts.isAsExpression(result.parent) || ts.isParenthesizedExpression(result.parent)) result = result.parent;
        const holder = result.parent;
        if (ts.isPropertyAccessExpression(holder)) wired = WIRES_RE.test(holder.name.text);
        else if (ts.isVariableDeclaration(holder) && ts.isIdentifier(holder.name)) wired = !staysInert(source, holder.name.text);
        else if (ts.isBinaryExpression(holder) && ts.isIdentifier(holder.left)) wired = !staysInert(source, holder.left.text);
        else if (!ts.isExpressionStatement(holder)) wired = true;
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    return wired;
  });
}

/** One listener for every button, wherever it is. */
const ANY_BUTTON_RE = /(?:closest|matches|querySelectorAll|getElementsByTagName)\(\s*["'`][^"'`]*\bbutton\b(?![\w-])|(?:tagName|nodeName)\s*[!=]==?\s*["']BUTTON["']|instanceof\s+HTMLButtonElement/;

/** True when a script reaches this button through its class, a data attribute or a listener for all buttons. */
function wiredByGroup(tag: string, jsFiles: readonly WorkspaceFile[]): boolean {
  const listens = (file: WorkspaceFile): boolean => /addEventListener\(\s*["']click["']|\.onclick\s*=|\.on\(\s*["']click["']|\.click\(/.test(file.content);
  if (jsFiles.some((file) => ANY_BUTTON_RE.test(file.content) && listens(file))) return true;
  const dataAttr = /\b(data-[a-z0-9-]+)\b/i.exec(tag)?.[1];
  if (dataAttr) {
    const camel = dataAttr.slice(5).replace(/-([a-z0-9])/gi, (_m, c: string) => c.toUpperCase());
    if (jsFiles.some((file) => (file.content.includes(dataAttr) || file.content.includes(`dataset.${camel}`)) && listens(file))) return true;
  }
  const classes = /\bclass\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]?.split(/\s+/).filter(Boolean) ?? [];
  return classes.some((name) => jsFiles.some((file) => new RegExp(`["'.\`]${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`).test(file.content) && listens(file)));
}

/** The browser, or a UI library, acts on these without a listener of the app's own. */
const ACTS_BY_ITSELF_RE = /\b(?:popovertarget|commandfor|formaction|form|data-bs-[a-z-]+|data-toggle|data-dismiss|onclick)\s*=|\btype\s*=\s*["'](?:submit|reset)["']/i;

/** True when every button tag on the HTML line has something that answers it. */
function htmlButtonIsWired(lineText: string, jsFiles: readonly WorkspaceFile[]): boolean {
  const tags = [...lineText.matchAll(/<button\b[^>]*>/gi)];
  if (tags.length === 0) return false;
  return tags.every((m) => {
    const tag = m[0];
    if (ACTS_BY_ITSELF_RE.test(tag)) return true;
    // A button with no type sends its form.
    if (!/\stype\s*=/i.test(tag) && workspaceHasSubmitListener(jsFiles)) return true;
    const id = /\sid\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    return (id !== undefined && jsWiresButtonId(jsFiles, id)) || wiredByGroup(tag, jsFiles);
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
    // Comments and the page's own scripts hold no buttons of the page.
    const bare = text.replace(/<!--[\s\S]*?-->|<script\b[\s\S]*?<\/script>|<template\b[\s\S]*?<\/template>/gi, (part) => part.replace(/[^\n]/g, " "));
    const forms = [...bare.matchAll(/<form\b[\s\S]*?<\/form>/gi)].map((form) => [form.index, form.index + form[0].length] as const);
    for (const match of bare.matchAll(/<button\b[^>]*>/gi)) {
      const tag = match[0];
      const id = /\sid\s*=\s*["']([^"'{}$]+)["']/i.exec(tag)?.[1];
      if (id === undefined || ACTS_BY_ITSELF_RE.test(tag)) continue;
      if (!/\stype\s*=\s*["']button["']/i.test(tag) && forms.some(([from, to]) => match.index > from && match.index < to)) continue;
      if (jsWiresButtonId(jsFiles, id) || wiredByGroup(tag, jsFiles)) continue;
      const before = bare.slice(0, match.index).split("\n");
      findings.push({
        ruleId: "ast.dead-control",
        severity: "hard",
        file: file.path.replaceAll("\\", "/"),
        line: before.length,
        column: before.at(-1)!.length + 1,
        snippet: text.split(/\r?\n/)[before.length - 1] ?? "",
        message: `HTML button #${id} has no click event listener wired in JavaScript.`,
        remediation: `Attach a real click handler to #${id} or remove the button.`,
      });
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

/** `typeof add`, `assert.ok(add)`, `expect(add).toBeDefined()`: looks that the thing is there, and no further. */
function onlyLooksItExists(ref: ts.Identifier): boolean {
  const parent = ref.parent;
  if (ts.isTypeOfExpression(parent)) return true;
  if (!ts.isCallExpression(parent) || parent.arguments[0] !== ref) return false;
  const callee = parent.expression.getText();
  if (callee === "assert" || callee === "assert.ok") return true;
  if (callee !== "expect") return false;
  const chain: string[] = [];
  for (let node: ts.Node = parent; ts.isPropertyAccessExpression(node.parent); node = node.parent) chain.push(node.parent.name.text);
  return /^(?:toBeDefined|toBeTruthy|toBeInstanceOf|toBeTypeOf|toExist|not\.toBeNull|not\.toBeUndefined|to\.exist)$/.test(chain.join("."));
}

function scanTautologicalTestFile(file: ChangedFile): StaticAuditFinding[] {
  if (file.status === "deleted" || !JS_TS_RE.test(file.path) || !TEST_FILE_RE.test(file.path)) return [];
  const text = file.afterText ?? "";
  if (text.trim().length === 0) return [];
  const source = ts.createSourceFile(file.path, text, ts.ScriptTarget.Latest, true, scriptKindFor(file.path));
  const lines = text.split(/\r?\n/);

  const projectImports = new Set<string>();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) || !/^\.\.?\//.test(statement.moduleSpecifier.text)) continue;
    const clause = statement.importClause;
    if (clause?.name) projectImports.add(clause.name.text);
    const bindings = clause?.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) projectImports.add(bindings.name.text);
    else if (bindings) for (const element of bindings.elements) projectImports.add(element.name.text);
  }

  let totalAssertions = 0;
  let constantAssertions = 0;
  let firstAssertionLine = 1;
  let looked = 0;
  let used = 0;
  const assertion = (node: ts.Node, constant: boolean): void => {
    totalAssertions += 1;
    if (totalAssertions === 1) firstAssertionLine = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    if (constant) constantAssertions += 1;
  };

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) return;
    if (ts.isIdentifier(node) && projectImports.has(node.text)) {
      const parent = node.parent;
      // `x.add` and `{ add: 1 }` name something else.
      const other = (ts.isPropertyAccessExpression(parent) && parent.name === node) || (ts.isPropertyAssignment(parent) && parent.name === node);
      if (!other) {
        if (onlyLooksItExists(node)) looked += 1;
        else used += 1;
      }
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (ts.isIdentifier(callee) && (callee.text === "expect" || callee.text === "assert") && node.arguments.length > 0) {
        assertion(node, callee.text === "expect" ? isConstantExpr(node.arguments[0]!) : node.arguments.every(isConstantExpr));
      } else if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === "assert" && !/^(?:fail|ifError)$/.test(callee.name.text)) {
        const compared = node.arguments.slice(0, 2);
        assertion(node, compared.length > 0 && compared.every(isConstantExpr));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);

  if (totalAssertions === 0 || used > 0) return [];
  const allConstant = constantAssertions === totalAssertions;
  if (!allConstant && looked === 0) return [];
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
