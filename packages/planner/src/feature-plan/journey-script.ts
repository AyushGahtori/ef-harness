import type { PlannedCheck } from "./types.js";

const MODULE_FILE = /\.(?:ts|mts|cts|js|mjs|cjs)$/;
const API_ENTRY = /^(GET|POST|PUT|PATCH|DELETE)\s+(\/\S*)$/i;
const ROLE_ENTRY = /^role=([a-z]+)(?:\[name=([^\]]+)\])?$/i;
/** `/path role=...`: a page path followed by a Playwright selector. */
const PAGE_ROLE_ENTRY = /^(\/\S*)\s+(role=[a-z]+(?:\[name=[^\]]+\])?)$/i;

/** `path/file.ts#export` names a module export. Other entry points stay intact. */
export function splitModuleExport(
  entryPoint: string,
  exportName: string | null,
): { readonly entryPoint: string; readonly exportName: string | null } {
  const hash = entryPoint.lastIndexOf("#");
  if (hash <= 0) return { entryPoint, exportName };
  const file = entryPoint.slice(0, hash);
  const named = entryPoint.slice(hash + 1);
  if (!MODULE_FILE.test(file) || named.length === 0) return { entryPoint, exportName };
  return { entryPoint: file, exportName: exportName ?? named };
}

/**
 * How a journey runs. `module`: import the export and compare. `api`: `METHOD /path` against APP_BASE_URL.
 * `page`: `/path` or `role=...` in a real browser (Playwright, from the project). Anything else cannot run.
 */
export type JourneyEntry =
  | { readonly kind: "module"; readonly file: string; readonly exportName: string | null }
  | { readonly kind: "api"; readonly method: string; readonly path: string }
  | { readonly kind: "page"; readonly path: string | null; readonly role: string | null; readonly name: string | null }
  | { readonly kind: "unsupported"; readonly entryPoint: string };

export function classifyJourneyEntry(entryPoint: string, exportName: string | null): JourneyEntry {
  const split = splitModuleExport(entryPoint, exportName);
  if (MODULE_FILE.test(split.entryPoint)) {
    return { kind: "module", file: split.entryPoint, exportName: split.exportName };
  }
  const api = API_ENTRY.exec(entryPoint.trim());
  if (api) return { kind: "api", method: (api[1] ?? "GET").toUpperCase(), path: api[2] ?? "/" };
  const role = ROLE_ENTRY.exec(entryPoint.trim());
  if (role) return { kind: "page", path: null, role: role[1] ?? null, name: role[2] ?? null };
  const pageRole = PAGE_ROLE_ENTRY.exec(entryPoint.trim());
  if (pageRole) {
    const selector = ROLE_ENTRY.exec(pageRole[2] ?? "");
    if (selector) return { kind: "page", path: pageRole[1] ?? "/", role: selector[1] ?? null, name: selector[2] ?? null };
  }
  if (entryPoint.trim().startsWith("/")) return { kind: "page", path: entryPoint.trim(), role: null, name: null };
  return { kind: "unsupported", entryPoint };
}

const BARE_IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

/** A task as far as export resolution needs it: the files it owns and the names it exports. */
export interface ExportingTask {
  readonly files?: readonly string[];
  readonly writeScope?: readonly string[];
  readonly exports?: readonly string[];
}

/** The module file a task owns: its first file or write-scope entry that is a module path with no glob. */
export function taskModuleFile(task: ExportingTask): string | undefined {
  return [...(task.files ?? []), ...(task.writeScope ?? [])].find((entry) => MODULE_FILE.test(entry) && !entry.includes("*"));
}

/** Export name to module file, from the tasks that export it. When two tasks export one name, the first wins. */
export function exportModules(tasks: readonly ExportingTask[]): Map<string, string> {
  const modules = new Map<string, string>();
  for (const task of tasks) {
    const file = taskModuleFile(task);
    if (file === undefined) continue;
    for (const name of task.exports ?? []) if (!modules.has(name)) modules.set(name, file);
  }
  return modules;
}

/**
 * A bare identifier entry point that some task exports becomes a module entry: the exporting task's module file and
 * the export name. Anything else (an unknown name, a path, a `METHOD /path`) is returned unchanged, so it stays a
 * G5 failure or an unsupported journey.
 */
export function resolveBareExport(
  check: { readonly entryPoint: string; readonly exportName?: string },
  modules: ReadonlyMap<string, string>,
): { readonly entryPoint: string; readonly exportName: string } {
  const entry = check.entryPoint.trim();
  const existing = check.exportName ?? "";
  // A planner often fills in both fields with the same name; that is still a bare export.
  if ((existing.length > 0 && existing !== entry) || !BARE_IDENTIFIER.test(entry)) return { entryPoint: check.entryPoint, exportName: existing };
  const file = modules.get(entry);
  return file === undefined ? { entryPoint: check.entryPoint, exportName: existing } : { entryPoint: file, exportName: entry };
}

/** Regression gate convention: `features/<featureId>/*.(test|spec).(ts|mts|js|mjs)`. */
export function featureJourneyTestPath(featureId: string): string {
  return `features/${featureId}/journey.test.mjs`;
}

/**
 * A dependency-free module the merge queue runs with `node`. It runs the planned journey against the app at
 * APP_BASE_URL. It exits 1 with a message that says what failed: the connection, an assertion, or Playwright missing.
 * It never reports "not executed": an entry it cannot run is an error with its own message.
 */
export function renderFeatureJourneyScript(featureId: string, check: PlannedCheck): string {
  const entry = classifyJourneyEntry(check.entryPoint, check.exportName ?? null);
  const spec = {
    featureId,
    entry,
    input: check.example.input,
    expected: check.example.expected,
  };
  return `import { pathToFileURL } from "node:url";
import path from "node:path";

const spec = ${JSON.stringify(spec)};
const featureId = spec.featureId;
const baseUrl = (process.env.APP_BASE_URL ?? "").replace(/\\/$/, "");

function fail(message) {
  console.error(featureId + " journey failed: " + message);
  process.exitCode = 1;
}

function errorText(error) {
  const code = error && error.cause && error.cause.code ? " (" + error.cause.code + ")" : "";
  return (error && error.message ? error.message : String(error)) + code;
}

function appUrl(route) {
  if (baseUrl.length === 0) throw new Error("APP_BASE_URL is not set, so the app cannot be reached");
  return baseUrl + route;
}

// A planned string is often written as JSON, with its quotes, as the unit checks read it.
function quotedText(value) {
  try {
    const parsed = JSON.parse(value);
    return typeof parsed === "string" ? parsed : value;
  } catch {
    return value;
  }
}

async function runModule(entry) {
  const imported = await import(pathToFileURL(path.resolve(entry.file)).href);
  const candidate = entry.exportName ? imported[entry.exportName] : imported.default;
  let actual;
  if (typeof candidate === "function") {
    // The same reading as the unit checks: a JSON list is the list of arguments, no input is no argument.
    let args = spec.input.length > 0 ? [spec.input] : [];
    try {
      const parsed = JSON.parse(spec.input);
      args = Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      // Not JSON: the text itself is the argument.
    }
    const throwsName = /^(?:throws|rejects)\\b\\s*(.*)$/i.exec(spec.expected.trim());
    try {
      actual = await candidate(...args);
    } catch (error) {
      if (!throwsName) throw error;
      const wanted = throwsName[1].trim();
      const named = wanted !== "Error" && /^[A-Z][A-Z0-9]*_[A-Z0-9_]+$|^[A-Za-z]*Error$/.test(wanted);
      const thrown = [error?.name, error?.code, error?.constructor?.name, errorText(error)].join(" ").toLowerCase();
      if (named ? thrown.includes(wanted.toLowerCase()) : !/^(?:TypeError|ReferenceError|SyntaxError)$/.test(String(error?.name))) return;
      throw error;
    }
    if (throwsName) throw new Error("assertion failed: the call did not throw, expected " + spec.expected);
  } else {
    actual = candidate;
  }
  const actualText = typeof actual === "string" ? actual : JSON.stringify(actual);
  if (actualText !== spec.expected && actualText !== quotedText(spec.expected)) throw new Error("assertion failed: " + actualText + " !== " + spec.expected);
}

async function runApi(entry) {
  const url = appUrl(entry.path);
  const hasBody = entry.method !== "GET" && entry.method !== "DELETE" && spec.input.length > 0;
  let res;
  try {
    res = await fetch(url, {
      method: entry.method,
      headers: hasBody ? { "content-type": "application/json" } : {},
      body: hasBody ? spec.input : undefined,
    });
  } catch (error) {
    throw new Error("could not connect to " + url + ": " + errorText(error));
  }
  const text = await res.text();
  const expected = spec.expected;
  if (/^\\d{3}$/.test(expected)) {
    if (res.status !== Number(expected)) throw new Error("assertion failed: status " + res.status + " !== " + expected);
    return;
  }
  let want = null;
  try {
    want = JSON.parse(expected);
  } catch {
    want = null;
  }
  if (want !== null && typeof want === "object") {
    let got;
    try {
      got = JSON.parse(text);
    } catch {
      throw new Error("assertion failed: response from " + url + " is not JSON");
    }
    for (const [key, value] of Object.entries(want)) {
      const actual = got === null || typeof got !== "object" ? undefined : got[key];
      if (JSON.stringify(actual) !== JSON.stringify(value)) {
        throw new Error("assertion failed: field " + key + " is " + JSON.stringify(actual) + ", expected " + JSON.stringify(value));
      }
    }
    return;
  }
  if (!text.includes(expected)) throw new Error("assertion failed: response from " + url + " does not contain " + expected);
}

async function loadPlaywright() {
  try {
    return await import("playwright");
  } catch {
    throw new Error("Playwright is not installed in this project");
  }
}

async function runPage(entry) {
  const target = appUrl(entry.path ?? "/");
  const { chromium } = await loadPlaywright();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    let response;
    try {
      response = await page.goto(target, { waitUntil: "domcontentloaded" });
    } catch (error) {
      throw new Error("could not connect to " + target + ": " + errorText(error));
    }
    if (response && !response.ok()) throw new Error("page " + target + " answered " + response.status());
    if (entry.role) {
      const label = entry.role + (entry.name ? " named " + entry.name : "");
      const locator = page.getByRole(entry.role, entry.name ? { name: entry.name } : {}).first();
      await locator.waitFor({ state: "visible", timeout: 5000 }).catch(() => {
        throw new Error("assertion failed: no visible " + label + " on " + target);
      });
    } else if (spec.expected.length > 0) {
      const text = page.getByText(spec.expected).first();
      await text.waitFor({ state: "visible", timeout: 5000 }).catch(() => {
        throw new Error("assertion failed: text " + spec.expected + " is not visible on " + target);
      });
    }
  } finally {
    await browser.close();
  }
}

try {
  const entry = spec.entry;
  if (entry.kind === "module") await runModule(entry);
  else if (entry.kind === "api") await runApi(entry);
  else if (entry.kind === "page") await runPage(entry);
  else throw new Error("entry point is not supported: " + entry.entryPoint);
} catch (error) {
  fail(error && error.message ? error.message : String(error));
}
`;
}
