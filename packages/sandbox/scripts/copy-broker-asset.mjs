// The Tier C broker is a PowerShell script loaded next to the compiled JavaScript (see tier-c-broker.ts). `tsc` does not
// copy non-TypeScript files, so without this step `dist` keeps whatever copy it last had. A stale broker in dist once
// stamped `.git` and `node_modules` on prepare. This copies the single source of truth on every build and typecheck.
import { copyFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Non-TypeScript assets that compiled modules load next to themselves (`import.meta.url`).
const ASSETS = [
  ["src/tier-c-d-selector/tier-c-broker.ps1", "dist/tier-c-d-selector/tier-c-broker.ps1"],
  ["src/job-objects/win32-job-helper.cs", "dist/job-objects/win32-job-helper.cs"],
  ["src/harness-run/job-host.cs", "dist/harness-run/job-host.cs"],
];
for (const [rel, outRel] of ASSETS) {
  const from = path.join(root, rel);
  const to = path.join(root, outRel);
  mkdirSync(path.dirname(to), { recursive: true });
  copyFileSync(from, to);
  console.log(`copied ${rel} -> ${outRel}`);
}
