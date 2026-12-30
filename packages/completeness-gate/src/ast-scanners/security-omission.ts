import ts from "typescript";
import type { StaticAuditFinding } from "./types.js";
import { makeFinding } from "./locate.js";

const SQL_METHOD_NAMES = new Set(["exec", "prepare", "query", "run", "all", "get", "execute"]);
const SQL_HEAD_RE = /^\s*(?:SELECT|INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|WITH|REPLACE)\b/i;
const CLIENT_SECRET_ENV_RE = /\b(?:NEXT_PUBLIC|VITE)_[A-Z0-9_]*(?:SECRET|PRIVATE_KEY|SERVICE_ROLE|DB_PASSWORD|DATABASE_URL|JWT_SECRET|TOKEN_SECRET|API_SECRET)\b/;
const PUBLIC_SAFE_ENV_RE = /(?:PUBLIC_KEY|PUBLISHABLE_KEY)\b/;

/**
 * Deterministic security-omission checks (P0.2):
 * - SQL template interpolation passed directly to DB execution calls (parameterized `?` / `$1` queries stay clean)
 * - Client-exposed secret env vars (`NEXT_PUBLIC_*` / `VITE_*` carrying SECRET / PRIVATE_KEY / SERVICE_ROLE / DB_PASSWORD)
 * - Open CORS wildcard (`origin: "*"` or `Access-Control-Allow-Origin: *`) combined with `credentials: true`
 */
export function scanSecurityOmissions(file: string, sourceFile: ts.SourceFile): StaticAuditFinding[] {
  const findings: StaticAuditFinding[] = [];
  const fullText = sourceFile.getFullText();

  const visit = (node: ts.Node): void => {
    // 1. SQL template interpolation inside db.exec/prepare/query/run/all/get
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const method = node.expression.name.text;
      const firstArg = node.arguments[0];
      if (
        SQL_METHOD_NAMES.has(method) &&
        firstArg !== undefined &&
        ts.isTemplateExpression(firstArg) &&
        SQL_HEAD_RE.test(firstArg.head.text) &&
        !hasSqlAllowComment(fullText, node)
      ) {
        findings.push(
          secFinding(
            file,
            sourceFile,
            firstArg,
            "SQL query interpolates dynamic values in a template string instead of using bound parameters.",
            "Use parameterized placeholders (? or $1) and pass values as query parameters.",
          ),
        );
      }
    }

    // 2. Client-exposed secret env var (`NEXT_PUBLIC_*_SECRET`, `VITE_*_SERVICE_ROLE`, etc.)
    if (ts.isPropertyAccessExpression(node)) {
      const prop = node.name.text;
      if (CLIENT_SECRET_ENV_RE.test(prop) && !PUBLIC_SAFE_ENV_RE.test(prop)) {
        findings.push(
          secFinding(
            file,
            sourceFile,
            node,
            `Client-exposed environment variable "${prop}" appears to carry a secret.`,
            "Move secret access to server-only environment variables without NEXT_PUBLIC_ or VITE_ prefixes.",
          ),
        );
      }
    }

    // 3. Open CORS wildcard + credentials: true in an object literal (`cors({ origin: "*", credentials: true })`)
    if (ts.isObjectLiteralExpression(node)) {
      let wildcardOrigin = false;
      let credentialsTrue = false;
      for (const prop of node.properties) {
        if (!ts.isPropertyAssignment(prop)) continue;
        const key = propName(prop.name);
        if (key === "origin" || key?.toLowerCase() === "access-control-allow-origin") {
          if (ts.isStringLiteral(prop.initializer) && prop.initializer.text.trim() === "*") {
            wildcardOrigin = true;
          }
        }
        if (key === "credentials" || key?.toLowerCase() === "access-control-allow-credentials") {
          if (
            prop.initializer.kind === ts.SyntaxKind.TrueKeyword ||
            (ts.isStringLiteral(prop.initializer) && prop.initializer.text.trim().toLowerCase() === "true")
          ) {
            credentialsTrue = true;
          }
        }
      }
      if (wildcardOrigin && credentialsTrue) {
        findings.push(
          secFinding(
            file,
            sourceFile,
            node,
            'CORS configuration combines wildcard origin ("*") with credentials: true.',
            "Specify an explicit trusted origin allowlist whenever credentials are enabled.",
          ),
        );
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return findings;
}

function propName(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) return name.text;
  return null;
}

function hasSqlAllowComment(fullText: string, node: ts.Node): boolean {
  const start = Math.max(0, node.getFullStart() - 120);
  const window = fullText.slice(start, node.getEnd());
  return /\/\/\s*ef-allow:sql-dynamic\s*\(\s*[^)\s][^)]*\)/i.test(window);
}

function secFinding(
  file: string,
  sourceFile: ts.SourceFile,
  node: ts.Node,
  message: string,
  remediation: string,
): StaticAuditFinding {
  const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  const snippet = sourceFile.getFullText().split(/\r?\n/)[position.line] ?? "";
  return makeFinding({
    ruleId: "security-omission",
    severity: "hard",
    file,
    line: position.line + 1,
    column: position.character + 1,
    snippet,
    message,
    remediation,
  });
}
