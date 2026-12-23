/**
 * The cross-cutting rules that can be read off the code, checked on the lines a build added. A finding blocks and goes to
 * the repair rounds, so each check names only a shape that is wrong on its face: where the code could be right (a role
 * check in a middleware, a signature verified in another file) there is no check here and the rule stays advice. No model.
 */
import { readLeftOut } from "./held-tasks.js";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { resolveRuleScope, scopeMatches, ACCEPTANCE_CROSS_CUTTING_RULE_IDS } from "@ef-harness/verifier";
import type { ProjectStateDb } from "@ef-harness/db";
import { sqlAll } from "./build-coordinator-support.js";
import { execGit } from "./git-exec.js";

export interface RuleViolation {
  readonly ruleId: string;
  readonly file: string;
  readonly line: number;
  readonly problem: string;
}

/** The rules with a check below. X-03, 06, 09 and 12 still need a running app or judgement and stay advice. */
export const STATIC_RULE_IDS = ["X-01", "X-02", "X-04", "X-05", "X-07", "X-08", "X-10", "X-11", "X-13", "X-14"] as const;

const SKIPPED = /(^|\/)(node_modules|dist|build|out|coverage|vendor|fixtures?|__tests__|__mocks__|tests?|e2e|examples?|docs)\/|\.(test|spec|stories)\.|\.min\.|\.d\.[cm]?ts$|(opengraph|twitter)-image\./i;
const CODE = /\.(ts|tsx|js|jsx|mjs|cjs)$/i;
const MAX_BYTES = 500_000;

const MONEY = String.raw`(?:(?:unit_?|total_?|sale_?|list_?|sub_?)?price|subtotal|salary|balance|total_?cost|unit_?cost|\w*_cents|(?:price|amount|total|cost|fee|balance)Cents)`;
const SQL_FLOAT_MONEY = new RegExp(String.raw`(?<![\w.])["\x60\[]?${MONEY}["\x60\]]?\s+(?:REAL|FLOAT[48]?|DOUBLE(?:\s+PRECISION)?)\b`, "gi");
const PRISMA_FLOAT_MONEY = new RegExp(String.raw`^[ \t]*${MONEY}[ \t]+Float\b`, "gim");
const COLUMN = String.raw`(?:\*|\w+\([^()]*\)|[\w."\x60]+\*?)(?:\s+as\s+\w+)?`;
/** A whole statement's shape, so that "select a file from the list" is not one. */
const SQL_STATEMENT = new RegExp(
  String.raw`^\s*(select\s+(?:distinct\s+)?${COLUMN}(?:\s*,\s*${COLUMN})*\s+from\s+[\w."\x60]+|insert\s+into\s+[\w."\x60]+\s*(?:\(|values\b)|update\s+[\w."\x60]+\s+set\s+[\w."\x60]+\s*=|delete\s+from\s+[\w."\x60]+\s+where\s)`,
  "i",
);
const PROVIDER_KEY = /sk_live_[A-Za-z0-9]{20,}|sk-ant-[A-Za-z0-9_-]{30,}|sk-proj-[A-Za-z0-9_-]{30,}|ghp_[A-Za-z0-9]{36}|AKIA[0-9A-Z]{16}|-----BEGIN (?:RSA |EC )?PRIVATE KEY-----(?:\\n|\s)*[A-Za-z0-9+/]{40,}/;
const MADE_UP_KEY = /example|xxxx|placeholder|your|dummy|fake|(.)\1{7,}/i;
const SECRET_ENV = /(SECRET|TOKEN|PASSWORD|API_?KEY|PRIVATE_KEY|SECRET_KEY)$/;
const PERSONAL = /^(password|passwordHash|password_hash|ssn|cvv|cardNumber|card_number|creditCard|creditCardNumber)$/;
/** `errors.password` is a message about a password, not one. */
const ABOUT_A_FIELD = /(errors?|messages?|rules?|labels?)$|^(touched|validation|fields?|schema|i18n|t|copy|text|strings|selectors|placeholders|ids)$/i;
const PUBLIC_ENV = /PUBLIC|^VITE_|^REACT_APP_/;
const DEVELOPMENT_ONLY = /NODE_ENV|development|debug|isDev|isProd|production/i;
const HTTP_METHODS = new Set(["get", "post", "put", "patch", "delete"]);
const AUTH_MIDDLEWARE_RE = /auth|session|protect|guard|requireUser|requireLogin|loggedIn|verifyToken|jwt/i;
const LOGIN_ROUTE_RE = /(?:^|\/)(?:log-?in|sign-?in)(?:\/|$)/i;
const SESSION_ISSUE_RE = /Set-Cookie|\.cookie\s*\(|\bsessions?\s*\.\s*create\b|\bcreateSession\b|\bjwt\s*\.\s*sign\b|\bsignToken\b|\breq\.session\b/i;
const PASSWORD_CHECK_RE = /\b(?:verify|check|compare|validate)\w*Password\b|\b(?:scrypt|pbkdf2|bcrypt|argon2|timingSafeEqual)\b|password_?hash|passwordHash/i;
const USER_SCOPE_PARAM_RE = /^_?(?:user|owner|account|tenant)_?id$/i;
const USER_SCOPE_SQL_COL_RE = /\b(?:user_id|userId|owner_id|ownerId|account_id|tenant_id)\b/i;
/** `app.use` of these sets sessions up and turns nobody away. */
const SESSION_SETUP_RE = /^\s*(?:session|cookieSession|cookieParser|passport\.(?:initialize|session))\b/;
const ANY_IDENTITY_RE = /auth|session|user|token|owner|admin|permission|allow|secret|key|credential|role|member/i;
/** `listNotesForUser(user.id)`: data of one signed-in person, asked for with who they are. */
const PER_USER_CALL_RE = /\b\w+(?:For|By|Of)(?:User|Owner|Account)\s*\(\s*(?!\s*(?:req|request)\.(?:params|query|body))[^)]*\b(?:user|userId)\b/i;
const USER_LOOKUP_RE = /\bfind\w*(?:User|Email|Username)\w*\s*\(|\bgetUser\w*\s*\(|\busers?\s*\.\s*(?:find|findOne|findUnique|findFirst|get)\s*\(|\bfrom\s+users\b/i;
/** What a person shows to prove who they are. */
const PROOF_RE = /^_?(?:password|passwd|pwd|pass|code|otp|pin|token|credentials?|assertion|signature|secret)$/i;
const PUBLIC_DIR_SEG_RE = /^(?:\.\/)?(?:public|static)$/i;
const UPLOAD_SEG_RE = /^uploads?$/i;
const UPLOAD_VAR_RE = /upload/i;
const POSITIVE_STATUS_RE = /\b(?:saved|success|successful|successfully|submitted|created|done|updated|uploaded)\b/i;
const NEGATED_RE = /\b(?:not|no|nothing|never|fail|failed|failure|could ?not|unable|cannot|error|wrong|invalid|denied|again|problem)\b|n['’]t\b|false/i;
const ERROR_SIGNAL_RE = /\b(?:setError|showError|onError|reportError|alert|toast|reject)\b|console\.error|\b(?:err|error|errors|errorMsg|errorLine|errorText|alert)\b/i;

function isNodeUsedInBody(body: ts.Node, identName: string): boolean {
  let used = false;
  const walk = (node: ts.Node): void => {
    if (used) return;
    if (ts.isVoidExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === identName) {
      return;
    }
    if (ts.isIdentifier(node) && node.text === identName) {
      const parent = node.parent;
      if (parent && ts.isPropertyAccessExpression(parent) && parent.name === node) return;
      if (parent && ts.isPropertyAssignment(parent) && parent.name === node) return;
      used = true;
      return;
    }
    ts.forEachChild(node, walk);
  };
  walk(body);
  return used;
}

/** True when the code says, or sets, that the thing worked: "Saved", `success: true`, `setSaved(true)`. */
function saysItWorked(node: ts.Node): boolean {
  const text = ts.isStringLiteralLike(node) || ts.isJsxText(node) || ts.isTemplateHead(node) || ts.isTemplateTail(node) ? node.text : "";
  if (text !== "" && POSITIVE_STATUS_RE.test(text) && !NEGATED_RE.test(text)) return true;
  if (ts.isPropertyAssignment(node) && /^(?:success|ok|saved)$/i.test(node.name.getText()) && node.initializer.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (ts.isCallExpression(node) && /^set(?:Success|Saved|Done|Submitted)$/i.test(node.expression.getText()) && node.arguments[0]?.kind === ts.SyntaxKind.TrueKeyword) return true;
  return ts.forEachChild(node, (child) => saysItWorked(child) || undefined) === true;
}

/** True when what the person sent as proof (or the whole request) is handed to a function or compared with something. */
function looksAtProof(handler: ts.Node): boolean {
  // The names the request's own values were put in; a session token made here proves nothing.
  const sent = new Set<string>(["req", "request"]);
  const collect = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && node.initializer && /\bbody\b|\.json\(\)|formData/i.test(node.initializer.getText())) {
      if (ts.isIdentifier(node.name)) sent.add(node.name.text);
      else for (const element of node.name.elements) if (ts.isBindingElement(element) && ts.isIdentifier(element.name)) sent.add(element.name.text);
    }
    ts.forEachChild(node, collect);
  };
  collect(handler);
  const holdsProof = (node: ts.Node): boolean => {
    if (ts.isTypeOfExpression(node) || ts.isVoidExpression(node)) return false;
    if (ts.isIdentifier(node)) return node.text === "req" || node.text === "request" || (sent.has(node.text) && (PROOF_RE.test(node.text) || /body|data|form|input/i.test(node.text)));
    if (ts.isPropertyAccessExpression(node)) {
      const text = node.getText();
      return /^(?:req|request)\.body$/.test(text) || (PROOF_RE.test(node.name.text) && (/\bbody\b/.test(text) || sent.has(node.expression.getText())));
    }
    return ts.forEachChild(node, (child) => holdsProof(child) || undefined) === true;
  };
  const walk = (node: ts.Node): boolean => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText();
      // Turning a value into text, or writing it out, checks nothing.
      if (!/^(?:String|Boolean|Number)$|^console\./.test(callee) && node.arguments.some(holdsProof)) return true;
    }
    if (ts.isBinaryExpression(node) && /^[!=]==?$/.test(node.operatorToken.getText())) {
      const literal = (side: ts.Expression): boolean => ts.isStringLiteralLike(side) || ts.isNumericLiteral(side) || side.getText() === "undefined" || side.kind === ts.SyntaxKind.NullKeyword;
      if (!literal(node.left) && !literal(node.right) && !ts.isTypeOfExpression(node.left) && (holdsProof(node.left) || holdsProof(node.right))) return true;
    }
    return ts.forEachChild(node, (child) => walk(child) || undefined) === true;
  };
  return walk(handler);
}

function normalizeRoutePath(raw: string): string {
  const clean = raw.split("?")[0]!.trim().replace(/\/+$/, "") || "/";
  return clean.replace(/\/:[A-Za-z_][\w]*/g, "/:param").replace(/\/\$\{[^}]+\}/g, "/:param");
}

function resourceBasePath(routePath: string): string {
  const normalized = normalizeRoutePath(routePath);
  return normalized.replace(/(?:\/:param)+$/, "") || "/";
}

function stringValue(node: ts.Expression | undefined): string | null {
  if (!node) return null;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  return null;
}

function templateRouteValue(node: ts.Expression | undefined): string | null {
  if (!node) return null;
  const literal = stringValue(node);
  if (literal !== null) return literal;
  if (ts.isTemplateExpression(node)) {
    return node.head.text + node.templateSpans.map((span) => `/:param${span.literal.text}`).join("").replace(/\/\/:param/g, "/:param");
  }
  return null;
}

/** Runs the checks of `rules` on one file's text. */
export function checkFile(file: string, text: string, rules: ReadonlySet<string>): RuleViolation[] {
  const found: RuleViolation[] = [];
  const lineAt = (offset: number): number => text.slice(0, offset).split("\n").length;
  const add = (ruleId: string, line: number, problem: string): void => {
    if (rules.has(ruleId)) found.push({ ruleId, file, line, problem });
  };
  if (/\.(sql|prisma)$/i.test(file)) {
    // Comments become spaces, so line numbers hold.
    const bare = text.replace(file.toLowerCase().endsWith(".sql") ? /--[^\n]*|\/\*[\s\S]*?\*\//g : /\/\/[^\n]*/g, (comment) => comment.replace(/[^\n]/g, " "));
    for (const match of bare.matchAll(file.toLowerCase().endsWith(".sql") ? SQL_FLOAT_MONEY : PRISMA_FLOAT_MONEY)) {
      add("X-04", lineAt(match.index), `money is stored as a binary fraction (\`${match[0].trim()}\`). Use an integer of minor units (cents).`);
    }
    return found;
  }
  if (/\.html?$/i.test(file)) {
    const bare = text.replace(/<!--[\s\S]*?-->|<script\b[\s\S]*?<\/script>/gi, (part) => part.replace(/[^\n]/g, " "));
    // An image with an id or no address yet may be given its text by a script.
    for (const match of bare.matchAll(/<img\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)) {
      const tag = match[0];
      if (!/\salt(\s*=|[\s/>])/i.test(tag) && !/\s(id|aria-hidden)\s*=/i.test(tag) && /\ssrc\s*=\s*["'][^"'{]+["']/i.test(tag)) {
        add("X-13", lineAt(match.index), 'an image has no `alt` text. Say what it shows, or `alt=""` when it is decoration.');
      }
    }
    return found;
  }
  if (!CODE.test(file)) return found;

  const kind = /\.tsx$/i.test(file) ? ts.ScriptKind.TSX : /\.jsx$/i.test(file) ? ts.ScriptKind.JSX : /\.[cm]?js$/i.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const line = (node: ts.Node): number => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  const names = new Set<string>();
  const imports = new Set<string>();
  let hasServerListen = false;
  const literals: string[] = [];
  const collect = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) literals.push(node.getText(source));
    if (ts.isIdentifier(node)) names.add(node.text);
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) imports.add(node.moduleSpecifier.text);
    if (ts.isCallExpression(node)) {
      if (ts.isIdentifier(node.expression) && node.expression.text === "require") {
        const [first] = node.arguments;
        if (first && ts.isStringLiteral(first)) imports.add(first.text);
      }
      if (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "listen") {
        hasServerListen = true;
      }
    }
    ts.forEachChild(node, collect);
  };
  collect(source);

  /** The text of the function a node sits in, else the file's. */
  const around = (node: ts.Node): string => {
    for (let parent = node.parent; parent; parent = parent.parent) if (ts.isFunctionLike(parent)) return parent.getText(source);
    return text;
  };
  const readsPassword = (node: ts.Node): boolean =>
    /\b(req|request)\.body\.password\b|\{[^{}]*\bpassword\b[^{}]*\}\s*=\s*(await\s+)?(req|request)\.(body\b|json\(\))/.test(around(node));
  const server =
    !/^\s*["']use client["']/.test(text) &&
    (["express", "fastify", "hono", "koa", "http", "node:http", "https", "node:https"].some((name) => imports.has(name)) ||
      /export\s+(async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE)\b/.test(text) ||
      /(^|\/)(pages\/api\/|server\.[cm]?[jt]s$)/i.test(file));
  const boundedSomewhere = [...names].some((name) => /signal|abort|timeout|race/i.test(name));

  const fromRequest = (node: ts.Expression): boolean => {
    let current: ts.Expression = node;
    const chain: string[] = [];
    while (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)) {
      if (ts.isPropertyAccessExpression(current)) chain.unshift(current.name.text);
      current = current.expression;
    }
    return ts.isIdentifier(current) && /^(req|request)$/.test(current.text) && /^(body|query|params)$/.test(chain[0] ?? "") && chain.length > 1;
  };
  /** A value the file tests or converts somewhere may be safe where it is used. */
  const checkedInFile = (node: ts.Expression): boolean => {
    const value = node.getText(source).replace(/[.[\]()?*+^$|\\{}]/g, "\\$&");
    return new RegExp(String.raw`(\.test|\.parse|Number|parseInt|isInteger|includes|validate\w*)\(\s*${value}\s*[,)]`).test(text);
  };
  /** The fixed text and the inserted values of a template or a `+` chain. */
  const pieces = (node: ts.Expression): { fixed: string; inserted: ts.Expression[] } => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return { fixed: node.text, inserted: [] };
    if (ts.isTemplateExpression(node)) {
      return { fixed: node.head.text + node.templateSpans.map((span) => `?${span.literal.text}`).join(""), inserted: node.templateSpans.map((span) => span.expression) };
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = pieces(node.left);
      const right = pieces(node.right);
      return { fixed: left.fixed + right.fixed, inserted: [...left.inserted, ...right.inserted] };
    }
    return { fixed: "?", inserted: [node] };
  };
  const secretEnv = (node: ts.Expression): boolean => {
    let name = "";
    let base: ts.Expression | null = null;
    if (ts.isPropertyAccessExpression(node)) [name, base] = [node.name.text, node.expression];
    else if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression)) [name, base] = [node.argumentExpression.text, node.expression];
    return base !== null && /^(process\.env|import\.meta\.env)$/.test(base.getText(source)) && SECRET_ENV.test(name) && !PUBLIC_ENV.test(name);
  };
  const personal = (node: ts.Expression): boolean => {
    if (ts.isIdentifier(node)) return node.text === "password" && readsPassword(node);
    if (!ts.isPropertyAccessExpression(node)) return false;
    if (/^(req|request)\.body$/.test(node.getText(source))) return readsPassword(node);
    const chain = node.expression.getText(source).split(/[.?[\]]+/);
    return PERSONAL.test(node.name.text) && !chain.some((part) => ABOUT_A_FIELD.test(part) || /^[A-Z][A-Z0-9_]+$/.test(part));
  };
  /** What a log call writes out as it is: its arguments, template parts and object values. */
  const written = (node: ts.Expression): ts.Expression[] => {
    if (ts.isTemplateExpression(node)) return node.templateSpans.flatMap((span) => written(span.expression));
    if (ts.isObjectLiteralExpression(node)) {
      return node.properties.flatMap((property) =>
        ts.isShorthandPropertyAssignment(property) ? [property.name] : ts.isPropertyAssignment(property) ? written(property.initializer) : ts.isSpreadAssignment(property) ? written(property.expression) : [],
      );
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) return [...written(node.left), ...written(node.right)];
    if (ts.isCallExpression(node) && node.expression.getText(source) === "JSON.stringify" && node.arguments[0]) return written(node.arguments[0]);
    return [node];
  };
  const stackUses = (node: ts.Node): ts.Node[] => {
    if (ts.isPropertyAccessExpression(node) && node.name.text === "stack" && ts.isIdentifier(node.expression) && /^(e|ex|err|error|\w+Error)$/.test(node.expression.text)) return [node];
    const uses: ts.Node[] = [];
    ts.forEachChild(node, (child) => void uses.push(...stackUses(child)));
    return uses;
  };
  const attribute = (element: ts.JsxOpeningLikeElement, ...wanted: readonly string[]): boolean =>
    element.attributes.properties.some((item) => ts.isJsxSpreadAttribute(item) || wanted.includes(item.name.getText(source)));
  const element = (node: ts.JsxOpeningElement | ts.JsxSelfClosingElement): void => {
    const tag = node.tagName.getText(source);
    if (tag === "img" && !attribute(node, "alt", "aria-hidden")) {
      add("X-13", line(node), 'an image has no `alt` text. Say what it shows, or `alt=""` when it is decoration.');
    }
    const empty = ts.isJsxSelfClosingElement(node) || (ts.isJsxElement(node.parent) && node.parent.children.every((child) => ts.isJsxText(child) && child.containsOnlyTriviaWhiteSpaces));
    if (tag === "button" && empty && !attribute(node, "aria-label", "aria-labelledby", "title", "aria-hidden", "dangerouslySetInnerHTML", "children", "ref")) {
      add("X-13", line(node), "a button has no name: no text, `aria-label` or `title`.");
    }
  };

  interface RouteRegistration {
    readonly method: string;
    readonly routePath: string;
    readonly basePath: string;
    readonly line: number;
    readonly hasMiddlewareAuth: boolean;
    /** Written where it is registered, turns nobody away, and is wrong to leave open beside a protected sibling. */
    readonly open: boolean;
  }
  const routeRegs: RouteRegistration[] = [];
  const framework = [...imports].some((name) => /^(?:express|fastify|hono|koa|@koa\/router|koa-router)$/.test(name));
  /** `app.use(requireAuth)` guards the routes, so a route without its own guard is not open. */
  let guardsAll = false;

  const insideExpressStatic = (node: ts.Node): boolean => {
    for (let p = node.parent; p; p = p.parent) {
      if (ts.isCallExpression(p) && ts.isPropertyAccessExpression(p.expression) && p.expression.name.text === "static") {
        return true;
      }
    }
    return false;
  };

  const inspectFunctionLike = (node: ts.FunctionLikeDeclarationBase, fnName: string): void => {
    if (!node.body) return;
    // X-14: verifyPassword(password, storedHash) ignoring its hash parameter accepts any password.
    if (rules.has("X-14") && /^(?:verify|check|compare|validate)Password$/i.test(fnName) && node.parameters.length >= 2) {
      const hashParam = node.parameters[1];
      if (hashParam && ts.isIdentifier(hashParam.name) && /hash|digest|stored|expected|secret/i.test(hashParam.name.text)) {
        if (!isNodeUsedInBody(node.body, hashParam.name.text)) {
          add("X-14", line(node), `password verification function \`${fnName}\` ignores \`${hashParam.name.text}\` and can accept any password.`);
        }
      }
    }

    // X-01: user/owner-scoped DB helper ignoring userId and running unscoped SELECT/UPDATE/DELETE (IDOR / cross-user leak).
    if (rules.has("X-01")) {
      const userParam = node.parameters.find((p) => ts.isIdentifier(p.name) && USER_SCOPE_PARAM_RE.test(p.name.text));
      if (userParam && ts.isIdentifier(userParam.name)) {
        const paramName = userParam.name.text;
        const paramUsed = isNodeUsedInBody(node.body, paramName);
        if (!paramUsed) {
          const checkSql = (inner: ts.Node): void => {
            if (ts.isCallExpression(inner) && ts.isPropertyAccessExpression(inner.expression)) {
              const m = inner.expression.name.text;
              if (/^(prepare|query|execute|exec|all|get|run)$/.test(m) && inner.arguments[0]) {
                const sqlText = pieces(inner.arguments[0]).fixed;
                const tableMatch = /\b(?:from|update|delete\s+from)\s+["`\[]?([A-Za-z_][\w]*)/i.exec(sqlText);
                const table = tableMatch?.[1]?.toLowerCase() ?? "";
                if (
                  table &&
                  !/^(users|accounts|sessions)$/.test(table) &&
                  // A table with no owner column anywhere is shared by everyone on purpose, unless the function says it is one person's.
                  (/(?:For|By|Of)(?:User|Owner|Account)/.test(fnName) || literals.some((sql) => new RegExp(String.raw`\b${table}\b`, "i").test(sql) && USER_SCOPE_SQL_COL_RE.test(sql))) &&
                  /^\s*(?:select|update|delete)\b/i.test(sqlText) &&
                  !USER_SCOPE_SQL_COL_RE.test(sqlText)
                ) {
                  add(
                    "X-01",
                    line(inner),
                    `\`${fnName || "handler"}\` accepts \`${paramName}\` but queries \`${table}\` without scoping by user/owner (cross-user data leak / IDOR).`,
                  );
                }
              }
            }
            ts.forEachChild(inner, checkSql);
          };
          checkSql(node.body);
        }
      }
    }
  };

  const visit = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node)) {
      inspectFunctionLike(node, node.name?.text ?? "");
    } else if (ts.isMethodDeclaration(node)) {
      inspectFunctionLike(node, ts.isIdentifier(node.name) ? node.name.text : "");
    } else if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
      let inferredName = "";
      if (ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name)) {
        inferredName = node.parent.name.text;
      } else if (ts.isPropertyAssignment(node.parent) && ts.isIdentifier(node.parent.name)) {
        inferredName = node.parent.name.text;
      }
      inspectFunctionLike(node, inferredName);
    }

    if (ts.isIfStatement(node) && rules.has("X-11")) {
      const cond = node.expression.getText(source).replace(/\s+/g, " ");
      const checksHttpFail =
        /^!\s*(?:res|response|resp|r)\.ok$/.test(cond) ||
        /\b(?:res|response|resp|r)\.status\s*>=\s*400\b/.test(cond);
      if (checksHttpFail) {
        const thenText = node.thenStatement.getText(source);
        const reportsError = /\bthrow\b/.test(thenText) || ERROR_SIGNAL_RE.test(thenText);
        const isEmptyBlock =
          ts.isBlock(node.thenStatement) &&
          node.thenStatement.statements.filter((s) => !ts.isEmptyStatement(s)).length === 0;
        const showsSuccess = saysItWorked(node.thenStatement);
        if (!reportsError && (isEmptyBlock || showsSuccess)) {
          add(
            "X-11",
            line(node),
            "a failed HTTP response (`!res.ok`) is swallowed or shown as success instead of reporting the error to the user.",
          );
        }
      }
    }

    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateTail(node)) {
      const key = PROVIDER_KEY.exec(node.text)?.[0];
      if (key !== undefined && !MADE_UP_KEY.test(key)) add("X-05", line(node), "a secret key is written into the code. Read it from configuration (an environment variable).");
      if (/\b(create|alter)\s+table\b/i.test(node.text)) {
        for (const match of node.text.matchAll(SQL_FLOAT_MONEY)) {
          add("X-04", line(node) + node.text.slice(0, match.index).split("\n").length - 1, `money is stored as a binary fraction (\`${match[0].trim()}\`). Use an integer of minor units (cents).`);
        }
      }
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const method = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : "";
      const owner = ts.isPropertyAccessExpression(callee) ? callee.expression.getText(source) : "";
      const [first, second] = node.arguments;

      // Persistence: server entrypoint calling `.listen(` while passing literal `":memory:"` to DB/app setup.
      if (hasServerListen && rules.has("X-11") && !/\.test\.|\.spec\./i.test(file)) {
        for (const arg of node.arguments) {
          if ((ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) && arg.text === ":memory:") {
            add("X-11", line(node), 'server entrypoint opens SQLite with ":memory:", so saved data is lost on restart.');
          }
        }
      }

      if (method === "use" && node.arguments.some((arg) => AUTH_MIDDLEWARE_RE.test(arg.getText(source)) && !SESSION_SETUP_RE.test(arg.getText(source)))) guardsAll = true;

      // Express/router route checks (X-01 sibling authz + X-14 login without password verification).
      if (HTTP_METHODS.has(method.toLowerCase()) && first) {
        const routePath = stringValue(first);
        if (routePath && routePath.startsWith("/")) {
          const handlers = node.arguments.slice(1);
          const middlewareArgs = handlers.slice(0, -1);
          const finalHandler = handlers.at(-1);
          const hasMiddlewareAuth = middlewareArgs.some((arg) => AUTH_MIDDLEWARE_RE.test(arg.getText(source)));
          const handlerText = finalHandler ? finalHandler.getText(source) : "";
          const inline = finalHandler !== undefined && (ts.isArrowFunction(finalHandler) || ts.isFunctionExpression(finalHandler));
          if (framework && finalHandler !== undefined) {
            const writes = /^(?:put|patch|delete)$/i.test(method);
            routeRegs.push({
              method: method.toUpperCase(),
              routePath,
              basePath: resourceBasePath(routePath),
              line: line(node),
              hasMiddlewareAuth,
              // A public list beside a protected write is ordinary. Wrong is a change that never asks who it is, or
              // one person's data asked for by a route nobody had to sign in to reach.
              open: inline && !/\b(?:401|403)\b/.test(handlerText) && ((writes && !ANY_IDENTITY_RE.test(handlerText)) || PER_USER_CALL_RE.test(handlerText)),
            });
          }

          if (rules.has("X-14") && method.toLowerCase() === "post" && LOGIN_ROUTE_RE.test(routePath) && inline && !middlewareArgs.some((arg) => /passport|auth|verify/i.test(arg.getText(source)))) {
            // A sign-in by name only, or by a one-time code, is not a password that was skipped.
            const knowsAccounts = /password/i.test(handlerText) || USER_LOOKUP_RE.test(handlerText);
            if (SESSION_ISSUE_RE.test(handlerText) && !PASSWORD_CHECK_RE.test(handlerText) && knowsAccounts && !looksAtProof(finalHandler)) {
              add("X-14", line(node), `login route \`POST ${routePath}\` issues a session without verifying the password.`);
            }
          }
        }
      }

      if (first && /^(query|execute|exec|prepare|all|get|run|\$queryRawUnsafe|\$executeRawUnsafe)$/.test(method)) {
        const sql = pieces(first);
        if (SQL_STATEMENT.test(sql.fixed) && sql.inserted.some((value) => fromRequest(value) && !checkedInFile(value))) {
          add("X-02", line(node), "a value from the request is put straight into SQL text (SQL injection). Pass it as a query parameter.");
        }
      }
      if (/^(console|logger|log)$/.test(owner) && /^(log|info|warn|error|debug|trace|fatal)$/.test(method)) {
        const values = node.arguments.flatMap((argument) => written(argument));
        if (values.some(secretEnv)) add("X-05", line(node), "a secret from the configuration is written to the log. Do not log it.");
        if (values.some(personal)) add("X-07", line(node), "a password or card number is written to the log. Leave it out.");
      }
      if (ts.isIdentifier(callee) && callee.text === "fetch" && server && !boundedSomewhere && first) {
        const address = ts.isTemplateExpression(first) ? first.head.text : ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first) ? first.text : "";
        const options = second === undefined || (ts.isObjectLiteralExpression(second) && !second.properties.some((item) => ts.isSpreadAssignment(item) || (item.name !== undefined && item.name.getText(source) === "next")));
        if (/^https?:\/\/[^/]/i.test(address) && !/^https?:\/\/(localhost|127\.|0\.0\.0\.0|\[::1\])/i.test(address) && options) {
          // A `next: {...}` option is a cached Next.js read, not a call made for each visitor.
          add("X-10", line(node), "a server calls another service with no timeout, so it can hang. Pass `signal: AbortSignal.timeout(10000)` and handle the failure.");
        }
      }
      if (ts.isIdentifier(callee) && callee.text === "multer" && imports.has("multer")) {
        const textOnly = /\.none\(\)/.test(text) && !/\.(single|array|fields|any)\(/.test(text);
        const options = first && ts.isObjectLiteralExpression(first) ? first : null;
        const spread = options?.properties.some((item) => ts.isSpreadAssignment(item)) ?? false;
        const limited = options?.properties.some((item) => item.name?.getText(source) === "limits") ?? false;
        if (!textOnly && (first === undefined || (options !== null && !spread && !limited))) {
          add("X-08", line(node), "file uploads have no size limit. Give multer `limits: { fileSize }` and accept only the types needed.");
        }
        for (const item of options?.properties ?? []) {
          if (ts.isPropertyAssignment(item) && item.name.getText(source) === "dest" && ts.isStringLiteral(item.initializer) && /^(\.\/)?(public|static)(\/|$)/.test(item.initializer.text)) {
            add("X-08", line(node), "uploads are stored in a public folder, where anyone can open or run them. Store them outside it.");
          }
        }
      }
      // X-08: Non-multer uploads saved under public/ or static/ via path.join / path.resolve.
      if (
        rules.has("X-08") &&
        /^(join|resolve)$/.test(method) &&
        /^path$/.test(owner) &&
        !insideExpressStatic(node)
      ) {
        const literalArgs = node.arguments.map((a) => stringValue(a)).filter((s): s is string => s !== null);
        const hasPublicDir = literalArgs.some((seg) => PUBLIC_DIR_SEG_RE.test(seg) || /^(\.\/)?(public|static)\//i.test(seg));
        const hasUploadSeg = literalArgs.some((seg) => UPLOAD_SEG_RE.test(seg) || /(?:public|static)\/(?:uploads?|files?|attachments?)/i.test(seg));
        const assignedToUpload =
          ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name) && UPLOAD_VAR_RE.test(node.parent.name.text);
        if (hasPublicDir && (hasUploadSeg || assignedToUpload)) {
          add("X-08", line(node), "uploads are stored in a public folder, where anyone can open or run them. Store them outside it.");
        }
      }
      if (/^(send|json|end|write)$/.test(method) && /^(res|response|reply|Response|NextResponse)\b/.test(owner)) {
        // A function that asks which environment it is in may show the stack in development only.
        if (node.arguments.flatMap(stackUses).length > 0 && !DEVELOPMENT_ONLY.test(around(node))) {
          add("X-11", line(node), "the error's stack trace is sent to the browser. Send a short error message instead.");
        }
      }
    }
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) element(node);
    ts.forEachChild(node, visit);
  };
  visit(source);

  // X-01: a route left open on a resource whose other routes require sign-in.
  if (rules.has("X-01") && !guardsAll) {
    const protectedBases = new Set(routeRegs.filter((r) => r.hasMiddlewareAuth).map((r) => r.basePath));
    for (const reg of routeRegs) {
      if (protectedBases.has(reg.basePath) && !reg.hasMiddlewareAuth && reg.open) {
        add(
          "X-01",
          reg.line,
          `route \`${reg.method} ${reg.routePath}\` accesses protected resource \`${reg.basePath}\` without checking authentication.`,
        );
      }
    }
  }

  return found;
}

/** A call's address: its path, and whether something unknown is stuck to the end of it. */
function fetchedPath(node: ts.Expression | undefined): { readonly path: string; readonly open: boolean } | null {
  if (!node) return null;
  if (ts.isStringLiteralLike(node)) return { path: node.text.split("?")[0]!, open: false };
  if (!ts.isTemplateExpression(node)) return null;
  let path = node.head.text;
  for (const span of node.templateSpans) {
    if (path.includes("?")) break;
    // `/items/${id}` is one part of the path; `/items${query}` may be anything.
    if (!path.endsWith("/")) return { path, open: true };
    path += `:param${span.literal.text}`;
  }
  return { path: path.split("?")[0]!, open: false };
}

function methodOf(options: ts.Expression | undefined): string | null {
  if (!options) return "GET";
  if (!ts.isObjectLiteralExpression(options)) return null;
  let method = "GET";
  for (const property of options.properties) {
    if (ts.isSpreadAssignment(property)) return null;
    if (property.name?.getText() !== "method") continue;
    const value = ts.isPropertyAssignment(property) ? stringValue(property.initializer) : null;
    if (value === null) return null;
    method = value.toUpperCase();
  }
  return method;
}

/** Whether a registered route answers this path. `:x` is any one part, `*` and `[...x]` are the rest. */
function routeAnswers(route: string, call: { readonly path: string; readonly open: boolean }): boolean {
  const parts = (value: string): string[] => value.split("/").filter((part) => part !== "");
  const want = parts(call.path);
  const have = parts(route);
  for (let i = 0; i < have.length; i += 1) {
    const part = have[i]!;
    if (part.includes("*")) return true;
    const asked = want[i];
    if (asked === undefined) return call.open || have.slice(i).every((left) => left.endsWith("?"));
    const last = i === want.length - 1;
    if (!(part.startsWith(":") || asked === ":param" || part === asked || (call.open && last && part.startsWith(asked)))) return false;
  }
  return call.open || have.length === want.length;
}

/**
 * The routes a repo registers and the calls its client makes. `readable` is false when not every route can be read: a
 * proxy, a computed prefix or hand-written routing, or no API route at all. The route checks then say nothing.
 */
function readRoutes(files: readonly { readonly path: string; readonly content: string }[]) {
  const routes: { readonly method: string; readonly path: string }[] = [];
  const prefixes = new Set<string>();
  const calls: { readonly file: string; readonly line: number; readonly method: string | null; readonly path: string; readonly open: boolean }[] = [];
  let unreadable = false;

  for (const file of files) {
    if (!CODE.test(file.path)) continue;
    if (/createProxyMiddleware|http-proxy|\bproxy\s*:/.test(file.content) || /(^|\/)(server\/api\/|\+server\.)/.test(file.path)) unreadable = true;
    if (SKIPPED.test(file.path)) continue;
    // Next.js: the file is the route.
    const next = /(?:^|\/)(?:app\/(api(?:\/.*)?)\/route|pages\/(api\/.*?)(?:\/index)?)\.[cm]?[jt]sx?$/.exec(file.path);
    if (next) {
      const path = `/${(next[1] ?? next[2])!}`.replace(/\[\[?\.\.\.[^\]]*\]\]?/g, "*").replace(/\[([^\]]+)\]/g, ":$1");
      routes.push({ method: "ALL", path });
      continue;
    }
    const kind = /\.tsx$/i.test(file.path) ? ts.ScriptKind.TSX : /\.jsx$/i.test(file.path) ? ts.ScriptKind.JSX : /\.[cm]?js$/i.test(file.path) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
    const source = ts.createSourceFile(file.path, file.content, ts.ScriptTarget.Latest, true, kind);
    const lineOf = (node: ts.Node): number => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    const isServerFile = /\b(?:express|fastify|hono|koa)\b/i.test(file.content);
    if (isServerFile && /\b(?:req|request)\.url\b|\bpathname\s*===/.test(file.content)) unreadable = true;

    const walk = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        const [first, second] = node.arguments;
        if (ts.isPropertyAccessExpression(callee)) {
          const m = callee.name.text;
          const owner = callee.expression.getText(source);
          const path = stringValue(first);
          const server = isServerFile || /^(?:app|router|server|fastify)$/i.test(owner);
          if (server && (m === "use" || m === "basePath" || (m === "route" && second !== undefined))) {
            if (path !== null && path.startsWith("/")) prefixes.add(path.replace(/\/+$/, ""));
            // A prefix kept in a constant cannot be followed.
            else if (second !== undefined && first && (ts.isTemplateExpression(first) || (ts.isIdentifier(first) && /path|prefix|base|url|api/i.test(first.text)))) unreadable = true;
          } else if (server && m === "route" && path !== null) {
            routes.push({ method: "ALL", path });
          } else if (server && (HTTP_METHODS.has(m) || m === "all") && second !== undefined) {
            if (path !== null && path.startsWith("/")) routes.push({ method: m.toUpperCase(), path });
            else if (isServerFile && first && ts.isTemplateExpression(first)) unreadable = true;
          }
        }
        if (ts.isIdentifier(callee) && callee.text === "fetch" && !isServerFile) {
          const url = fetchedPath(first);
          if (url && url.path.startsWith("/api/")) calls.push({ file: file.path, line: lineOf(node), method: methodOf(second), ...url });
        }
      }
      if (ts.isPropertyAssignment(node) && isServerFile) {
        const name = node.name.getText(source);
        if (name === "prefix") {
          const value = stringValue(node.initializer);
          if (value === null) unreadable = true;
          else prefixes.add(value.replace(/\/+$/, ""));
        }
        // fastify.route({ method, url })
        const url = name === "url" ? stringValue(node.initializer) : null;
        if (url !== null && url.startsWith("/")) routes.push({ method: "ALL", path: url });
      }
      ts.forEachChild(node, walk);
    };
    walk(source);
  }

  // Routers inside routers: a path may sit under up to three prefixes.
  const all = new Set([""]);
  for (let depth = 0; depth < 3; depth += 1) for (const outer of [...all]) for (const inner of prefixes) if (all.size < 200) all.add(`${outer}${inner}`);
  const registered = routes.flatMap((route) => [...all].map((prefix) => ({ method: route.method, path: `${prefix}${route.path}`.replace(/(.)\/+$/, "$1") })));
  return { calls, registered, readable: !unreadable && registered.some((route) => route.path === "/api" || route.path.startsWith("/api/")) };
}

type Registered = ReturnType<typeof readRoutes>["registered"];

const answered = (registered: Registered, method: string | null, call: { readonly path: string; readonly open: boolean }): boolean =>
  registered.some((route) => (method === null || route.method === "ALL" || route.method === method || (method === "HEAD" && route.method === "GET")) && routeAnswers(route.path, call));

/** Cross-checks literal client `fetch("/api/...")` calls against the routes the same repo registers. */
export function checkProjectRouteContract(files: readonly { readonly path: string; readonly content: string }[]): RuleViolation[] {
  const { calls, registered, readable } = readRoutes(files);
  if (!readable) return [];
  return calls
    .filter((call) => !answered(registered, call.method, call))
    .map((call) => ({
      ruleId: "X-11",
      file: call.file,
      line: call.line,
      problem: `frontend calls \`${call.method ?? "?"} ${call.path}\`, but no matching backend route is registered.`,
    }));
}

const PLANNED_ROUTE_RE = /\b(GET|POST|PUT|PATCH|DELETE)\s+(\/api\/[\w\-./:{}[\]]*[\w}\]])/g;

/** The API routes the plan itself writes down, from its requirements, checks and contracts. */
export function plannedRoutes(texts: readonly string[]): { readonly method: string; readonly path: string }[] {
  const found = new Map<string, { readonly method: string; readonly path: string }>();
  for (const text of texts) {
    for (const sentence of text.split(/(?<=[.!?;])\s+|\n/)) {
      // "There is no DELETE /api/x" and "GET /api/nope gives 404" ask for the opposite; another service's address is not ours.
      if (/\b(?:no|not|never|without|remove[sd]?|drop|unknown|invalid|unsupported|404|405|external|third[- ]party|upstream)\b|https?:\/\//i.test(sentence)) continue;
      for (const match of sentence.matchAll(PLANNED_ROUTE_RE)) {
        const path = match[2]!.replace(/\{[^}]*\}|\[[^\]]*\]/g, ":param").replace(/:[A-Za-z_]\w*/g, ":param");
        found.set(`${match[1]!} ${path}`, { method: match[1]!, path });
      }
    }
  }
  return [...found.values()];
}

/** A route the plan names that the finished app does not register. */
export function missingPlannedRoutes(texts: readonly string[], files: readonly { readonly path: string; readonly content: string }[]): RuleViolation[] {
  const planned = plannedRoutes(texts);
  if (planned.length === 0) return [];
  const { registered, readable } = readRoutes(files);
  if (!readable) return [];
  const server = files.find((file) => !SKIPPED.test(file.path) && /\.(?:get|post|put|patch|delete)\(\s*["'`]\//i.test(file.content))?.path ?? files[0]!.path;
  return planned
    .filter((route) => !answered(registered, route.method, { path: route.path, open: false }))
    .map((route) => ({ ruleId: "planned-route", file: server, line: 1, problem: `the plan names \`${route.method} ${route.path}\`, but the app has no such route.` }));
}

/** The new side of `git diff --unified=0`: each changed file and the line numbers added to it. */
export function addedLines(diff: string): Map<string, Set<number>> {
  const files = new Map<string, Set<number>>();
  let lines: Set<number> | null = null;
  let header = false;
  for (const row of diff.split("\n")) {
    if (row.startsWith("diff --git ")) [header, lines] = [true, null];
    else if (header && row.startsWith("+++ b/")) files.set(row.slice(6).replace(/[\t\r]+$/, ""), (lines = new Set()));
    else if (row.startsWith("@@ ")) {
      header = false;
      const hunk = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(row);
      if (!hunk || lines === null) continue;
      for (let n = Number(hunk[1]), left = Number(hunk[2] ?? 1); left > 0; n += 1, left -= 1) lines.add(n);
    }
  }
  return files;
}

/** The checked rules whose scope meets what the planned tasks touch. */
function rulesInScope(stateDb: ProjectStateDb): Set<string> {
  const parse = (raw: unknown): Record<string, unknown> => {
    try {
      return (typeof raw === "string" ? JSON.parse(raw) : (raw ?? {})) as Record<string, unknown>;
    } catch {
      return {};
    }
  };
  const tags = new Set<string>();
  for (const row of sqlAll(stateDb, "SELECT fields FROM nodes WHERE kind = 'task' AND status = 'active'")) {
    const touches = parse(row.fields).touches;
    for (const tag of Array.isArray(touches) ? touches : []) tags.add(String(tag));
  }
  const nodes = new Map(sqlAll(stateDb, "SELECT id, fields FROM nodes WHERE kind = 'rule' AND status = 'active'").map((row) => [String(row.id), parse(row.fields)]));
  return new Set(
    ACCEPTANCE_CROSS_CUTTING_RULE_IDS.filter((ruleId) => {
      if (!(STATIC_RULE_IDS as readonly string[]).includes(ruleId)) return false;
      const scope = resolveRuleScope(ruleId, nodes.get(ruleId) ?? {});
      return scope !== null && scopeMatches(scope, tags);
    }),
  );
}

function walkCodeFiles(root: string): { readonly path: string; readonly content: string }[] {
  const out: { readonly path: string; readonly content: string }[] = [];
  const visit = (dir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === ".git" || entry.name === "node_modules" || entry.name === "dist" || entry.name === "build") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(full);
      } else if (entry.isFile()) {
        const rel = path.relative(root, full).replaceAll("\\", "/");
        if (!CODE.test(rel) || SKIPPED.test(rel)) continue;
        try {
          const stat = fs.lstatSync(full);
          if (!stat.isFile() || stat.size > MAX_BYTES) continue;
          out.push({ path: rel, content: fs.readFileSync(full, "utf8") });
        } catch {
          continue;
        }
      }
    }
  };
  visit(root);
  return out;
}

/**
 * Every violation on a line that `head` has and the developer's own branch does not: their existing code is never held
 * against the build.
 */
export async function staticRuleViolations(input: {
  readonly stateDb: ProjectStateDb;
  readonly repo: string;
  /** A checkout of `head`. */
  readonly checkout: string;
  readonly head: string;
}): Promise<RuleViolation[]> {
  const rules = rulesInScope(input.stateDb);
  // Checks are left out: they also try addresses that must not exist. With features left out by the person, a route
  // that is missing may be one of theirs, so nothing is claimed.
  const plan = readLeftOut(input.stateDb).size > 0 ? [] : sqlAll(input.stateDb, "SELECT title, text, fields FROM nodes WHERE kind IN ('requirement','spec_item','contract') AND status = 'active'")
    .flatMap((row) => [row.title, row.text, row.fields].filter((value): value is string => typeof value === "string"));
  const unbuilt = plannedRoutes(plan).length === 0 ? [] : missingPlannedRoutes(plan, walkCodeFiles(input.checkout));
  if (rules.size === 0) return unbuilt;
  const base = await execGit(["-C", input.repo, "merge-base", "HEAD", input.head], { timeoutMs: 20_000 });
  // A check that could not read the code has not passed it: the caller says it was not checked.
  if (base.status !== 0) throw new Error("git could not find where the build started");
  const diff = await execGit(["-C", input.repo, "-c", "core.quotepath=off", "diff", "--unified=0", "--no-color", "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/", base.stdout.trim(), input.head], { timeoutMs: 60_000 });
  if (diff.status !== 0) throw new Error("git could not list the added lines");
  const addedMap = addedLines(diff.stdout);
  const found: RuleViolation[] = [...unbuilt];
  for (const [file, added] of addedMap) {
    if (SKIPPED.test(file) || added.size === 0) continue;
    const absolute = path.join(input.checkout, ...file.split("/"));
    let text: string;
    try {
      const stat = fs.lstatSync(absolute);
      if (!stat.isFile() || stat.size > MAX_BYTES) continue;
      text = fs.readFileSync(absolute, "utf8");
    } catch {
      continue;
    }
    found.push(...checkFile(file, text, rules).filter((violation) => added.has(violation.line)));
  }

  if (rules.has("X-11") && addedMap.size > 0) {
    const projectFiles = walkCodeFiles(input.checkout);
    const routeViolations = checkProjectRouteContract(projectFiles);
    // Only calls the build wrote: the person's existing code is never held against it.
    found.push(...routeViolations.filter((v) => addedMap.get(v.file)?.has(v.line) === true));
  }
  return found;
}
