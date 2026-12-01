import type { PlannedCheck } from "./types.js";

const MODULE_FILE = /\.(?:ts|mts|cts|js|mjs|cjs)$/;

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

/** Regression gate convention: `features/<featureId>/*.(test|spec).(ts|mts|js|mjs)`. */
export function featureJourneyTestPath(featureId: string): string {
  return `features/${featureId}/journey.test.mjs`;
}

/**
 * A dependency-free module the merge queue runs with `node --experimental-strip-types`.
 * It imports the journey entry and compares the call (or the export value) to the planned
 * example. A selector that is not a module exits 1: the journey was not executed.
 */
export function renderFeatureJourneyScript(featureId: string, check: PlannedCheck): string {
  const split = splitModuleExport(check.entryPoint, check.exportName ?? null);
  const spec = {
    featureId,
    entryPoint: split.entryPoint,
    exportName: split.exportName ?? "",
    input: check.example.input,
    expected: check.example.expected,
  };
  return `import { pathToFileURL } from "node:url";
import path from "node:path";

const spec = ${JSON.stringify(spec)};
const file = spec.entryPoint;
const exportName = spec.exportName;
if (!/\\.(?:ts|mts|cts|js|mjs|cjs)$/.test(file)) {
  console.error(spec.featureId + " journey was not executed: " + spec.entryPoint);
  process.exit(1);
}
const imported = await import(pathToFileURL(path.resolve(file)).href);
const candidate = exportName.length > 0 ? imported[exportName] : imported.default;
let actual;
if (typeof candidate === "function") {
  let arg = spec.input;
  try {
    arg = JSON.parse(spec.input);
  } catch {
    arg = spec.input;
  }
  actual = await candidate(arg);
} else {
  actual = candidate;
}
const actualText = typeof actual === "string" ? actual : JSON.stringify(actual);
if (actualText !== spec.expected) {
  console.error(spec.featureId + " journey failed: " + actualText + " !== " + spec.expected);
  process.exit(1);
}
`;
}
