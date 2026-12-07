import { spawnSync } from "node:child_process";
import path from "node:path";
import ts from "typescript";
import type {
  AstSeamScanSummary,
  ContractLiteralHit,
  DependencyIssue,
  MissingAssetIssue,
  ParsedImportEdge,
  ParsedSymbolExport,
  ShadowPortCandidate,
  SqlEnumConstraint,
  StackFileFacts,
  StackScannerAdapter,
} from "./types.js";

const NODE_BUILTINS = new Set([
  "assert", "buffer", "child_process", "cluster", "crypto", "dgram", "dns",
  "events", "fs", "http", "http2", "https", "module", "net", "os", "path",
  "perf_hooks", "process", "querystring", "readline", "sqlite", "stream",
  "string_decoder", "timers", "tls", "tty", "url", "util", "v8", "vm",
  "worker_threads", "zlib",
]);

const SHADOW_PREFIX_RE = /^(Local|InMemory|Fake|Mock|Stub|Noop)[A-Z][A-Za-z0-9_]*/;
const PROMPT_ID_RE = /^[a-z][a-z0-9-]*@\d+$/;
const RPC_METHOD_RE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){1,3}$/;
const HTTP_ROUTE_RE = /^\/(?:api|v\d+|auth|health|webhooks?)\/[A-Za-z0-9_./:-]*$/;

function isRuntimeBuiltinSpecifier(spec: string): boolean {
  if (spec.startsWith("node:")) return true;
  const base = spec.split("/")[0] ?? "";
  return NODE_BUILTINS.has(base);
}

function packageNameFromSpecifier(spec: string): string {
  if (spec.startsWith("@")) {
    const parts = spec.split("/");
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : spec;
  }
  return spec.split("/")[0] ?? spec;
}

function isTestFilePath(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, "/");
  return (
    norm.includes("/tests/") ||
    norm.includes("/__tests__/") ||
    /\.test\.[cm]?[jt]sx?$/.test(norm) ||
    /\.spec\.[cm]?[jt]sx?$/.test(norm) ||
    /test_.*\.py$/.test(norm) ||
    /_test\.go$/.test(norm)
  );
}

export class TypeScriptStackAdapter implements StackScannerAdapter {
  readonly stackId = "typescript" as const;
  readonly fileExtensions = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"] as const;

  canParseFile(relPath: string): boolean {
    const ext = path.extname(relPath).toLowerCase();
    return this.fileExtensions.includes(ext as (typeof this.fileExtensions)[number]);
  }

  async extractFileFacts(input: {
    relPath: string;
    content: string;
    workspaceManifestNames: ReadonlySet<string>;
  }): Promise<StackFileFacts> {
    const scriptKind = input.relPath.endsWith(".tsx") || input.relPath.endsWith(".jsx")
      ? ts.ScriptKind.TSX
      : ts.ScriptKind.TS;
    const sf = ts.createSourceFile(input.relPath, input.content, ts.ScriptTarget.Latest, true, scriptKind);

    const exportsList: ParsedSymbolExport[] = [];
    const importsList: ParsedImportEdge[] = [];
    const shadowPorts: ShadowPortCandidate[] = [];
    const contractLiterals: ContractLiteralHit[] = [];
    const assetRefs = new Set<string>();
    const isTest = isTestFilePath(input.relPath);

    const lineOf = (node: ts.Node): number =>
      sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;

    const hasExportModifier = (node: ts.Node): boolean =>
      ts.canHaveModifiers(node) &&
      (ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false);

    const hasAsyncModifier = (node: ts.Node): boolean =>
      ts.canHaveModifiers(node) &&
      (ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ?? false);

    const visit = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
        const spec = node.moduleSpecifier.text;
        const importedNames: string[] = [];
        const clause = node.importClause;
        if (clause) {
          if (clause.name) importedNames.push(clause.name.text);
          if (clause.namedBindings) {
            if (ts.isNamespaceImport(clause.namedBindings)) {
              importedNames.push(`* as ${clause.namedBindings.name.text}`);
            } else if (ts.isNamedImports(clause.namedBindings)) {
              for (const el of clause.namedBindings.elements) {
                importedNames.push(el.name.text);
              }
            }
          }
        }
        importsList.push({
          file: input.relPath,
          moduleSpecifier: spec,
          importedNames,
          isRelative: spec.startsWith("."),
          isRuntimeBuiltin: isRuntimeBuiltinSpecifier(spec),
          isTypeOnly: clause?.isTypeOnly ?? false,
          line: lineOf(node),
        });
      } else if (ts.isExportDeclaration(node)) {
        const mod = node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)
          ? node.moduleSpecifier.text
          : undefined;
        if (!node.exportClause && mod) {
          exportsList.push({
            file: input.relPath,
            symbolName: "*",
            kind: "export_star",
            normalizedSignature: `export * from "${mod}"`,
            isAsync: false,
            sourceModule: mod,
          });
        } else if (node.exportClause && ts.isNamedExports(node.exportClause)) {
          for (const el of node.exportClause.elements) {
            exportsList.push({
              file: input.relPath,
              symbolName: el.name.text,
              kind: node.isTypeOnly || el.isTypeOnly ? "type" : "reexport",
              normalizedSignature: `export ${el.name.text}${mod ? ` from "${mod}"` : ""}`,
              isAsync: false,
              ...(mod !== undefined ? { sourceModule: mod } : {}),
            });
          }
        }
      } else if (ts.isFunctionDeclaration(node) && node.name && hasExportModifier(node)) {
        const isAsync = hasAsyncModifier(node);
        const params = node.parameters.map((p) => p.getText(sf)).join(", ");
        const ret = node.type ? `: ${node.type.getText(sf)}` : "";
        exportsList.push({
          file: input.relPath,
          symbolName: node.name.text,
          kind: "function",
          normalizedSignature: `${isAsync ? "async " : ""}function ${node.name.text}(${params})${ret}`,
          isAsync,
        });
      } else if (ts.isClassDeclaration(node) && node.name) {
        const name = node.name.text;
        if (hasExportModifier(node)) {
          exportsList.push({
            file: input.relPath,
            symbolName: name,
            kind: "class",
            normalizedSignature: `class ${name}`,
            isAsync: false,
          });
        }
        if (!isTest && SHADOW_PREFIX_RE.test(name)) {
          shadowPorts.push({
            file: input.relPath,
            line: lineOf(node),
            symbolName: name,
            kind: "class",
            matchedPattern: SHADOW_PREFIX_RE.exec(name)?.[0] ?? name,
            wiredAsDefaultInFactory: false,
          });
        }
      } else if (ts.isInterfaceDeclaration(node) && hasExportModifier(node)) {
        const members = node.members.map((m) => m.getText(sf).trim()).join("; ");
        exportsList.push({
          file: input.relPath,
          symbolName: node.name.text,
          kind: "interface",
          normalizedSignature: `interface ${node.name.text} { ${members} }`,
          isAsync: false,
        });
      } else if (ts.isTypeAliasDeclaration(node) && hasExportModifier(node)) {
        exportsList.push({
          file: input.relPath,
          symbolName: node.name.text,
          kind: "type",
          normalizedSignature: `type ${node.name.text}`,
          isAsync: false,
        });
      } else if (ts.isEnumDeclaration(node) && hasExportModifier(node)) {
        exportsList.push({
          file: input.relPath,
          symbolName: node.name.text,
          kind: "enum",
          normalizedSignature: `enum ${node.name.text}`,
          isAsync: false,
        });
      } else if (ts.isVariableStatement(node) && hasExportModifier(node)) {
        for (const decl of node.declarationList.declarations) {
          if (ts.isIdentifier(decl.name)) {
            exportsList.push({
              file: input.relPath,
              symbolName: decl.name.text,
              kind: "const",
              normalizedSignature: `const ${decl.name.text}`,
              isAsync: false,
            });
          }
        }
      } else if (!isTest && ts.isNewExpression(node) && ts.isIdentifier(node.expression)) {
        const clsName = node.expression.text;
        if (SHADOW_PREFIX_RE.test(clsName)) {
          let wiredInFactory = false;
          let cur: ts.Node | undefined = node.parent;
          while (cur) {
            if (ts.isFunctionDeclaration(cur) && cur.name && /^(create|make|init|build)/.test(cur.name.text)) {
              wiredInFactory = true;
              break;
            }
            if (ts.isParameter(cur)) {
              wiredInFactory = true;
              break;
            }
            cur = cur.parent;
          }
          shadowPorts.push({
            file: input.relPath,
            line: lineOf(node),
            symbolName: clsName,
            kind: wiredInFactory ? "factory" : "class",
            matchedPattern: `new ${clsName}(...)`,
            wiredAsDefaultInFactory: wiredInFactory,
          });
        } else if (clsName === "URL" && node.arguments && node.arguments.length >= 1) {
          const arg0 = node.arguments[0];
          if (arg0 && ts.isStringLiteral(arg0)) {
            const val = arg0.text;
            if (/\.(wasm|tiktoken|sql|png|tmj|json|ya?ml)$/i.test(val)) {
              assetRefs.add(val);
            }
          }
        }
      } else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
        const text = node.text;
        const parent = node.parent;
        if (!ts.isImportDeclaration(parent) && !ts.isExportDeclaration(parent)) {
          if (PROMPT_ID_RE.test(text)) {
            contractLiterals.push({ file: input.relPath, line: lineOf(node), literal: text, kind: "prompt_id" });
          } else if (RPC_METHOD_RE.test(text) && !text.endsWith(".js") && !text.endsWith(".ts")) {
            contractLiterals.push({ file: input.relPath, line: lineOf(node), literal: text, kind: "rpc_method" });
          } else if (HTTP_ROUTE_RE.test(text)) {
            contractLiterals.push({ file: input.relPath, line: lineOf(node), literal: text, kind: "http_route" });
          } else if (text.startsWith("sha256:")) {
            contractLiterals.push({ file: input.relPath, line: lineOf(node), literal: text, kind: "digest_format" });
          }
        }
      }
      ts.forEachChild(node, visit);
    };

    visit(sf);

    return {
      exports: exportsList,
      imports: importsList,
      shadowPorts,
      contractLiterals,
      assetReferences: [...assetRefs],
    };
  }

  verifyDeclaredDependencies(input: {
    packageRoot: string;
    manifestContent: string;
    observedImports: readonly ParsedImportEdge[];
    workspacePackages: ReadonlySet<string>;
  }): readonly DependencyIssue[] {
    let parsed: {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };
    try {
      parsed = JSON.parse(input.manifestContent) as typeof parsed;
    } catch {
      return [];
    }
    const deps = new Set(Object.keys(parsed.dependencies ?? {}));
    const peerDeps = new Set(Object.keys(parsed.peerDependencies ?? {}));
    const devDeps = new Set(Object.keys(parsed.devDependencies ?? {}));

    const issues: DependencyIssue[] = [];
    const seen = new Set<string>();

    for (const imp of input.observedImports) {
      if (imp.isRelative || imp.isRuntimeBuiltin || imp.isTypeOnly) continue;
      if (isTestFilePath(imp.file)) continue;
      const pkg = packageNameFromSpecifier(imp.moduleSpecifier);
      if (!pkg || seen.has(`${pkg}:${imp.file}`)) continue;
      seen.add(`${pkg}:${imp.file}`);

      if (deps.has(pkg) || peerDeps.has(pkg)) {
        const range = parsed.dependencies?.[pkg];
        if (input.workspacePackages.has(pkg) && range && !range.startsWith("workspace:")) {
          issues.push({ packageName: pkg, importedInFile: imp.file, issue: "workspace_protocol_mismatch" });
        }
        continue;
      }
      if (devDeps.has(pkg)) {
        issues.push({ packageName: pkg, importedInFile: imp.file, issue: "runtime_dep_in_devDependencies" });
      } else {
        issues.push({ packageName: pkg, importedInFile: imp.file, issue: "undeclared_runtime_dep" });
      }
    }
    return issues;
  }

  verifyNonCodeAssetsCopied(input: {
    packageRoot: string;
    manifestContent: string;
    assetReferences: readonly string[];
  }): readonly MissingAssetIssue[] {
    if (input.assetReferences.length === 0) return [];
    let buildScript = "";
    try {
      const parsed = JSON.parse(input.manifestContent) as { scripts?: Record<string, string>; files?: string[] };
      buildScript = `${parsed.scripts?.build ?? ""} ${(parsed.files ?? []).join(" ")}`;
    } catch {
      return [];
    }
    const issues: MissingAssetIssue[] = [];
    for (const asset of input.assetReferences) {
      const ext = path.extname(asset).replace(/^\./, "");
      const base = path.basename(asset);
      if (!buildScript.includes(base) && !(ext && buildScript.includes(ext))) {
        issues.push({
          assetPath: asset,
          referencedInFile: input.packageRoot,
          reason: `Non-code asset "${asset}" referenced at runtime but build script does not copy it`,
        });
      }
    }
    return issues;
  }
}

export class SqlSchemaAdapter implements StackScannerAdapter {
  readonly stackId = "sql_schema" as const;
  readonly fileExtensions = [".sql", ".prisma"] as const;

  canParseFile(relPath: string): boolean {
    const lower = relPath.toLowerCase();
    return lower.endsWith(".sql") || lower.endsWith(".prisma") || lower.endsWith("schema.ts");
  }

  async extractFileFacts(input: {
    relPath: string;
    content: string;
    workspaceManifestNames: ReadonlySet<string>;
  }): Promise<StackFileFacts> {
    const sqlConstraints: SqlEnumConstraint[] = [];
    const contractLiterals: ContractLiteralHit[] = [];
    const lines = input.content.split(/\r?\n/);

    let currentTable = "unknown";
    const tableRe = /CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?\s+([A-Za-z_][A-Za-z0-9_]*)/i;
    const checkInRe = /([A-Za-z_][A-Za-z0-9_]*)\s+[^\n,]*CHECK\s*\(\s*\1\s+IN\s*\(([^)]+)\)\s*\)/i;
    const prismaEnumRe = /^enum\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/;

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i] ?? "";
      const tm = tableRe.exec(line);
      if (tm && tm[1]) {
        currentTable = tm[1];
      }
      const cm = checkInRe.exec(line);
      if (cm && cm[1] && cm[2]) {
        const col = cm[1];
        const vals = cm[2]
          .split(",")
          .map((v) => v.trim().replace(/^['"]|['"]$/g, ""))
          .filter((v) => v.length > 0);
        sqlConstraints.push({
          file: input.relPath,
          tableName: currentTable,
          columnName: col,
          allowedValues: vals,
          line: i + 1,
        });
        for (const v of vals) {
          contractLiterals.push({
            file: input.relPath,
            line: i + 1,
            literal: v,
            kind: "enum_candidate",
          });
        }
      }
      const pm = prismaEnumRe.exec(line.trim());
      if (pm && pm[1]) {
        currentTable = pm[1];
      }
    }

    return {
      exports: [],
      imports: [],
      shadowPorts: [],
      contractLiterals,
      assetReferences: [],
      sqlConstraints,
    };
  }

  verifyDeclaredDependencies(): readonly DependencyIssue[] {
    return [];
  }

  verifyNonCodeAssetsCopied(): readonly MissingAssetIssue[] {
    return [];
  }
}

export class PythonStackAdapter implements StackScannerAdapter {
  readonly stackId = "python" as const;
  readonly fileExtensions = [".py"] as const;

  canParseFile(relPath: string): boolean {
    return relPath.toLowerCase().endsWith(".py");
  }

  async extractFileFacts(input: {
    relPath: string;
    content: string;
    workspaceManifestNames: ReadonlySet<string>;
  }): Promise<StackFileFacts> {
    const pyScript = [
      "import ast, json, sys",
      "src = sys.stdin.read()",
      "tree = ast.parse(src)",
      "exports, imports, shadows, routes = [], [], [], []",
      "for node in ast.walk(tree):",
      "  if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):",
      "    if node.col_offset == 0 and not node.name.startswith('_'):",
      "      exports.append({'name': node.name, 'kind': 'function', 'async': isinstance(node, ast.AsyncFunctionDef)})",
      "    for dec in node.decorator_list:",
      "      if isinstance(dec, ast.Call) and dec.args and isinstance(dec.args[0], ast.Constant) and isinstance(dec.args[0].value, str):",
      "        if dec.args[0].value.startswith('/'):",
      "          routes.append({'line': node.lineno, 'literal': dec.args[0].value})",
      "  elif isinstance(node, ast.ClassDef) and node.col_offset == 0:",
      "    exports.append({'name': node.name, 'kind': 'class', 'async': False})",
      "    if node.name.startswith(('Memory', 'Fake', 'Stub', 'InMemory', 'Local', 'Noop')):",
      "      shadows.append({'name': node.name, 'line': node.lineno})",
      "  elif isinstance(node, ast.Import):",
      "    for a in node.names: imports.append({'mod': a.name, 'names': [a.name], 'line': node.lineno, 'rel': False})",
      "  elif isinstance(node, ast.ImportFrom):",
      "    mod = node.module or ''",
      "    imports.append({'mod': mod, 'names': [a.name for a in node.names], 'line': node.lineno, 'rel': node.level > 0})",
      "print(json.dumps({'exports': exports, 'imports': imports, 'shadows': shadows, 'routes': routes}))",
    ].join("\n");

    const res = spawnSync("python3", ["-c", pyScript], {
      input: input.content,
      encoding: "utf8",
      windowsHide: true,
      shell: false,
    });

    if (res.status === 0 && res.stdout.trim()) {
      try {
        const parsed = JSON.parse(res.stdout) as {
          exports: { name: string; kind: "function" | "class"; async: boolean }[];
          imports: { mod: string; names: string[]; line: number; rel: boolean }[];
          shadows: { name: string; line: number }[];
          routes: { line: number; literal: string }[];
        };
        return {
          exports: parsed.exports.map((e) => ({
            file: input.relPath,
            symbolName: e.name,
            kind: e.kind,
            normalizedSignature: `${e.async ? "async " : ""}${e.kind} ${e.name}`,
            isAsync: e.async,
          })),
          imports: parsed.imports.map((i) => ({
            file: input.relPath,
            moduleSpecifier: i.mod,
            importedNames: i.names,
            isRelative: i.rel,
            isRuntimeBuiltin: false,
            line: i.line,
          })),
          shadowPorts: parsed.shadows.map((s) => ({
            file: input.relPath,
            line: s.line,
            symbolName: s.name,
            kind: "class",
            matchedPattern: s.name,
            wiredAsDefaultInFactory: false,
          })),
          contractLiterals: parsed.routes.map((r) => ({
            file: input.relPath,
            line: r.line,
            literal: r.literal,
            kind: "http_route",
          })),
          assetReferences: [],
        };
      } catch {
        // fall through to deterministic line parser
      }
    }

    const exportsList: ParsedSymbolExport[] = [];
    const importsList: ParsedImportEdge[] = [];
    const shadowPorts: ShadowPortCandidate[] = [];
    const lines = input.content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i] ?? "";
      const fnM = /^(async\s+)?def\s+([A-Za-z][A-Za-z0-9_]*)\s*\(/.exec(line);
      if (fnM && fnM[2] && !fnM[2].startsWith("_")) {
        exportsList.push({
          file: input.relPath,
          symbolName: fnM[2],
          kind: "function",
          normalizedSignature: `${fnM[1] ? "async " : ""}def ${fnM[2]}`,
          isAsync: Boolean(fnM[1]),
        });
      }
      const clsM = /^class\s+([A-Za-z][A-Za-z0-9_]*)/.exec(line);
      if (clsM && clsM[1]) {
        exportsList.push({
          file: input.relPath,
          symbolName: clsM[1],
          kind: "class",
          normalizedSignature: `class ${clsM[1]}`,
          isAsync: false,
        });
        if (/^(Memory|Fake|Stub|InMemory|Local|Noop)/.test(clsM[1])) {
          shadowPorts.push({
            file: input.relPath,
            line: i + 1,
            symbolName: clsM[1],
            kind: "class",
            matchedPattern: clsM[1],
            wiredAsDefaultInFactory: false,
          });
        }
      }
      const impM = /^(?:from\s+([.\w]+)\s+)?import\s+(.+)$/.exec(line.trim());
      if (impM && impM[2]) {
        const mod = impM[1] ?? impM[2].split(",")[0]?.trim() ?? "";
        importsList.push({
          file: input.relPath,
          moduleSpecifier: mod,
          importedNames: impM[2].split(",").map((s) => s.trim()),
          isRelative: mod.startsWith("."),
          isRuntimeBuiltin: false,
          line: i + 1,
        });
      }
    }
    return { exports: exportsList, imports: importsList, shadowPorts, contractLiterals: [], assetReferences: [] };
  }

  verifyDeclaredDependencies(input: {
    packageRoot: string;
    manifestContent: string;
    observedImports: readonly ParsedImportEdge[];
  }): readonly DependencyIssue[] {
    const lowerManifest = input.manifestContent.toLowerCase();
    const pyStdlib = new Set(["os", "sys", "json", "re", "pathlib", "typing", "asyncio", "datetime", "sqlite3", "unittest", "dataclasses"]);
    const issues: DependencyIssue[] = [];
    for (const imp of input.observedImports) {
      if (imp.isRelative) continue;
      const top = (imp.moduleSpecifier.split(".")[0] ?? "").toLowerCase();
      if (!top || pyStdlib.has(top)) continue;
      if (!lowerManifest.includes(top) && !lowerManifest.includes(top.replace(/_/g, "-"))) {
        issues.push({ packageName: top, importedInFile: imp.file, issue: "undeclared_runtime_dep" });
      }
    }
    return issues;
  }

  verifyNonCodeAssetsCopied(): readonly MissingAssetIssue[] {
    return [];
  }
}

export class GoStackAdapter implements StackScannerAdapter {
  readonly stackId = "go" as const;
  readonly fileExtensions = [".go"] as const;

  canParseFile(relPath: string): boolean {
    return relPath.toLowerCase().endsWith(".go");
  }

  async extractFileFacts(input: { relPath: string; content: string }): Promise<StackFileFacts> {
    const exportsList: ParsedSymbolExport[] = [];
    const lines = input.content.split(/\r?\n/);
    for (const line of lines) {
      const fnM = /^func\s+([A-Z][A-Za-z0-9_]*)\s*\(/.exec(line);
      if (fnM && fnM[1]) {
        exportsList.push({
          file: input.relPath,
          symbolName: fnM[1],
          kind: "function",
          normalizedSignature: `func ${fnM[1]}`,
          isAsync: false,
        });
      }
      const typeM = /^type\s+([A-Z][A-Za-z0-9_]*)\s+(struct|interface)\b/.exec(line);
      if (typeM && typeM[1]) {
        exportsList.push({
          file: input.relPath,
          symbolName: typeM[1],
          kind: typeM[2] === "interface" ? "interface" : "struct",
          normalizedSignature: `type ${typeM[1]} ${typeM[2]}`,
          isAsync: false,
        });
      }
    }
    return { exports: exportsList, imports: [], shadowPorts: [], contractLiterals: [], assetReferences: [] };
  }

  verifyDeclaredDependencies(): readonly DependencyIssue[] {
    return [];
  }

  verifyNonCodeAssetsCopied(): readonly MissingAssetIssue[] {
    return [];
  }
}

export class RustStackAdapter implements StackScannerAdapter {
  readonly stackId = "rust" as const;
  readonly fileExtensions = [".rs"] as const;

  canParseFile(relPath: string): boolean {
    return relPath.toLowerCase().endsWith(".rs");
  }

  async extractFileFacts(input: { relPath: string; content: string }): Promise<StackFileFacts> {
    const exportsList: ParsedSymbolExport[] = [];
    const lines = input.content.split(/\r?\n/);
    for (const line of lines) {
      const fnM = /^pub\s+(async\s+)?fn\s+([a-zA-Z_][a-zA-Z0-9_]*)/.exec(line.trim());
      if (fnM && fnM[2]) {
        exportsList.push({
          file: input.relPath,
          symbolName: fnM[2],
          kind: "function",
          normalizedSignature: `pub ${fnM[1] ? "async " : ""}fn ${fnM[2]}`,
          isAsync: Boolean(fnM[1]),
        });
      }
      const stM = /^pub\s+(struct|enum|trait)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(line.trim());
      if (stM && stM[1] && stM[2]) {
        exportsList.push({
          file: input.relPath,
          symbolName: stM[2],
          kind: stM[1] === "enum" ? "enum" : stM[1] === "trait" ? "interface" : "struct",
          normalizedSignature: `pub ${stM[1]} ${stM[2]}`,
          isAsync: false,
        });
      }
    }
    return { exports: exportsList, imports: [], shadowPorts: [], contractLiterals: [], assetReferences: [] };
  }

  verifyDeclaredDependencies(): readonly DependencyIssue[] {
    return [];
  }

  verifyNonCodeAssetsCopied(): readonly MissingAssetIssue[] {
    return [];
  }
}

export interface UnitFileInput {
  readonly unitId: string;
  readonly relPath: string;
  readonly content: string;
}

export interface PackageManifestInput {
  readonly packageRoot: string;
  readonly manifestContent: string;
  readonly siblingFileCount: number;
  readonly barrelPath?: string;
}

export class AstContractAndSeamScanner {
  private readonly adapters: readonly StackScannerAdapter[];

  constructor(adapters?: readonly StackScannerAdapter[]) {
    this.adapters = adapters ?? [
      new TypeScriptStackAdapter(),
      new SqlSchemaAdapter(),
      new PythonStackAdapter(),
      new GoStackAdapter(),
      new RustStackAdapter(),
    ];
  }

  async scan(input: {
    unitFiles: readonly UnitFileInput[];
    integrationChangedFiles?: readonly string[];
    manifests?: readonly PackageManifestInput[];
    workspacePackages?: ReadonlySet<string>;
  }): Promise<AstSeamScanSummary> {
    const fileTouches = new Map<string, Set<string>>();
    for (const f of input.integrationChangedFiles ?? []) {
      const set = fileTouches.get(f) ?? new Set<string>();
      set.add("integration");
      fileTouches.set(f, set);
    }
    for (const uf of input.unitFiles) {
      const set = fileTouches.get(uf.relPath) ?? new Set<string>();
      set.add(uf.unitId);
      fileTouches.set(uf.relPath, set);
    }

    const sharedFileCollisions = new Map<string, readonly string[]>();
    for (const [relPath, owners] of fileTouches) {
      if (owners.size >= 2) {
        sharedFileCollisions.set(relPath, [...owners].sort());
      }
    }

    const workspacePackages = input.workspacePackages ?? new Set<string>();
    const symbolMap = new Map<string, { unitId: string; file: string; signature: string }[]>();
    const shadowPorts: { unitId: string; candidate: ShadowPortCandidate }[] = [];
    const contractLiterals: { unitId: string; hit: ContractLiteralHit }[] = [];
    const sqlConstraints: { unitId: string; constraint: SqlEnumConstraint }[] = [];
    const importsByPkg = new Map<string, { unitId: string; edge: ParsedImportEdge }[]>();
    const assetsByPkg = new Map<string, string[]>();
    const barrelExportCounts = new Map<string, number>();

    for (const uf of input.unitFiles) {
      const adapter = this.adapters.find((a) => a.canParseFile(uf.relPath));
      if (!adapter) continue;
      const facts = await adapter.extractFileFacts({
        relPath: uf.relPath,
        content: uf.content,
        workspaceManifestNames: workspacePackages,
      });

      const pkgRoot = uf.relPath.startsWith("packages/")
        ? uf.relPath.split("/").slice(0, 2).join("/")
        : ".";

      if (uf.relPath.endsWith("/src/index.ts") || uf.relPath === "src/index.ts") {
        const realExports = facts.exports.filter(
          (e) => e.symbolName !== "packageName" && e.symbolName !== "layer" && e.symbolName !== "packageIdentity",
        );
        barrelExportCounts.set(uf.relPath, realExports.length);
      }

      for (const exp of facts.exports) {
        if (exp.kind === "reexport" || exp.kind === "export_star") continue;
        const key = `${pkgRoot}::${exp.symbolName}`;
        const list = symbolMap.get(key) ?? [];
        list.push({ unitId: uf.unitId, file: uf.relPath, signature: exp.normalizedSignature });
        symbolMap.set(key, list);
      }

      for (const sp of facts.shadowPorts) {
        shadowPorts.push({ unitId: uf.unitId, candidate: sp });
      }
      for (const hit of facts.contractLiterals) {
        contractLiterals.push({ unitId: uf.unitId, hit });
      }
      for (const sc of facts.sqlConstraints ?? []) {
        sqlConstraints.push({ unitId: uf.unitId, constraint: sc });
      }
      for (const imp of facts.imports) {
        const list = importsByPkg.get(pkgRoot) ?? [];
        list.push({ unitId: uf.unitId, edge: imp });
        importsByPkg.set(pkgRoot, list);
      }
      if (facts.assetReferences.length > 0) {
        const list = assetsByPkg.get(pkgRoot) ?? [];
        list.push(...facts.assetReferences);
        assetsByPkg.set(pkgRoot, list);
      }
    }

    const emptyBarrels: { packageRoot: string; barrelPath: string; exportCount: number; siblingCount: number }[] = [];
    for (const m of input.manifests ?? []) {
      const barrelPath = m.barrelPath ?? `${m.packageRoot}/src/index.ts`;
      const count = barrelExportCounts.get(barrelPath);
      if (count !== undefined && count < 2 && m.siblingFileCount >= 2) {
        emptyBarrels.push({
          packageRoot: m.packageRoot,
          barrelPath,
          exportCount: count,
          siblingCount: m.siblingFileCount,
        });
      }
    }

    const duplicateSymbols: { packageRoot: string; symbolName: string; owners: { unitId: string; file: string; signature: string }[] }[] = [];
    for (const [key, owners] of symbolMap) {
      const distinctUnits = new Set(owners.map((o) => o.unitId));
      const distinctSigs = new Set(owners.map((o) => o.signature));
      if (distinctUnits.size >= 2 && distinctSigs.size >= 2) {
        const [packageRoot = ".", symbolName = ""] = key.split("::");
        duplicateSymbols.push({ packageRoot, symbolName, owners });
      }
    }

    const dependencyIssues: { unitId: string; issue: DependencyIssue }[] = [];
    const assetIssues: { unitId: string; issue: MissingAssetIssue }[] = [];
    const tsAdapter = this.adapters.find((a) => a.stackId === "typescript");

    if (tsAdapter) {
      for (const m of input.manifests ?? []) {
        const pkgImports = importsByPkg.get(m.packageRoot) ?? [];
        if (pkgImports.length > 0) {
          const issues = tsAdapter.verifyDeclaredDependencies({
            packageRoot: m.packageRoot,
            manifestContent: m.manifestContent,
            observedImports: pkgImports.map((p) => p.edge),
            workspacePackages,
          });
          for (const issue of issues) {
            const owner = pkgImports.find((p) => p.edge.file === issue.importedInFile)?.unitId ?? "unknown";
            dependencyIssues.push({ unitId: owner, issue });
          }
        }
        const pkgAssets = assetsByPkg.get(m.packageRoot) ?? [];
        if (pkgAssets.length > 0) {
          const missing = tsAdapter.verifyNonCodeAssetsCopied({
            packageRoot: m.packageRoot,
            manifestContent: m.manifestContent,
            assetReferences: pkgAssets,
          });
          for (const issue of missing) {
            assetIssues.push({ unitId: m.packageRoot, issue });
          }
        }
      }
    }

    return {
      sharedFileCollisions,
      emptyBarrels,
      duplicateSymbols,
      shadowPorts,
      contractLiterals,
      dependencyIssues,
      assetIssues,
      sqlConstraints,
    };
  }
}
