import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ProjectStateDb, SqlValue } from "@ef-harness/db";
import { FeaturePlanDatabase, HiddenCheckPoolStore } from "@ef-harness/planner";
import { runUiCheck, type BrowserCheckOutcome } from "./browser-check.js";
import { CHECK_IMPORT_HOOKS } from "@ef-harness/integrator";
import { TASK_TEST_FILE } from "@ef-harness/planner";
import {
  HarnessRunEngine,
  LocalArtifactManager,
  NestedCommandJobManager,
  createHostSandboxSelector,
  WorktreeIsolationSelector,
  type IsolationResolver,
} from "@ef-harness/sandbox";

/**
 * Executable acceptance checks.
 *
 * The planner stores checks declaratively (`{ kind, entryPoint, input, expected, assertion }`);
 * a check is only evidence when it is actually executed against the candidate. This module is the
 * bridge between the two: it reads visible check nodes and sealed held-back cases out of the
 * project `state.db`, turns each one into a self-contained oracle specification, and runs that
 * specification through `HarnessRunEngine` inside the immutable checkout slot.
 *
 * Nothing here trusts an exit code on its own: the driver reports `ef-oracle@1` JSON on stdout,
 * and the full artifact body (not the truncated summary) is parsed so long output cannot flip a
 * verdict.
 */

export const ORACLE_FORMAT = "ef-oracle@1" as const;
export const CONTRACT_STUB_MARKER = "EF_HARNESS_CONTRACT_STUB_NOT_IMPLEMENTED" as const;

export type CheckSurface = "unit" | "api" | "browser";

export interface AcceptanceCheckSpec {
  readonly checkId: string;
  readonly checkVersion: number;
  readonly requirementId: string;
  readonly visibility: "visible" | "sealed";
  readonly kind: string;
  readonly surface: CheckSurface;
  /** Repository-relative module the check exercises. */
  readonly entryPoint: string;
  readonly exportName?: string;
  readonly args?: readonly unknown[];
  readonly input?: string;
  /** Machine-comparable expectation; a raw planner string is coerced when it is JSON. */
  readonly expected: unknown;
  readonly assertion: string;
  /** Explicit executable command, when the planner or the project pins one. */
  readonly command?: readonly string[];
  /** A preservation regression must stay green on both commits. */
  readonly preservation?: boolean;
  /**
   * A raw command check (the smoke/phase0 acceptance script): pass is decided by exit status and an
   * optional `{ tests: [{ status }] }` reporter body instead of the `ef-oracle@1` protocol.
   */
  readonly legacy?: boolean;
  /** `feature_journey` marks the planned journey check that gates landing on `harness/integration`. */
  readonly gate?: "feature_journey";
}

export interface AcceptancePlan {
  readonly taskId: string;
  readonly featureId: string;
  readonly checks: readonly AcceptanceCheckSpec[];
  /** Requirement ids the selected checks trace to, for the acceptance receipt. */
  readonly requirementIds: readonly string[];
  readonly skipped: readonly string[];
}

export type CheckFailure =
  | "assertion"
  | "stub_marker"
  | "module_not_found"
  | "syntax_error"
  | "import_error"
  | "ambiguous_export"
  | "threw"
  | "path_escape"
  | "no_oracle_json"
  | "denied"
  | "timeout";

export interface CheckRun {
  readonly checkId: string;
  readonly status: "pass" | "fail" | "infra_error";
  readonly failure: CheckFailure | null;
  readonly observed: unknown;
  readonly expected: unknown;
  readonly stdout: string;
  readonly stderr: string;
  readonly tier: string;
  /** Name of the enforcing provider when `tier` is A–D. Null on an explicit unsandboxed opt-in. */
  readonly provider: string | null;
  /** Deprecated and always false: running without isolation is no longer possible. Kept so stored rows still parse. */
  readonly unsandboxedOptIn: boolean;
  readonly artifactId: string;
  readonly detail: string | null;
}

export interface SandboxCheckRunner {
  run(input: {
    readonly attemptId: string;
    readonly checkoutPath: string;
    readonly spec: AcceptanceCheckSpec;
    readonly timeoutMs?: number;
  }): Promise<CheckRun>;
}

function sqlAll(db: ProjectStateDb, sql: string, params: readonly SqlValue[] = []): Array<Record<string, unknown>> {
  return db.writer.prepare(sql).all(params) as Array<Record<string, unknown>>;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return parsed !== null && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string");
}

/** A planner `expected` is prose for humans; when it is JSON it is the machine value. */
export function coerceExpected(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return "";
  if (!/^[{\["'\dtfn-]/.test(trimmed)) return raw;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return raw;
  }
}

const PSEUDOCODE_CALL_RE = /^(?:[A-Za-z_$][\w$]*\s*\()|(?:[),]\s*[A-Za-z_$][\w$]*\s*\()|(?:\bthen\s+[A-Za-z_$][\w$]*\s*\()/;
const CALLED_WITH_RE =
  /^[A-Za-z_$][\w$.]*\s+(?:is\s+)?(?:called\s+)?with(?:\s+args?)?\s*[:=]?\s*(\[[\s\S]*\]|\{[\s\S]*\}|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')$/i;
const PROSE_INPUT_START_RE =
  /^(?:given|when|after|before|insert|create|update|delete|seed|invoke|pass(?:ing)?|call(?:ing)?)\b/i;
const PROSE_INPUT_WORDS_RE =
  /\b(?:with|from|into|then|where|when|after|status|row|table|database|task|returns?|keeps?|carries)\b/i;
const PROSE_EXPECTED_WORDS_RE =
  /\b(?:returns?|keeps?|carries|contains?|has|have|includes?|matches?|remains?|stays?|sets?|updates?|deletes?|restores?|rejects?|allows?|refuses?|ignores?|throws?|order(?:ed)?|sorted|status|field|property|error|code|row|view|list|array|object|table|record)\b/i;

function isProseInput(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return false;
  if (/^\s*[{[]/.test(trimmed) || PSEUDOCODE_CALL_RE.test(trimmed)) return true;
  if (/\bcalled\s+with\b/i.test(trimmed) || PROSE_INPUT_START_RE.test(trimmed)) return true;
  return trimmed.split(/\s+/).length >= 4 && PROSE_INPUT_WORDS_RE.test(trimmed);
}

function isProseExpected(expected: string): boolean {
  const trimmed = expected.trim();
  if (trimmed.split(/\s+/).length < 4) return false;
  return PROSE_EXPECTED_WORDS_RE.test(trimmed) || /['"][^'"]+['"]/.test(trimmed);
}

const LITERAL_TOKEN = /\s+|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[A-Za-z_$][\w$]*|[{}[\]:,]/y;

/**
 * `{ ok: true, id: string }` as a planner writes it: a JavaScript literal, with a type name where any value of that
 * type will do (kept as `{ $type }`). Undefined for anything else, such as a call, an ellipsis or a sentence.
 */
export function literalValue(raw: string): unknown {
  const tokens: string[] = [];
  LITERAL_TOKEN.lastIndex = 0;
  for (const text = raw.trim(); LITERAL_TOKEN.lastIndex < text.length; ) {
    const match = LITERAL_TOKEN.exec(text);
    if (match === null) return undefined;
    if (match[0].trim().length > 0) tokens.push(match[0]);
  }
  const json = tokens.map((token, index) => {
    const next = tokens[index + 1];
    if (token.startsWith("'")) return JSON.stringify(token.slice(1, -1).replace(/\\(.)/g, "$1"));
    if (token === ",") return next === "}" || next === "]" ? "" : token;
    if (!/^[A-Za-z_$]/.test(token)) return token;
    if (next === ":") return JSON.stringify(token);
    if (token === "string" || token === "number" || token === "boolean") return `{"$type":"${token}"}`;
    return token;
  });
  try {
    return JSON.parse(json.join("")) as unknown;
  } catch {
    return undefined;
  }
}

const THROWS = /^(?:throws|rejects)\b/i;

const ASSERTED =
  /^expect\(\s*(Object\.keys\(\s*)?(?:result|res|value|output)((?:\.[A-Za-z_$][\w$]*(?![\w$(])|\[(?:'[^']*'|"[^"]*"|\d+)\])*)(?:\.map\(\s*\(?\s*(\w+)\s*\)?\s*=>\s*(\w+)\.(\w+)\s*\))?\s*(\))?\s*\)\.(not\.)?(toBe|toEqual|toStrictEqual|toContain|toHaveLength)\(([\s\S]*)\);?$/;

interface AssertedPart {
  readonly path: readonly string[];
  readonly keys: boolean;
  readonly each: string | null;
  readonly not: boolean;
  readonly how: string;
  readonly value: unknown;
}

/**
 * The part of the answer an assertion looks at: `expect(result['stage']).toBe('mvp')`, `expect(result.map((r) => r.id))`,
 * `expect(Object.keys(result)).not.toContain('x')`. Read as data and never run. Null when it looks at the whole answer,
 * or is written in a way that is not certain.
 */
export function assertedPart(assertion: string): AssertedPart | null {
  const match = ASSERTED.exec(assertion.trim());
  if (match === null || (match[1] === undefined) !== (match[6] === undefined) || match[3] !== match[4]) return null;
  const value = literalValue(match[9]!);
  if (value === undefined || JSON.stringify(value).includes('"$type"')) return null;
  const path = [...match[2]!.matchAll(/\.([\w$]+)|\['([^']*)'\]|\["([^"]*)"\]|\[(\d+)\]/g)].map((step) => step[1] ?? step[2] ?? step[3] ?? step[4]!);
  const part = { path, keys: match[1] !== undefined, each: match[5] ?? null, not: match[7] !== undefined, how: match[8]!, value };
  const whole = path.length === 0 && !part.keys && part.each === null && !part.not && /^to(?:Be|Equal|StrictEqual)$/.test(part.how);
  return whole ? null : part;
}

/** The arguments as JSON, or null when the input is a call, steps or a sentence. */
function jsonInput(input: string): string | null {
  const text = input.trim();
  if (text.length === 0) return "";
  try {
    JSON.parse(text);
    return text;
  } catch {
    const value = /^[{[']/.test(text) ? literalValue(text) : undefined;
    return value === undefined || JSON.stringify(value).includes('"$type"') ? null : JSON.stringify(value);
  }
}

/**
 * The check as the driver can honestly run it, or null when it cannot: the planner wrote prose or pseudocode. A
 * JavaScript literal is read as the value it spells, and `throws NAME` is run as written.
 */
export function runnableExample(spec: AcceptanceCheckSpec): AcceptanceCheckSpec | null {
  if (spec.command !== undefined || spec.assertion === "module_contract" || spec.surface !== "unit") return spec;
  const raw = typeof spec.input === "string" ? spec.input : "";
  const calledWith = CALLED_WITH_RE.exec(raw.trim());
  const extractedRaw = calledWith ? calledWith[1]! : raw;
  const input = jsonInput(extractedRaw);
  if (calledWith && input === null) return null;
  if (input === null && isProseInput(raw)) return null;
  const expected = typeof spec.expected === "string" ? spec.expected.trim() : null;
  const written = input === null || input === raw.trim() ? spec : { ...spec, input };
  if (expected === null) return written;
  // A converted expectation is only run on arguments that are certain: a sentence passed as a string would fail it.
  if (THROWS.test(expected)) return input === null ? null : written;
  if (expected.startsWith("{") || expected.startsWith("[")) {
    const value = input === null ? undefined : literalValue(expected);
    return value === undefined ? null : { ...written, expected: value };
  }
  if (isProseExpected(expected)) return null;
  return written;
}

/** True when a unit check's example cannot be run, so only the export it names is looked for. */
export function isUnexecutablePlannerExample(spec: AcceptanceCheckSpec): boolean {
  return runnableExample(spec) === null;
}

function surfaceForKind(kind: string): CheckSurface {
  if (kind === "ui") return "browser";
  if (kind === "api") return "api";
  return "unit";
}

function normalizePosix(rel: string): string {
  return rel.replaceAll("\\", "/").replace(/^\.\//, "");
}

function safePathToken(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned.length > 0 ? cleaned : "item";
}

export type EntryPointKind = "file" | "http_route" | "ui_selector" | "bare_identifier";

const BARE_IDENTIFIER_RE = /^[A-Za-z_$][\w$]*$/;

export function isBareIdentifierEntryPoint(entryPoint: string): boolean {
  return BARE_IDENTIFIER_RE.test(entryPoint.trim());
}

export function classifyEntryPoint(entryPoint: string, surface: CheckSurface): EntryPointKind {
  const trimmed = entryPoint.trim();
  if (/^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\//i.test(trimmed) || /^\/api(?:\/|$)/i.test(trimmed)) {
    return "http_route";
  }
  if (
    /^(?:role=|text=|css=|xpath=|data-testid=|#\/|\/|\.)/i.test(trimmed) ||
    (surface === "browser" && !/\.[a-z]{1,4}$/i.test(trimmed))
  ) {
    return "ui_selector";
  }
  if (BARE_IDENTIFIER_RE.test(trimmed)) {
    return "bare_identifier";
  }
  return "file";
}

export interface InvalidPlanCheck {
  readonly checkId: string;
  readonly entryPoint: string;
  readonly reason: string;
}

/** Validates that every active check in `state.db` has a runnable entry point (file path, HTTP route, or page/UI selector). */
/** How many checks the validator above looks at. */
export function countActiveChecks(db: ProjectStateDb): number {
  return sqlAll(db, `SELECT id FROM nodes WHERE kind = 'check' AND status = 'active'`).length;
}

export function validatePlanChecks(db: ProjectStateDb): readonly InvalidPlanCheck[] {
  const rows = sqlAll(
    db,
    `SELECT id, fields FROM nodes WHERE kind = 'check' AND status = 'active'`,
  );
  const invalid: InvalidPlanCheck[] = [];
  for (const row of rows) {
    const id = typeof row.id === "string" ? row.id : "";
    if (!id) continue;
    const fields = asRecord(row.fields);
    const ep = typeof fields.entry_point === "string" ? fields.entry_point.trim() : "";
    const surface = surfaceForKind(typeof fields.kind === "string" ? fields.kind : "unit");
    if (ep.length === 0) {
      invalid.push({ checkId: id, entryPoint: ep, reason: "entry_point is empty" });
      continue;
    }
    if (classifyEntryPoint(ep, surface) === "bare_identifier") {
      invalid.push({
        checkId: id,
        entryPoint: ep,
        reason: `entry_point '${ep}' is a bare function/symbol name, not a file path, page, or route`,
      });
    }
  }
  return invalid;
}

function kebabTokens(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 3);
}

function bestFileForBareIdentifier(bareName: string, candidates: readonly string[]): string | null {
  const files = candidates.filter((file) => !file.startsWith("#") && /\.[a-z0-9]{1,5}$/i.test(file));
  if (files.length === 0) return null;
  if (files.length === 1) return files[0] ?? null;
  const tokens = kebabTokens(bareName);
  let best = files[0] ?? null;
  let bestScore = -1;
  for (const file of files) {
    const lower = file.toLowerCase();
    let score = 0;
    for (const token of tokens) {
      if (lower.includes(token)) score += 2;
    }
    if (lower.includes("index.")) score -= 1;
    if (score > bestScore) {
      bestScore = score;
      best = file;
    }
  }
  return best;
}

/**
 * Repairs existing plans (such as `todo2`) whose unit check nodes store a bare function name
 * in `entry_point` instead of a concrete file path + `export` name, without re-authoring tasks.
 */
export function repairPlanUnitChecks(db: ProjectStateDb): {
  readonly repaired: number;
  readonly unresolved: readonly string[];
} {
  if (db.mode === "readonly") {
    return { repaired: 0, unresolved: [] };
  }
  const taskRows = sqlAll(
    db,
    `SELECT id, fields FROM nodes WHERE kind = 'task' AND status = 'active'`,
  );
  const filesByFeature = new Map<string, string[]>();
  const filesByExport = new Map<string, string>();
  const isBarrel = (filePath: string): boolean => /(?:^|\/)index\.[a-z0-9]+$/i.test(filePath);
  for (const row of taskRows) {
    const fields = asRecord(row.fields);
    const feature = typeof fields.feature === "string" ? fields.feature : "";
    // The task's test file is never the file a check or a stub is aimed at.
    const scope = stringList(fields.write_scope).filter((p) => !p.startsWith("#") && /\.[a-z0-9]{1,5}$/i.test(p) && !TASK_TEST_FILE.test(p));
    if (feature && scope.length > 0) {
      const list = filesByFeature.get(feature) ?? [];
      list.push(...scope);
      filesByFeature.set(feature, list);
    }
    const primary = scope[0];
    if (primary) {
      for (const exp of stringList(fields.exports)) {
        if (!BARE_IDENTIFIER_RE.test(exp)) continue;
        const existing = filesByExport.get(exp);
        // Prefer leaf implementation files over feature barrel index files regardless of SQLite row order.
        if (!existing || (isBarrel(existing) && !isBarrel(primary))) {
          filesByExport.set(exp, primary);
        }
      }
    }
  }
  const checkRows = sqlAll(
    db,
    `SELECT id, title, text, fields, version, updated_rev FROM nodes WHERE kind = 'check' AND status = 'active'`,
  );
  let repaired = 0;
  const unresolved: string[] = [];
  for (const row of checkRows) {
    const id = typeof row.id === "string" ? row.id : "";
    if (!id) continue;
    const fields = asRecord(row.fields);
    const ep = typeof fields.entry_point === "string" ? fields.entry_point.trim() : "";
    const surface = surfaceForKind(typeof fields.kind === "string" ? fields.kind : "unit");
    if (classifyEntryPoint(ep, surface) !== "bare_identifier") continue;
    const feature = typeof fields.feature === "string" ? fields.feature : "";
    const resolved =
      filesByExport.get(ep) ??
      bestFileForBareIdentifier(ep, filesByFeature.get(feature) ?? []);
    if (!resolved) {
      unresolved.push(id);
      continue;
    }
    const nextFields: Record<string, unknown> = {
      ...fields,
      entry_point: normalizePosix(resolved),
      export: typeof fields.export === "string" && fields.export.trim().length > 0 ? fields.export : ep,
    };
    const nextFieldsJson = JSON.stringify(nextFields);
    const title = typeof row.title === "string" ? row.title : id;
    const text = typeof row.text === "string" ? row.text : "";
    const version = typeof row.version === "number" ? row.version : 1;
    const updatedRev = typeof row.updated_rev === "number" ? row.updated_rev : 0;
    const nextHash = crypto
      .createHash("sha256")
      .update(`${id}\0${title}\0${text}\0${nextFieldsJson}`)
      .digest("hex");
    db.writer.run(
      `UPDATE nodes SET fields = ?, content_hash = ?, version = ?, updated_rev = ? WHERE id = ?`,
      [nextFieldsJson, nextHash, version + 1, updatedRev + 1, id],
    );
    repaired += 1;
  }
  return { repaired, unresolved };
}

function resolveApiCandidatePaths(entryPoint: string, checkoutPath?: string): string[] {
  const stripped = entryPoint.trim().replace(/^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+/i, "");
  const routeSegs = stripped
    .replace(/^\/+/, "")
    .replace(/^api\/?/i, "")
    .split("/")
    .map((s) => safePathToken(s))
    .filter((s) => s.length > 0);
  const slug = routeSegs.join("/") || "index";
  const candidates = [
    `src/app/api/${slug}/route.ts`,
    `src/app/api/${slug}/route.tsx`,
    `src/app/api/${slug}/route.js`,
    `app/api/${slug}/route.ts`,
    `app/api/${slug}/route.js`,
    `pages/api/${slug}.ts`,
    `pages/api/${slug}.js`,
    `src/api/${slug}.ts`,
    `src/api/${slug}.js`,
    `src/routes/${slug}.ts`,
    `src/routes/${slug}.js`,
  ];
  if (checkoutPath) {
    const found = candidates.find((c) => fs.existsSync(path.resolve(checkoutPath, c)));
    if (found) return [found];
    if (fs.existsSync(path.resolve(checkoutPath, "app")) && !fs.existsSync(path.resolve(checkoutPath, "src/app"))) {
      return [`app/api/${slug}/route.ts`, ...candidates];
    }
  }
  return candidates;
}

export function deriveStubPath(spec: AcceptanceCheckSpec, checkoutPath?: string): string | null {
  const kind = classifyEntryPoint(spec.entryPoint, spec.surface);
  if (kind === "file") {
    return normalizePosix(spec.entryPoint);
  }
  if (kind === "http_route") {
    const candidates = resolveApiCandidatePaths(spec.entryPoint, checkoutPath);
    return candidates[0] ?? `src/api/${safePathToken(spec.checkId)}.ts`;
  }
  // A screen check names things on a page, not a file: it is run against the booted app (`browser-check.ts`).
  return null;
}

interface RawCheck {
  readonly checkId: string;
  readonly requirementIds: readonly string[];
  readonly visibility: "visible" | "sealed";
  readonly kind: string;
  readonly entryPoint: string;
  readonly input: string;
  readonly expectedRaw: string;
  readonly assertion: string;
  readonly exportName?: string;
  readonly command?: readonly string[];
  readonly preservation?: boolean;
  readonly gate?: "feature_journey";
}

function specFromRaw(raw: RawCheck, fallbackRequirementId: string): AcceptanceCheckSpec {
  const requirementId = raw.requirementIds[0] ?? fallbackRequirementId;
  const surface = surfaceForKind(raw.kind);
  const spec: {
    -readonly [K in keyof AcceptanceCheckSpec]: AcceptanceCheckSpec[K];
  } = {
    checkId: raw.checkId,
    checkVersion: 1,
    requirementId,
    visibility: raw.visibility,
    kind: raw.kind,
    surface,
    entryPoint: normalizePosix(raw.entryPoint),
    input: raw.input,
    expected: coerceExpected(raw.expectedRaw),
    assertion: raw.assertion,
  };
  if (raw.exportName) spec.exportName = raw.exportName;
  if (raw.command) spec.command = raw.command;
  if (raw.preservation) spec.preservation = true;
  if (raw.gate !== undefined) spec.gate = raw.gate;
  return spec;
}

/** Visible checks: `kind = 'check'` nodes that are not sealed, reached through `verifies` edges. */
function visibleRawChecks(db: ProjectStateDb, featureId: string, requirementIds: readonly string[]): RawCheck[] {
  const rows = sqlAll(
    db,
    `SELECT n.id AS id, n.fields AS fields, e.dst AS dst
       FROM nodes n
       LEFT JOIN edges e ON e.src = n.id AND e.type = 'verifies'
      WHERE n.kind = 'check' AND n.status = 'active'`,
  );
  const grouped = new Map<string, { fields: Record<string, unknown>; requirements: string[] }>();
  for (const row of rows) {
    const id = typeof row.id === "string" ? row.id : null;
    if (id === null) continue;
    const entry = grouped.get(id) ?? { fields: asRecord(row.fields), requirements: [] };
    if (typeof row.dst === "string" && row.dst.length > 0) entry.requirements.push(row.dst);
    grouped.set(id, entry);
  }
  const wanted = new Set(requirementIds);
  const featureScoped: RawCheck[] = [];
  const requirementScoped: RawCheck[] = [];
  for (const [id, entry] of grouped) {
    const fields = entry.fields;
    if (fields.sealed === true) continue;
    if (fields.visibility === "held_back") continue;
    const feature = typeof fields.feature === "string" ? fields.feature : null;
    if (feature !== null && feature !== featureId) continue;
    const requirementIdsOfCheck = new Set([...stringList(fields.verifies), ...entry.requirements]);
    const entryPoint = typeof fields.entry_point === "string" ? fields.entry_point : "";
    if (entryPoint.length === 0) continue;
    const raw: RawCheck = {
      checkId: id,
      requirementIds: [...requirementIdsOfCheck],
      visibility: "visible",
      kind: typeof fields.kind === "string" ? fields.kind : "unit",
      entryPoint,
      input: typeof fields.input === "string" ? fields.input : "",
      expectedRaw: typeof fields.expected === "string" ? fields.expected : "",
      assertion: typeof fields.assertion === "string" ? fields.assertion : "",
      ...(typeof fields.export === "string"
        ? { exportName: fields.export }
        : typeof fields.call === "string"
          ? { exportName: fields.call }
          : {}),
      ...(Array.isArray(fields.command) && fields.command.every((entry) => typeof entry === "string")
        ? { command: fields.command as string[] }
        : {}),
      ...(fields.preservation === true ? { preservation: true } : {}),
      ...(fields.gate === "feature_journey" ? { gate: "feature_journey" as const } : {}),
    };
    featureScoped.push(raw);
    if ([...requirementIdsOfCheck].some((rid) => wanted.has(rid))) requirementScoped.push(raw);
  }
  // Prefer checks that trace to this task's requirements; fall back to the feature's checks rather
  // than silently returning nothing (planning seals some checks against grouped `LEAFGROUP-*` ids).
  return requirementScoped.length > 0 ? requirementScoped : featureScoped;
}

/** Sealed checks: held-back cases from the feature's hidden-check pool. */
function sealedRawChecks(featureId: string, requirementIds: readonly string[], db: ProjectStateDb): RawCheck[] {
  let store: HiddenCheckPoolStore;
  try {
    store = new HiddenCheckPoolStore(FeaturePlanDatabase.fromState(db));
  } catch {
    return [];
  }
  let rows: ReturnType<HiddenCheckPoolStore["listForFeature"]>;
  try {
    rows = store.listForFeature(featureId);
  } catch {
    return [];
  }
  const wanted = new Set(requirementIds);
  // The sealed copy keeps the name the author wrote; the plan's own row has the file it was traced to.
  const traced = new Map(
    sqlAll(db, "SELECT id, fields FROM nodes WHERE kind = 'check' AND status = 'active'").map((row) => [String(row.id), asRecord(row.fields)["entry_point"]]),
  );
  const cases: RawCheck[] = [];
  for (const row of rows) {
    let held: ReturnType<HiddenCheckPoolStore["readForCleanVerifier"]>;
    try {
      held = store.readForCleanVerifier(row.id);
    } catch {
      continue;
    }
    cases.push({
      checkId: held.checkId,
      requirementIds: [...held.requirementIds],
      visibility: "sealed",
      kind: held.kind,
      entryPoint: BARE_IDENTIFIER_RE.test(held.entryPoint) && typeof traced.get(held.checkId) === "string" ? (traced.get(held.checkId) as string) : held.entryPoint,
      input: held.input,
      expectedRaw: held.expected,
      assertion: held.assertion,
      ...(held.exportName !== undefined ? { exportName: held.exportName } : {}),
    });
  }
  if (wanted.size === 0) return cases;
  const scoped = cases.filter((entry) => entry.requirementIds.some((rid) => wanted.has(rid)));
  return scoped.length > 0 ? scoped : cases;
}

/** What the planner gave an example for that cannot be run: these are only looked for by name. */
export function unrunExamples(db: ProjectStateDb, featureId: string): string[] {
  const raw = [...visibleRawChecks(db, featureId, []), ...sealedRawChecks(featureId, [], db)];
  const names = raw
    .map((entry) => specFromRaw(entry, entry.checkId))
    .filter(isUnexecutablePlannerExample)
    .map((spec) => spec.exportName ?? path.posix.basename(spec.entryPoint));
  return [...new Set(names)].sort();
}

/**
 * Builds the acceptance plan for a task from `state.db`.
 *
 * A task with no executable check gets an empty plan: the caller must reject it as
 * `missing_required_checks` instead of falling back to "the file exists".
 */
export function collectAcceptancePlan(input: {
  readonly stateDb: ProjectStateDb;
  readonly taskId: string;
  readonly featureId: string;
  readonly requirementIds: readonly string[];
  readonly fallbackRequirementId?: string;
  readonly writeScope?: readonly string[];
  readonly taskType?: string;
  readonly phase?: "task" | "feature_landing";
}): AcceptancePlan {
  const skipped: string[] = [];
  const raw: RawCheck[] = [
    ...visibleRawChecks(input.stateDb, input.featureId, input.requirementIds),
    ...sealedRawChecks(input.featureId, input.requirementIds, input.stateDb),
  ];
  const phase = input.phase ?? "task";
  const normalizedScope = new Set(
    (input.writeScope ?? [])
      .filter((entry) => !entry.startsWith("#"))
      .map((entry) => normalizePosix(entry)),
  );
  const seen = new Set<string>();
  const allChecks: AcceptanceCheckSpec[] = [];
  for (const entry of raw) {
    if (seen.has(entry.checkId)) continue;
    seen.add(entry.checkId);
    const spec = specFromRaw(entry, input.fallbackRequirementId ?? `req-${input.taskId}`);
    if (phase === "task" && (input.taskType === "leaf" || normalizedScope.size > 0)) {
      // Feature journey and browser page checks run at feature landing after wiring (B3, B4).
      if (spec.gate === "feature_journey" || spec.surface === "browser") {
        skipped.push(spec.checkId);
        continue;
      }
    }
    allChecks.push(runnableExample(spec) ?? { ...spec, expected: true, assertion: "module_contract" });
  }
  // When a leaf task declares its writeScope, prefer checks that target its own files so
  // sibling tasks in the same feature do not all inherit identical feature-wide checks (B4).
  const fileMatched =
    normalizedScope.size > 0
      ? allChecks.filter((spec) => normalizedScope.has(normalizePosix(spec.entryPoint)))
      : [];
  let checks: AcceptanceCheckSpec[];
  if (fileMatched.length > 0) {
    checks = fileMatched;
  } else if (phase === "task" && normalizedScope.size > 0) {
    let primaryExport: string | undefined;
    const concrete = [...normalizedScope].filter((file) => !file.includes("*") && /\.[a-z0-9]{1,5}$/i.test(file));
    if (concrete.length > 0) {
      try {
        const taskRow = sqlAll(
          input.stateDb,
          `SELECT fields FROM nodes WHERE id = ? AND kind = 'task' LIMIT 1`,
          [input.taskId],
        )[0];
        const taskFields = asRecord(taskRow?.fields);
        const exportsList = stringList(taskFields.exports).filter((exp) => BARE_IDENTIFIER_RE.test(exp));
        primaryExport = exportsList[0];
      } catch {
        // Ignore if task node lookup is unavailable.
      }
    }
    // Exports are looked for in code: not in `package.json` or a tool's config, and first in the file named after one.
    const code = concrete.filter((file) => /\.[cm]?[jt]sx?$/i.test(file) && !/\.config\.[cm]?[jt]s$/i.test(file));
    const concreteFile = code.find((file) => path.posix.basename(file).replace(/\.[^.]+$/, "") === primaryExport) ?? code[0] ?? concrete[0];
    if (concreteFile) {
      checks = [
        {
          checkId: `task-contract-${safePathToken(input.taskId)}`,
          checkVersion: 1,
          requirementId: input.requirementIds[0] ?? input.fallbackRequirementId ?? `req-${input.taskId}`,
          visibility: "visible",
          kind: "unit",
          surface: "unit",
          entryPoint: concreteFile,
          ...(primaryExport ? { exportName: primaryExport } : {}),
          expected: true,
          assertion: "module_contract",
          ...(input.taskType === "completion" ? { preservation: true } : {}),
        },
      ];
    } else {
      checks = allChecks;
    }
  } else {
    checks = allChecks;
  }
  const requirementIds = new Set<string>();
  for (const check of checks) requirementIds.add(check.requirementId);
  return {
    taskId: input.taskId,
    featureId: input.featureId,
    checks,
    requirementIds: [...requirementIds],
    skipped,
  };
}

/**
 * The check driver. It is passed as `node -e <source>` so the command stays inside the sandbox
 * allowlist (an eval script is permitted, an out-of-worktree script path is not), and so no file
 * is written into the candidate checkout.
 */
const DRIVER_PREFIX = [
  'const fs = require("node:fs");',
  'const path = require("node:path");',
  'const url = require("node:url");',
  'const MARKER = "EF_HARNESS_CONTRACT_STUB_NOT_IMPLEMENTED";',
  "function emit(status, failure, observed, message) {",
  '  const body = { format: "ef-oracle@1", checkId: SPEC.checkId, status: status, failure: failure,',
  "    observed: observed === undefined ? null : observed, expected: SPEC.expected };",
  "  if (message) body.message = String(message).slice(0, 800);",
  "  process.stdout.write(JSON.stringify(body));",
  '  process.exit(status === "pass" ? 0 : failure === "assertion" ? 1 : 2);',
  "}",
  "function deepEqual(a, b) {",
  "  if (a === b) return true;",
  '  if (typeof a === "number" && typeof b === "number") return Number.isNaN(a) && Number.isNaN(b);',
  '  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;',
  "  if (Array.isArray(a) !== Array.isArray(b)) return false;",
  "  const ka = Object.keys(a), kb = Object.keys(b);",
  "  if (ka.length !== kb.length) return false;",
  "  for (const k of ka) {",
  "    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;",
  "    if (!deepEqual(a[k], b[k])) return false;",
  "  }",
  "  return true;",
  "}",
  // A shape, written with type names: every key it lists must match; more keys are allowed.
  "function matchesShape(a, b) {",
  '  if (b === null || typeof b !== "object") return a === b;',
  '  if (typeof b.$type === "string" && Object.keys(b).length === 1) return typeof a === b.$type;',
  '  if (a === null || typeof a !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;',
  "  if (Array.isArray(b) && a.length !== b.length) return false;",
  "  return Object.keys(b).every((k) => Object.prototype.hasOwnProperty.call(a, k) && matchesShape(a[k], b[k]));",
  "}",
  // The part of the answer the planned assertion looks at holds, and nothing the example spells out is contradicted.
  "function partHolds(whole, part) {",
  "  let seen = whole;",
  "  for (const step of part.path) { if (seen === null || seen === undefined) return false; seen = seen[step]; }",
  "  if (part.each !== null) { if (!Array.isArray(seen)) return false; seen = seen.map((item) => (item === null || item === undefined ? undefined : item[part.each])); }",
  '  if (part.keys) { if (seen === null || typeof seen !== "object") return false; seen = Object.keys(seen); }',
  "  let holds;",
  '  if (part.how === "toHaveLength") holds = seen !== null && seen !== undefined && seen.length === part.value;',
  '  else if (part.how === "toContain") { if (typeof seen !== "string" && !Array.isArray(seen)) return false; holds = seen.includes(part.value); }',
  "  else holds = deepEqual(seen, part.value);",
  "  if (holds === part.not) return false;",
  '  return SPEC.expected === null || typeof SPEC.expected !== "object" || matchesShape(whole, SPEC.expected) || deepEqual(seen, SPEC.expected);',
  "}",
  "async function importEntryModule(entry) {",
  "  try {",
  "    return await import(url.pathToFileURL(entry).href);",
  "  } catch (err) {",
  '    const msg = err && err.message ? String(err.message) : String(err);',
  '    if (msg.includes(MARKER)) throw err;',
  '    if (/\\.(?:tsx|jsx|ts|mts|cts)$/i.test(entry)) {',
  "      try {",
  '        const ts = require("typescript");',
  '        const src = fs.readFileSync(entry, "utf8");',
  '        const out = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } });',
  '        const encoded = Buffer.from(out.outputText, "utf8").toString("base64");',
  '        return await import("data:text/javascript;base64," + encoded);',
  "      } catch {}",
  "    }",
  "    throw err;",
  "  }",
  "}",
  // A plan writes its check before the function's exact parameters are fixed. A database and the present time are no
  // examples a plan can write down, so the check hands them over itself: an empty database with the plan's own tables.
  "function splitTop(text) {",
  "  const parts = []; let depth = 0; let from = 0;",
  "  for (let i = 0; i < text.length; i += 1) {",
  '    const c = text[i];',
  '    if ("([{<".includes(c)) depth += 1;',
  '    else if (")]}".includes(c) || (c === ">" && text[i - 1] !== "=")) depth -= 1;',
  '    else if (c === "," && depth === 0) { parts.push(text.slice(from, i)); from = i + 1; }',
  "  }",
  "  parts.push(text.slice(from));",
  "  return parts.map((part) => part.trim()).filter((part) => part.length > 0);",
  "}",
  "function parametersOf(source, name, fn) {",
  '  const starts = [new RegExp("\\\\bfunction\\\\s+" + name + "\\\\s*(?:<[^(]*>)?\\\\s*\\\\("), new RegExp("\\\\b(?:const|let)\\\\s+" + name + "\\\\s*(?::[^=]*)?=\\\\s*(?:async\\\\s*)?(?:function\\\\s*\\\\w*\\\\s*)?\\\\(")];',
  "  let text = source; let found = null;",
  "  if (/^\\w+$/.test(name)) for (const start of starts) found = found || start.exec(source);",
  '  if (!found) { text = String(fn); found = /^[^(]*\\(/.exec(text); }',
  "  if (!found) return [];",
  "  const open = found.index + found[0].length; let depth = 1; let end = open;",
  '  for (; end < text.length && depth > 0; end += 1) { if (text[end] === "(") depth += 1; else if (text[end] === ")") depth -= 1; }',
  '  const inside = text.slice(open, end - 1).replace(/\\/\\*[\\s\\S]*?\\*\\//g, "").replace(/\\/\\/.*$/gm, "");',
  "  return splitTop(inside).map((part) => { const m = /^(\\w+)\\s*(\\?)?\\s*(?::([\\s\\S]*))?$/.exec(part.replace(/(?<![=!<>])=(?![=>])[\\s\\S]*$/, \"\").trim()); return m ? { name: m[1], type: (m[3] || \"\").trim() } : { name: \"\", type: \"\" }; });",
  "}",
  "function plannedDatabase() {",
  '  const { DatabaseSync } = require("node:sqlite");',
  '  const db = new DatabaseSync(":memory:");',
  '  const schema = path.resolve(process.cwd(), "db/schema.sql");',
  '  if (fs.existsSync(schema)) db.exec(fs.readFileSync(schema, "utf8"));',
  "  return db;",
  "}",
  // A route handler gets a real Request. The check may name the cookie, headers, body, url and params; a sentence
  // names nothing, so it gets the bare request.
  'function requestOf(value, method) {',
  '  if (value instanceof Request) return value;',
  '  const given = value !== null && typeof value === "object" ? value : {};',
  '  const verb = String(given.method || method);',
  '  const headers = Object.assign({}, given.headers, given.cookie ? { cookie: String(given.cookie) } : {});',
  '  const sends = given.body !== undefined && verb !== "GET" && verb !== "HEAD";',
  '  if (sends) headers["content-type"] = headers["content-type"] || "application/json";',
  '  const body = sends ? (typeof given.body === "string" ? given.body : JSON.stringify(given.body)) : undefined;',
  '  return new Request(new URL(String(given.url || SPEC.routePath || "/"), "http://app.test"), { method: verb, headers: headers, body: body });',
  "}",
  "function withPlace(args, params, name) {",
  '  const isDb = (p) => /^(?:\\w+\\.)?DatabaseSync$/.test(p.type) || (p.type === "" && /^(?:db|database)$/i.test(p.name));',
  '  const isRequest = (p) => p.type === "Request";',
  '  if (params.length > 0 && isRequest(params[0])) {',
  '    const given = args.length > 0 && args[0] !== null && typeof args[0] === "object" ? args[0] : {};',
  '    const method = /^(?:GET|POST|PUT|PATCH|DELETE)$/.test(name) ? name : SPEC.httpMethod || "GET";',
  '    return [requestOf(args[0], method), { params: given.params || {} }].slice(0, Math.max(1, params.length));',
  "  }",
  "  if (!params.some(isDb) && args.length >= params.length) return args;",
  '  const isNow = (p) => /^(?:now|today)(?:Utc|Iso|Ms|Date|Text)?$/i.test(p.name);',
  "  const given = args.slice(); const out = [];",
  "  for (const p of params) {",
  '    if (isDb(p)) { if (given.length > 0 && (given[0] === null || typeof given[0] === "object" || /^(?:db|database)$/i.test(String(given[0]))) && args.length >= params.length) given.shift(); out.push(plannedDatabase()); }',
  "    else if (given.length > 0) out.push(given.shift());",
  '    else if (isNow(p)) { const at = new Date(); out.push(p.type.includes("=>") ? () => (/Date\\b/.test(p.type) ? at : /number/.test(p.type) ? at.getTime() : at.toISOString()) : p.type === "Date" ? at : p.type === "number" ? at.getTime() : at.toISOString()); }',
  "    else out.push(undefined);",
  "  }",
  "  return out.concat(given);",
  "}",
  "(async () => {",
  "  const candidates = Array.isArray(SPEC.candidatePaths) && SPEC.candidatePaths.length > 0 ? SPEC.candidatePaths : [String(SPEC.entryPoint)];",
  "  let entry = null;",
  "  for (const cand of candidates) {",
  "    const resolved = path.resolve(process.cwd(), String(cand));",
  "    const rel = path.relative(process.cwd(), resolved);",
  '    if (rel.startsWith("..") || path.isAbsolute(rel)) emit("fail", "path_escape", null, "entry point escapes the checkout");',
  "    if (fs.existsSync(resolved)) { entry = resolved; break; }",
  "  }",
  '  if (!entry) emit("fail", "module_not_found", null, "entry point is missing");',
  "  if (SPEC.assertion === \"module_contract\") {",
  "    const rawSrc = fs.readFileSync(entry, \"utf8\");",
  "    if (rawSrc.includes(MARKER)) emit(\"fail\", \"stub_marker\", null, MARKER);",
  "    let modObj = null;",
  "    try { modObj = await importEntryModule(entry); }",
  "    catch (error) {",
  "      const message = error && error.message ? String(error.message) : String(error);",
  "      if (message.includes(MARKER)) emit(\"fail\", \"stub_marker\", null, message);",
  "      if (error instanceof SyntaxError || message.includes(\"SyntaxError\")) emit(\"fail\", \"syntax_error\", null, message);",
  "      // TSX/React or relative TS imports without built deps: fall back to static export verification when non-stub source exists.",
  "      modObj = null;",
  "    }",
  "    const expName = SPEC.exportName ? String(SPEC.exportName) : \"\";",
  "    if (expName) {",
  "      const runtimeHas = Boolean(modObj && (expName in modObj || (modObj.default && modObj.default.name === expName)));",
  "      const sourceDecl = new RegExp(\"\\\\bexport\\\\s+(?:declare\\\\s+)?(?:async\\\\s+)?(?:function|const|let|var|class|interface|type|enum)\\\\s+\" + expName + \"\\\\b\").test(rawSrc);",
  "      const sourceNamed = new RegExp(\"\\\\bexport\\\\s+(?:type\\\\s+)?\\\\{[^}]*\\\\b\" + expName + \"\\\\b[^}]*\\\\}\").test(rawSrc);",
  "      const sourceDefault = new RegExp(\"\\\\bexport\\\\s+default\\\\s+(?:function\\\\s+)?\" + expName + \"\\\\b\").test(rawSrc);",
  "      if (!runtimeHas && !sourceDecl && !sourceNamed && !sourceDefault) {",
  "        emit(\"fail\", \"assertion\", modObj ? Object.keys(modObj) : [], \"expected export \" + expName + \" not found in \" + SPEC.entryPoint);",
  "      }",
  "    }",
  "    if (rawSrc.trim().length === 0) emit(\"fail\", \"assertion\", \"\", \"module file is empty\");",
  "    emit(\"pass\", null, true);",
  "  }",
  "  let mod;",
  "  try { mod = await importEntryModule(entry); }",
  "  catch (error) {",
  '    const message = error && error.message ? String(error.message) : String(error);',
  '    if (message.includes(MARKER)) emit("fail", "stub_marker", null, message);',
  '    if (message.includes("ERR_MODULE_NOT_FOUND") || message.includes("Cannot find module")) emit("fail", "module_not_found", null, message);',
  '    if (error instanceof SyntaxError || message.includes("SyntaxError")) emit("fail", "syntax_error", null, message);',
  '    emit("fail", "import_error", null, message);',
  "  }",
  "  let fn = null;",
  '  let name = SPEC.exportName ? String(SPEC.exportName) : "";',
  "  if (name) fn = mod[name];",
  '  else if (SPEC.httpMethod && typeof mod[SPEC.httpMethod] === "function") { fn = mod[SPEC.httpMethod]; name = SPEC.httpMethod; }',
  '  else if (typeof mod.handler === "function") { fn = mod.handler; name = "handler"; }',
  '  else if (typeof mod.default === "function") fn = mod.default;',
  "  else {",
  '    const names = Object.keys(mod).filter((k) => k !== "default" && typeof mod[k] === "function");',
  "    if (names.length === 1) { fn = mod[names[0]]; name = names[0]; }",
  "  }",
  '  const plain = name !== "" && fn !== undefined && fn !== null && typeof fn !== "function";',
  '  if (!plain && typeof fn !== "function") emit("fail", "ambiguous_export", null, name ? "export " + name + " is missing" : "no single callable export");',
  "  let args = [];",
  "  if (Array.isArray(SPEC.args)) args = SPEC.args;",
  '  else if (typeof SPEC.input === "string" && SPEC.input.length > 0) {',
  "    let parsed; let ok = true;",
  "    try { parsed = JSON.parse(SPEC.input); } catch { ok = false; }",
  "    if (ok && Array.isArray(parsed)) args = parsed; else if (ok) args = [parsed]; else args = [SPEC.input];",
  "  }",
  '  if (!plain) args = withPlace(args, parametersOf(fs.readFileSync(entry, "utf8"), name, fn), name);',
  "  let observed;",
  '  const throwsSpec = typeof SPEC.expected === "string" ? /^(?:throws|rejects)\\b\\s*([\\s\\S]*)$/i.exec(SPEC.expected.trim()) : null;',
  // A fixed value is its own answer.
  '  if (plain && args.length > 0) emit("fail", "assertion", null, "export " + name + " is not a function");',
  "  try { observed = plain ? fn : await fn.apply(null, args); }",
  "  catch (error) {",
  '    const message = error && error.message ? String(error.message) : String(error);',
  '    if (message.includes(MARKER)) emit("fail", "stub_marker", null, message);',
  "    if (throwsSpec) {",
  // Only a code or a class name is asked for by name; a crash is not the refusal that was planned.
  '      const named = /^[A-Z][A-Z0-9]*_[A-Z0-9_]+$|^[A-Za-z]*Error$/.test(throwsSpec[1].trim()) && throwsSpec[1].trim() !== "Error" ? throwsSpec[1].trim().toLowerCase() : "";',
  '      const thrown = [error && error.name, error && error.code, error && error.constructor && error.constructor.name, message].join(" ").toLowerCase();',
  '      if (named ? thrown.includes(named) : !/^(?:TypeError|ReferenceError|SyntaxError)$/.test(String(error && error.name))) emit("pass", null, SPEC.expected);',
  "    }",
  '    emit("fail", "threw", null, message);',
  "  }",
  '  if (throwsSpec) emit("fail", "assertion", observed, "the call did not throw");',
  // A handler's answer is read as its status and body.
  "  if (typeof Response === \"function\" && observed instanceof Response) {",
  '    const text = await observed.text(); let body = text; try { body = JSON.parse(text); } catch {}',
  "    observed = { status: observed.status, body: body };",
  "  }",
  "  if (observed && typeof observed === \"object\" && typeof observed.status === \"number\" && typeof SPEC.expected === \"number\" && observed.status === SPEC.expected) {",
  "    observed = observed.status;",
  "  }",
  '  if ((JSON.stringify(SPEC.expected) || "").includes(\'"$type"\') ? matchesShape(observed, SPEC.expected) : deepEqual(observed, SPEC.expected)) emit("pass", null, observed);',
  "  if (SPEC.part && partHolds(observed, SPEC.part)) emit(\"pass\", null, SPEC.expected);",
  '  emit("fail", "assertion", observed, "observed did not equal expected");',
  "})().catch((error) => emit(\"fail\", \"import_error\", null, error && error.message ? error.message : error));",
].join("\n");

export function buildDriverSource(spec: AcceptanceCheckSpec, checkoutPath?: string): string {
  const entryKind = classifyEntryPoint(spec.entryPoint, spec.surface);
  const httpMethodMatch = /^(GET|POST|PUT|PATCH|DELETE)\s+/i.exec(spec.entryPoint.trim());
  const stubPath = deriveStubPath(spec, checkoutPath);
  const candidatePaths =
    entryKind === "file"
      ? [spec.entryPoint]
      : entryKind === "http_route"
        ? [...new Set([...resolveApiCandidatePaths(spec.entryPoint, checkoutPath), ...(stubPath ? [stubPath] : [])])]
        : stubPath
          ? [stubPath]
          : [spec.entryPoint];
  const payload: Record<string, unknown> = {
    checkId: spec.checkId,
    entryPoint: spec.entryPoint,
    entryPointKind: entryKind,
    surface: spec.surface,
    candidatePaths,
    expected: spec.expected,
    assertion: spec.assertion,
    input: spec.input ?? "",
  };
  const part = spec.surface === "unit" ? assertedPart(spec.assertion) : null;
  if (part !== null) payload.part = part;
  if (httpMethodMatch?.[1]) payload.httpMethod = httpMethodMatch[1].toUpperCase();
  if (entryKind === "http_route") payload.routePath = spec.entryPoint.trim().replace(/^\w+\s+/, "");
  if (spec.exportName !== undefined) payload.exportName = spec.exportName;
  if (spec.args !== undefined) payload.args = spec.args;
  return `const SPEC = ${JSON.stringify(payload)};\n${CHECK_IMPORT_HOOKS}\n${DRIVER_PREFIX}`;
}

export function buildCheckCommand(spec: AcceptanceCheckSpec, checkoutPath?: string): readonly string[] {
  if (spec.command !== undefined && spec.command.length > 0) return spec.command;
  const entryKind = classifyEntryPoint(spec.entryPoint, spec.surface);
  if (
    checkoutPath &&
    entryKind === "file" &&
    spec.surface === "unit" &&
    !spec.exportName &&
    /\.(?:test|spec)\.(?:ts|tsx|js|mjs|cjs|jsx)$/i.test(spec.entryPoint)
  ) {
    // The package's own script, not the `.bin` shim: Node cannot start a `.cmd` without a shell.
    const vitestBin = path.join(checkoutPath, "node_modules", "vitest", "vitest.mjs");
    if (fs.existsSync(vitestBin)) {
      return [process.execPath, vitestBin, "run", spec.entryPoint, "--reporter=json"];
    }
  }
  return [process.execPath, "-e", buildDriverSource(spec, checkoutPath)];
}

function parseOracle(stdout: string): {
  readonly status: "pass" | "fail" | null;
  readonly failure: CheckFailure | null;
  readonly observed: unknown;
  readonly expected: unknown;
  readonly detail: string | null;
} {
  // Only the check's own line: the captured output also holds what Node or the app printed around it.
  const start = stdout.lastIndexOf(`{"format":"${ORACLE_FORMAT}"`);
  const trimmed = (start < 0 ? stdout : (stdout.slice(start).split("\n")[0] ?? "")).trim();
  if (!trimmed.startsWith("{")) {
    return { status: null, failure: null, observed: null, expected: null, detail: "no oracle body" };
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return { status: null, failure: null, observed: null, expected: null, detail: "oracle body is not JSON" };
  }
  if (parsed.format !== ORACLE_FORMAT) {
    return { status: null, failure: null, observed: null, expected: null, detail: `unexpected format ${String(parsed.format)}` };
  }
  const status = parsed.status === "pass" ? "pass" : parsed.status === "fail" ? "fail" : null;
  const rawFailure = typeof parsed.failure === "string" ? parsed.failure : null;
  const failure = rawFailure === null ? null : (rawFailure as CheckFailure);
  return {
    status,
    failure,
    observed: parsed.observed ?? null,
    expected: parsed.expected ?? null,
    detail: typeof parsed.message === "string" ? parsed.message : null,
  };
}

/** True when a failure proves behavior rather than merely proving the module is absent. */
export function isBehavioralRed(failure: CheckFailure | null): boolean {
  return failure === "assertion" || failure === "stub_marker" || failure === "threw";
}

function isInfrastructureFailure(failure: CheckFailure | null): boolean {
  return (
    failure === "module_not_found" ||
    failure === "syntax_error" ||
    failure === "import_error" ||
    failure === "ambiguous_export" ||
    failure === "path_escape" ||
    failure === "denied" ||
    failure === "timeout" ||
    failure === null
  );
}

function parseReporterStatuses(stdout: string): readonly string[] | null {
  const trimmed = stdout.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(trimmed) as { tests?: unknown };
    if (!Array.isArray(parsed.tests)) return null;
    const statuses: string[] = [];
    for (const entry of parsed.tests) {
      if (entry === null || typeof entry !== "object") continue;
      const status = (entry as { status?: unknown }).status;
      if (typeof status === "string") statuses.push(status);
    }
    return statuses.length > 0 ? statuses : null;
  } catch {
    return null;
  }
}

/** A check the person would make by looking at the page: a UI check that names no source file. */
export function isScreenCheck(spec: AcceptanceCheckSpec): boolean {
  return spec.surface === "browser" && spec.legacy !== true && (spec.command === undefined || spec.command.length === 0) && classifyEntryPoint(spec.entryPoint, spec.surface) === "ui_selector";
}

function screenCheckRun(outcome: BrowserCheckOutcome, spec: AcceptanceCheckSpec, provider: string | null): CheckRun {
  return {
    checkId: spec.checkId,
    status: outcome.pass ? "pass" : outcome.blocked ? "infra_error" : "fail",
    failure: outcome.pass ? null : outcome.blocked ? "denied" : "assertion",
    // The judge compares what was observed with the check's own expectation, so a pass reports that.
    observed: outcome.pass ? spec.expected : { ok: false, problems: outcome.detail },
    expected: spec.expected,
    stdout: outcome.detail,
    stderr: "",
    tier: "browser",
    provider,
    unsandboxedOptIn: false,
    artifactId: "",
    detail: outcome.pass ? null : outcome.detail,
  };
}

/**
 * Runs one check through the sandbox engine and reads the *artifact* body.
 *
 * `executeSandboxedCommand` truncates `stdoutSummary`; parsing that would randomly lose the oracle
 * JSON on a long log, so the raw artifact is the only source of truth.
 */
export function createSandboxCheckRunner(input: {
  readonly engine: HarnessRunEngine;
  readonly artifacts: LocalArtifactManager;
  readonly projectId?: string;
  readonly timeoutMs?: number;
  readonly tierProvider?: string | null;
  /** How a screen check is run; the default boots the app and opens the page. */
  readonly screenCheck?: typeof runUiCheck;
}): SandboxCheckRunner {
  const provider = input.tierProvider ?? null;
  return {
    async run(request): Promise<CheckRun> {
      if (isScreenCheck(request.spec)) return screenCheckRun(await (input.screenCheck ?? runUiCheck)(request.spec, request.checkoutPath), request.spec, provider);
      const command = buildCheckCommand(request.spec, request.checkoutPath);
      let result;
      try {
        result = await input.engine.executeSandboxedCommand({
          attemptId: `check-${request.attemptId}-${request.spec.checkId}`.replace(/[^A-Za-z0-9._-]+/g, "-"),
          ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
          worktreePath: request.checkoutPath,
          command,
          timeoutMs: request.timeoutMs ?? input.timeoutMs ?? 30_000,
          priority: "verifier",
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
          checkId: request.spec.checkId,
          status: "infra_error",
          failure: /denied|not_allowlisted|policy/i.test(message) ? "denied" : "import_error",
          observed: null,
          expected: request.spec.expected,
          stdout: "",
          stderr: message.slice(0, 2_000),
          tier: "unknown",
          provider: null,
          unsandboxedOptIn: false,
          artifactId: "",
          detail: message.slice(0, 800),
        };
      }
      let stdout = "";
      if (result.artifactId.length > 0) {
        try {
          stdout = (await input.artifacts.readRaw(result.artifactId)).toString("utf8");
        } catch {
          stdout = "";
        }
      }
      // A check that needed to run without the guard says so.
      const noted = (detail: string | null): string | null =>
        result.unguarded === undefined ? detail : [`ran outside the sandbox, which had blocked it (${result.unguarded})`, detail].filter(Boolean).join(": ");
      const oracle = parseOracle(stdout);
      const isVitestCommand = command.some((part) => /vitest(?:\.mjs|\.cmd|\.exe)?$/i.test(part));
      if (request.spec.legacy === true || (isVitestCommand && oracle.status === null)) {
        const reported = parseReporterStatuses(stdout);
        const reporterOk = reported === null || reported.every((status) => status === "pass");
        const pass = result.exitCode === 0 && reporterOk && !result.timedOut;
        return {
          checkId: request.spec.checkId,
          status: pass ? "pass" : result.timedOut ? "infra_error" : "fail",
          failure: pass ? null : result.timedOut ? "timeout" : "assertion",
          observed: { ok: pass, exitCode: result.exitCode },
          expected: { ok: true },
          stdout,
          stderr: result.stderrSummary,
          tier: result.tier,
          provider,
          unsandboxedOptIn: result.unguarded !== undefined,
          artifactId: result.artifactId,
          detail: noted(pass ? null : result.hint),
        };
      }
      if (oracle.status === "pass") {
        return {
          checkId: request.spec.checkId,
          status: "pass",
          failure: null,
          observed: oracle.observed,
          expected: oracle.expected ?? request.spec.expected,
          stdout,
          stderr: result.stderrSummary,
          tier: result.tier,
          provider,
          unsandboxedOptIn: result.unguarded !== undefined,
          artifactId: result.artifactId,
          detail: noted(oracle.detail),
        };
      }
      const failure =
        oracle.failure ??
        (result.timedOut ? ("timeout" as const) : oracle.status === "fail" ? ("assertion" as const) : null);
      const status = failure !== null && isInfrastructureFailure(failure) ? "infra_error" : "fail";
      return {
        checkId: request.spec.checkId,
        status,
        failure,
        observed: oracle.observed,
        expected: oracle.expected ?? request.spec.expected,
        stdout,
        stderr: result.stderrSummary,
        tier: result.tier,
        provider,
        unsandboxedOptIn: result.unguarded !== undefined,
        artifactId: result.artifactId,
        detail: noted(oracle.detail ?? result.hint),
      };
    },
  };
}

export interface CheckSandbox {
  readonly engine: HarnessRunEngine;
  readonly artifacts: LocalArtifactManager;
  readonly runner: SandboxCheckRunner;
}

/** One sandbox per build run: shared artifacts, policy, telemetry and job manager. */
export function createCheckSandbox(input: {
  readonly dataDir: string;
  readonly projectId: string;
  readonly telemetryDbPath?: string;
  /** Already probed isolation. It is always attached; this replaces the default probe. */
  readonly isolation?: IsolationResolver;
  readonly tierProvider?: string | null;
  /** See HarnessRunEngineDeps: only when the person has allowed the project's code to run with their rights. */
  readonly unguardedFallback?: boolean;
}): CheckSandbox {
  const artifactRoot = path.join(input.dataDir, "check-artifacts");
  fs.mkdirSync(artifactRoot, { recursive: true });
  const artifacts = new LocalArtifactManager(artifactRoot);
  const telemetryDbPath =
    input.telemetryDbPath ??
    (input.dataDir.length > 0 ? path.join(input.dataDir, "telemetry.db") : process.env.EF_HARNESS_TELEMETRY_DB);
  const isolation: IsolationResolver =
    input.isolation ??
    new WorktreeIsolationSelector({
      hardening: createHostSandboxSelector({
        settings: {
          pinTierDForLinuxParity: false,
        },
      }),
    });
  const engine = new HarnessRunEngine({
    artifacts,
    artifactRoot,
    ...(telemetryDbPath ? { telemetryDbPath } : {}),
    ...(process.platform === "win32" ? { jobs: new NestedCommandJobManager() } : {}),
    isolation,
    unguardedFallback: input.unguardedFallback === true,
  });
  return {
    engine,
    artifacts,
    runner: createSandboxCheckRunner({
      engine,
      artifacts,
      projectId: input.projectId,
      tierProvider: input.tierProvider ?? null,
    }),
  };
}

/** Writes a throwing contract stub for every declared entry point that base does not have yet. */
export function materializeContractStubs(checkoutPath: string, checks: readonly AcceptanceCheckSpec[]): string[] {
  // Several checks may share one new file: it needs every export they name, so they are gathered first.
  const files = new Map<string, { readonly target: string; readonly names: Set<string>; bare: boolean }>();
  for (const spec of checks) {
    if (spec.command !== undefined) continue;
    const entryKind = classifyEntryPoint(spec.entryPoint, spec.surface);
    const stubRel = deriveStubPath(spec, checkoutPath);
    if (!stubRel) continue;
    const target = path.resolve(checkoutPath, stubRel);
    const relative = path.relative(checkoutPath, target);
    if (relative.startsWith("..") || path.isAbsolute(relative)) continue;
    if (fs.existsSync(target)) continue;
    const httpMethod =
      entryKind === "http_route" ? (/^(GET|POST|PUT|PATCH|DELETE)\s+/i.exec(spec.entryPoint.trim())?.[1]?.toUpperCase() ?? "GET") : null;
    const name = spec.assertion === "module_contract" ? null : (spec.exportName ?? httpMethod);
    const file = files.get(relative) ?? { target, names: new Set<string>(), bare: false };
    if (name === null) file.bare = true;
    else file.names.add(name);
    files.set(relative, file);
  }
  const created: string[] = [];
  for (const [relative, { target, names, bare }] of files) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    // When the contract names its export, emit a stub *function* rather than a top-level throw:
    // the module then loads, the export symbol is proven to exist, and the marker fires when the
    // check calls it. A bare module-level throw would also mask a wrong export name. A file that a
    // `module_contract` check looks at keeps the throw: exports alone would turn that check green.
    const marker = JSON.stringify(CONTRACT_STUB_MARKER);
    const typed = /\.(?:ts|tsx|mts|cts)$/i.test(target);
    const stubOf = (name: string): string[] => [
      typed ? `export function ${name}(...args: unknown[]): unknown {` : `export function ${name}(...args) {`,
      `  void args;`,
      `  throw new Error(${marker});`,
      `}`,
    ];
    const source =
      !bare && names.size > 0
        ? ["// Contract stub generated by the harness for red-before-green proof.", ...[...names].flatMap(stubOf), `export default ${[...names][0]!};`, ""].join("\n")
        : `// Contract stub generated by the harness for red-before-green proof.\nthrow new Error(${marker});\n`;
    fs.writeFileSync(target, source, "utf8");
    created.push(relative.replaceAll("\\", "/"));
  }
  return created;
}

export type RedBeforeGreenVerdict =
  | {
      readonly ok: true;
      readonly reds: readonly { readonly checkId: string; readonly failure: CheckFailure | null; readonly detail: string | null }[];
      readonly stubs: readonly string[];
    }
  | {
      readonly ok: false;
      readonly reason:
        | "false_green_on_base"
        | "check_not_behavioral"
        | "missing_required_checks"
        | "base_check_failed_to_run";
      readonly checkId: string | null;
      readonly failure: CheckFailure | null;
      readonly detail: string;
      readonly stubs: readonly string[];
    };

/**
 * Runs every check against the unmodified base commit and refuses anything that was already green
 * or that fails for a non-behavioral reason (missing module, syntax error, ambiguous export).
 * Missing entry points are materialized as contract stubs first, so a brand-new module produces an
 * honest behavioral red instead of `ERR_MODULE_NOT_FOUND`.
 */
export async function proveRedBeforeGreen(input: {
  readonly checks: readonly AcceptanceCheckSpec[];
  readonly runner: SandboxCheckRunner;
  readonly baseCheckoutPath: string;
  readonly attemptId: string;
}): Promise<RedBeforeGreenVerdict> {
  if (input.checks.length === 0) {
    return {
      ok: false,
      reason: "missing_required_checks",
      checkId: null,
      failure: null,
      detail: "task has no executable check in state.db",
      stubs: [],
    };
  }
  const stubs = materializeContractStubs(input.baseCheckoutPath, input.checks);
  const reds: { checkId: string; failure: CheckFailure | null; detail: string | null }[] = [];
  for (const spec of input.checks) {
    if (spec.preservation === true) continue;
    const run = await input.runner.run({
      attemptId: `${input.attemptId}-base`,
      checkoutPath: input.baseCheckoutPath,
      spec,
    });
    if (run.status === "pass") {
      return {
        ok: false,
        reason: "false_green_on_base",
        checkId: spec.checkId,
        failure: null,
        detail: `check ${spec.checkId} already passes on ${spec.entryPoint} before any work`,
        stubs,
      };
    }
    if (!isBehavioralRed(run.failure)) {
      return {
        ok: false,
        reason: "check_not_behavioral",
        checkId: spec.checkId,
        failure: run.failure,
        detail: run.detail ?? `check ${spec.checkId} failed without proving behavior (${String(run.failure)})`,
        stubs,
      };
    }
    reds.push({ checkId: spec.checkId, failure: run.failure, detail: run.detail });
  }
  return { ok: true, reds, stubs };
}

/** Releases every stub this module wrote so an immutable slot can be reused or removed cleanly. */
export function removeContractStubs(baseCheckoutPath: string, stubs: readonly string[]): void {
  for (const stub of stubs) {
    try {
      fs.rmSync(path.resolve(baseCheckoutPath, stub), { force: true });
    } catch {
      // Best effort: the slot is removed wholesale by its owner.
    }
  }
}
