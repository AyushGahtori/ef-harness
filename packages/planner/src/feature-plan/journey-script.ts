import type { PlannedCheck } from "./types.js";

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
  const spec = {
    featureId,
    entryPoint: check.entryPoint,
    input: check.example.input,
    expected: check.example.expected,
  };
  return `import { pathToFileURL } from "node:url";
import path from "node:path";

const spec = ${JSON.stringify(spec)};
const hash = spec.entryPoint.lastIndexOf("#");
const file = hash === -1 ? spec.entryPoint : spec.entryPoint.slice(0, hash);
const exportName = hash === -1 ? "" : spec.entryPoint.slice(hash + 1);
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
