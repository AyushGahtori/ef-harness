import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * Stage 0, reform 3: a worker never edits a shared barrel, a package manifest or a central
 * registry. It writes `.harness/exports/<taskId>.json` instead, and the integrator rebuilds the
 * shared files from every sidecar without a model call.
 */
export const SIDECAR_SCHEMA_VERSION = "ef-sidecar@1" as const;
export const SIDECAR_DIR = ".harness/exports" as const;

export type SidecarDependencyScope = "dependencies" | "devDependencies";

export interface SidecarBarrelExport {
  /** Relative to `<packageRoot>/src`, written with the `.js` suffix the barrel imports. */
  readonly fromFile: string;
  readonly symbols: readonly string[];
  readonly typeOnlySymbols?: readonly string[];
}

export interface SidecarDependencyRequest {
  readonly name: string;
  readonly requestedRange: string;
  readonly scope: SidecarDependencyScope;
}

export interface SidecarRegistration {
  readonly registryId: string;
  readonly key: string;
  readonly importFile: string;
  readonly handlerSymbol: string;
}

export interface TaskExportSidecar {
  readonly schemaVersion: typeof SIDECAR_SCHEMA_VERSION;
  readonly taskId: string;
  /** Repository-relative package directory, `.` for a single-package repository. */
  readonly packageRoot: string;
  readonly barrelExports: readonly SidecarBarrelExport[];
  readonly dependencyRequests: readonly SidecarDependencyRequest[];
  readonly routeOrRpcRegistrations: readonly SidecarRegistration[];
  readonly runtimeAssetGlobs: readonly string[];
}

export class SidecarValidationError extends Error {
  readonly issues: readonly string[];

  constructor(source: string, issues: readonly string[]) {
    super(`${source}: ${issues.join("; ")}`);
    this.name = "SidecarValidationError";
    this.issues = issues;
  }
}

export interface LoadedSidecar {
  /** Repository-relative path of the sidecar file. */
  readonly path: string;
  readonly sidecar: TaskExportSidecar;
}

const TOP_KEYS = new Set([
  "schemaVersion",
  "taskId",
  "packageRoot",
  "barrelExports",
  "dependencyRequests",
  "routeOrRpcRegistrations",
  "runtimeAssetGlobs",
]);
const EXPORT_KEYS = new Set(["fromFile", "symbols", "typeOnlySymbols"]);
const DEP_KEYS = new Set(["name", "requestedRange", "scope"]);
const REG_KEYS = new Set(["registryId", "key", "importFile", "handlerSymbol"]);
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;
const TASK_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const REGISTRY_ID = /^[a-z][a-z0-9_]{0,63}$/;

/** Parses one sidecar with closed keys. Every problem is reported, not only the first. */
export function parseTaskExportSidecar(raw: unknown, source = "sidecar"): TaskExportSidecar {
  const issues: string[] = [];
  if (!isRecord(raw)) throw new SidecarValidationError(source, ["must be a JSON object"]);
  for (const key of Object.keys(raw)) {
    if (!TOP_KEYS.has(key)) issues.push(`unknown key ${key}`);
  }
  if (raw.schemaVersion !== SIDECAR_SCHEMA_VERSION) issues.push(`schemaVersion must be ${SIDECAR_SCHEMA_VERSION}`);
  const taskId = typeof raw.taskId === "string" ? raw.taskId : "";
  if (!TASK_ID.test(taskId)) issues.push("taskId must be 1-80 letters, digits, dot, dash or underscore");
  const packageRoot = typeof raw.packageRoot === "string" ? raw.packageRoot : "";
  if (!isSafeRelative(packageRoot, true)) issues.push("packageRoot must be a repository-relative path without ..");

  const barrelExports: SidecarBarrelExport[] = [];
  for (const [index, item] of arrayOf(raw.barrelExports, "barrelExports", issues).entries()) {
    const at = `barrelExports[${index}]`;
    if (!isRecord(item)) {
      issues.push(`${at} must be an object`);
      continue;
    }
    unknownKeys(item, EXPORT_KEYS, at, issues);
    const fromFile = typeof item.fromFile === "string" ? item.fromFile : "";
    if (!fromFile.startsWith("./") || !isSafeRelative(fromFile.slice(2), false) || !/\.(?:js|mjs|cjs)$/.test(fromFile)) {
      issues.push(`${at}.fromFile must look like ./dir/file.js`);
    }
    const symbols = identifiers(item.symbols, `${at}.symbols`, issues);
    const typeOnly = item.typeOnlySymbols === undefined ? undefined : identifiers(item.typeOnlySymbols, `${at}.typeOnlySymbols`, issues);
    if (symbols.length === 0 && (typeOnly?.length ?? 0) === 0) issues.push(`${at} exports nothing`);
    barrelExports.push(typeOnly === undefined ? { fromFile, symbols } : { fromFile, symbols, typeOnlySymbols: typeOnly });
  }

  const dependencyRequests: SidecarDependencyRequest[] = [];
  for (const [index, item] of arrayOf(raw.dependencyRequests, "dependencyRequests", issues).entries()) {
    const at = `dependencyRequests[${index}]`;
    if (!isRecord(item)) {
      issues.push(`${at} must be an object`);
      continue;
    }
    unknownKeys(item, DEP_KEYS, at, issues);
    const name = typeof item.name === "string" ? item.name : "";
    const requestedRange = typeof item.requestedRange === "string" ? item.requestedRange.trim() : "";
    const scope = item.scope;
    if (!PACKAGE_NAME.test(name)) issues.push(`${at}.name is not a package name`);
    if (requestedRange.length === 0 || /\s{2,}|[\r\n]/.test(requestedRange)) issues.push(`${at}.requestedRange is empty or malformed`);
    if (scope !== "dependencies" && scope !== "devDependencies") issues.push(`${at}.scope must be dependencies or devDependencies`);
    dependencyRequests.push({ name, requestedRange, scope: scope === "devDependencies" ? "devDependencies" : "dependencies" });
  }

  const routeOrRpcRegistrations: SidecarRegistration[] = [];
  for (const [index, item] of arrayOf(raw.routeOrRpcRegistrations, "routeOrRpcRegistrations", issues).entries()) {
    const at = `routeOrRpcRegistrations[${index}]`;
    if (!isRecord(item)) {
      issues.push(`${at} must be an object`);
      continue;
    }
    unknownKeys(item, REG_KEYS, at, issues);
    const registryId = typeof item.registryId === "string" ? item.registryId : "";
    const key = typeof item.key === "string" ? item.key.trim() : "";
    const importFile = typeof item.importFile === "string" ? item.importFile : "";
    const handlerSymbol = typeof item.handlerSymbol === "string" ? item.handlerSymbol : "";
    if (!REGISTRY_ID.test(registryId)) issues.push(`${at}.registryId must be lower_snake_case`);
    if (key.length === 0) issues.push(`${at}.key is empty`);
    if (importFile.length === 0 || importFile.includes("..")) issues.push(`${at}.importFile is empty or climbs out`);
    if (!IDENTIFIER.test(handlerSymbol)) issues.push(`${at}.handlerSymbol is not an identifier`);
    routeOrRpcRegistrations.push({ registryId, key, importFile, handlerSymbol });
  }

  const runtimeAssetGlobs: string[] = [];
  for (const [index, item] of arrayOf(raw.runtimeAssetGlobs, "runtimeAssetGlobs", issues).entries()) {
    if (typeof item !== "string" || !isSafeRelative(item, false)) {
      issues.push(`runtimeAssetGlobs[${index}] must be a relative glob without ..`);
      continue;
    }
    runtimeAssetGlobs.push(item);
  }

  if (issues.length > 0) throw new SidecarValidationError(source, issues);
  return {
    schemaVersion: SIDECAR_SCHEMA_VERSION,
    taskId,
    packageRoot: normalizeRoot(packageRoot),
    barrelExports,
    dependencyRequests,
    routeOrRpcRegistrations,
    runtimeAssetGlobs,
  };
}

/**
 * Reads every `.harness/exports/*.json` under `root`, sorted by file name so the result never
 * depends on directory order. A malformed sidecar throws; it is a worker defect, not a skip.
 */
export function readTaskExportSidecars(root: string): LoadedSidecar[] {
  const dir = path.join(root, ...SIDECAR_DIR.split("/"));
  if (!existsSync(dir)) return [];
  const names = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => entry.name)
    .sort();
  const loaded: LoadedSidecar[] = [];
  for (const name of names) {
    const rel = `${SIDECAR_DIR}/${name}`;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(path.join(dir, name), "utf8")) as unknown;
    } catch (error) {
      throw new SidecarValidationError(rel, [`is not valid JSON: ${error instanceof Error ? error.message : String(error)}`]);
    }
    loaded.push({ path: rel, sidecar: parseTaskExportSidecar(parsed, rel) });
  }
  return loaded;
}

export function sidecarPathFor(taskId: string): string {
  return `${SIDECAR_DIR}/${taskId}.json`;
}

function normalizeRoot(value: string): string {
  const cleaned = value.replaceAll("\\", "/").replace(/^\.\/+/, "").replace(/\/+$/, "");
  return cleaned.length === 0 ? "." : cleaned;
}

function isSafeRelative(value: string, allowDot: boolean): boolean {
  const normalized = value.replaceAll("\\", "/");
  if (allowDot && (normalized === "." || normalized === "./")) return true;
  if (normalized.length === 0 || normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) return false;
  return !normalized.split("/").some((segment) => segment === "..");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function arrayOf(value: unknown, label: string, issues: string[]): readonly unknown[] {
  if (!Array.isArray(value)) {
    issues.push(`${label} must be an array`);
    return [];
  }
  return value;
}

function unknownKeys(item: Record<string, unknown>, allowed: ReadonlySet<string>, at: string, issues: string[]): void {
  for (const key of Object.keys(item)) {
    if (!allowed.has(key)) issues.push(`${at} has unknown key ${key}`);
  }
}

function identifiers(value: unknown, label: string, issues: string[]): string[] {
  if (!Array.isArray(value)) {
    issues.push(`${label} must be an array`);
    return [];
  }
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !IDENTIFIER.test(item)) {
      issues.push(`${label} has a non-identifier ${JSON.stringify(item)}`);
      continue;
    }
    out.push(item);
  }
  return out;
}
