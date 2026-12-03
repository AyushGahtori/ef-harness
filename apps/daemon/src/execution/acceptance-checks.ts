import fs from "node:fs";
import path from "node:path";
import type { ProjectStateDb, SqlValue } from "@ef-harness/db";
import { FeaturePlanDatabase, HiddenCheckPoolStore } from "@ef-harness/planner";
import {
  HarnessRunEngine,
  LocalArtifactManager,
  NestedCommandJobManager,
  WindowsJobManager,
  createHostSandboxSelector,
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
  /** True only when the project opted into unsandboxed runs and no A/B/D tier was available. */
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

export type EntryPointKind = "file" | "http_route" | "ui_selector";

export function classifyEntryPoint(entryPoint: string, surface: CheckSurface): EntryPointKind {
  const trimmed = entryPoint.trim();
  if (/^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\//i.test(trimmed) || /^\/api(?:\/|$)/i.test(trimmed)) {
    return "http_route";
  }
  if (/^(?:role=|text=|css=|xpath=|data-testid=|#|\.)/i.test(trimmed) || (surface === "browser" && !/\.[a-z]{1,4}$/i.test(trimmed))) {
    return "ui_selector";
  }
  return "file";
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
  return `src/__checks__/${safePathToken(spec.checkId)}.ts`;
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
      entryPoint: held.entryPoint,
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
}): AcceptancePlan {
  const skipped: string[] = [];
  const raw: RawCheck[] = [
    ...visibleRawChecks(input.stateDb, input.featureId, input.requirementIds),
    ...sealedRawChecks(input.featureId, input.requirementIds, input.stateDb),
  ];
  const seen = new Set<string>();
  const checks: AcceptanceCheckSpec[] = [];
  for (const entry of raw) {
    if (seen.has(entry.checkId)) continue;
    seen.add(entry.checkId);
    checks.push(specFromRaw(entry, input.fallbackRequirementId ?? `req-${input.taskId}`));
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
  '  if (typeof fn !== "function") emit("fail", "ambiguous_export", null, name ? "export " + name + " is not a function" : "no single callable export");',
  "  let args = [];",
  "  if (Array.isArray(SPEC.args)) args = SPEC.args;",
  '  else if (typeof SPEC.input === "string" && SPEC.input.length > 0) {',
  "    let parsed; let ok = true;",
  "    try { parsed = JSON.parse(SPEC.input); } catch { ok = false; }",
  "    if (ok && Array.isArray(parsed)) args = parsed; else if (ok) args = [parsed]; else args = [SPEC.input];",
  "  }",
  "  let observed;",
  "  try { observed = await fn.apply(null, args); }",
  "  catch (error) {",
  '    const message = error && error.message ? String(error.message) : String(error);',
  '    if (message.includes(MARKER)) emit("fail", "stub_marker", null, message);',
  '    emit("fail", "threw", null, message);',
  "  }",
  "  if (observed && typeof observed === \"object\" && typeof observed.status === \"number\" && typeof SPEC.expected === \"number\" && observed.status === SPEC.expected) {",
  "    observed = observed.status;",
  "  }",
  "  if (deepEqual(observed, SPEC.expected)) emit(\"pass\", null, observed);",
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
    input: spec.input ?? "",
  };
  if (httpMethodMatch?.[1]) payload.httpMethod = httpMethodMatch[1].toUpperCase();
  if (spec.exportName !== undefined) payload.exportName = spec.exportName;
  if (spec.args !== undefined) payload.args = spec.args;
  return `const SPEC = ${JSON.stringify(payload)};\n${DRIVER_PREFIX}`;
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
    const vitestBin = path.join(
      checkoutPath,
      "node_modules",
      ".bin",
      process.platform === "win32" ? "vitest.cmd" : "vitest",
    );
    if (fs.existsSync(vitestBin)) {
      return [vitestBin, "run", spec.entryPoint, "--reporter=json"];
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
  const trimmed = stdout.trim();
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
  readonly unsandboxedOptIn?: boolean;
}): SandboxCheckRunner {
  const provider = input.tierProvider ?? null;
  const unsandboxedOptIn = input.unsandboxedOptIn === true;
  return {
    async run(request): Promise<CheckRun> {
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
      const oracle = parseOracle(stdout);
      const isVitestCommand = command.some((part) => /vitest(?:\.cmd|\.exe)?$/i.test(part));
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
          provider: result.tier === "UNSANDBOXED" ? null : provider,
          unsandboxedOptIn: result.tier === "UNSANDBOXED" && unsandboxedOptIn,
          artifactId: result.artifactId,
          detail: pass ? null : result.hint,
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
          provider: result.tier === "UNSANDBOXED" ? null : provider,
          unsandboxedOptIn: result.tier === "UNSANDBOXED" && unsandboxedOptIn,
          artifactId: result.artifactId,
          detail: oracle.detail,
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
        provider: result.tier === "UNSANDBOXED" ? null : provider,
        unsandboxedOptIn: result.tier === "UNSANDBOXED" && unsandboxedOptIn,
        artifactId: result.artifactId,
        detail: oracle.detail ?? result.hint,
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
  readonly stateDbPath?: string;
  /** Already probed selector. Isolation is always attached; this replaces the default probe. */
  readonly isolation?: ReturnType<typeof createHostSandboxSelector>;
  /** Explicit project opt-in. Ignored when `isolation` is already configured. */
  readonly runUnsandboxed?: boolean;
  readonly tierProvider?: string | null;
  readonly unsandboxedOptIn?: boolean;
}): CheckSandbox {
  const artifactRoot = path.join(input.dataDir, "check-artifacts");
  fs.mkdirSync(artifactRoot, { recursive: true });
  const artifacts = new LocalArtifactManager(artifactRoot);
  const telemetryDbPath =
    input.telemetryDbPath ??
    (input.dataDir.length > 0 ? path.join(input.dataDir, "telemetry.db") : process.env.EF_HARNESS_TELEMETRY_DB);
  const isolation =
    input.isolation ??
    createHostSandboxSelector({
      settings: {
        runUnsandboxed: input.runUnsandboxed === true,
        pinTierDForLinuxParity: false,
      },
    });
  const engine = new HarnessRunEngine({
    artifacts,
    artifactRoot,
    ...(telemetryDbPath ? { telemetryDbPath } : {}),
    ...(process.platform === "win32" ? { jobs: new NestedCommandJobManager() } : {}),
    isolation,
    ...(process.platform === "win32" && input.stateDbPath
      ? { osJobs: new WindowsJobManager({ stateDbPath: input.stateDbPath }) }
      : {}),
  });
  return {
    engine,
    artifacts,
    runner: createSandboxCheckRunner({
      engine,
      artifacts,
      projectId: input.projectId,
      tierProvider: input.tierProvider ?? null,
      unsandboxedOptIn: input.unsandboxedOptIn === true,
    }),
  };
}

/** Writes a throwing contract stub for every declared entry point that base does not have yet. */
export function materializeContractStubs(checkoutPath: string, checks: readonly AcceptanceCheckSpec[]): string[] {
  const created: string[] = [];
  for (const spec of checks) {
    if (spec.command !== undefined) continue;
    const entryKind = classifyEntryPoint(spec.entryPoint, spec.surface);
    const stubRel = deriveStubPath(spec, checkoutPath);
    if (!stubRel) continue;
    const target = path.resolve(checkoutPath, stubRel);
    const relative = path.relative(checkoutPath, target);
    if (relative.startsWith("..") || path.isAbsolute(relative)) continue;
    if (fs.existsSync(target)) continue;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    // When the contract names its export, emit a stub *function* rather than a top-level throw:
    // the module then loads, the export symbol is proven to exist, and the marker fires when the
    // check calls it. A bare module-level throw would also mask a wrong export name.
    const marker = JSON.stringify(CONTRACT_STUB_MARKER);
    const httpMethod =
      entryKind === "http_route" ? (/^(GET|POST|PUT|PATCH|DELETE)\s+/i.exec(spec.entryPoint.trim())?.[1]?.toUpperCase() ?? "GET") : null;
    const stubExport = spec.exportName ?? httpMethod;
    const source =
      stubExport !== null
        ? [
            `// Contract stub generated by the harness for red-before-green proof.`,
            `export function ${stubExport}(...args: unknown[]): unknown {`,
            `  void args;`,
            `  throw new Error(${marker});`,
            `}`,
            `export default ${stubExport};`,
            ``,
          ].join("\n")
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
