// Bundles the harness daemon into one ESM file (dist-bundle/harnessd.mjs) so a cold start imports one file instead of ~200 (BUG-003).
// The unbundled dist/ stays the fallback: the launchers use the bundle only when it is newer than dist/bootstrap/harnessd-main.js.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DAEMON_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = path.resolve(DAEMON_DIR, "..", "..");
export const BUNDLE_DIR = path.join(DAEMON_DIR, "dist-bundle");
export const BUNDLE_ENTRY_NAME = "harnessd.mjs";

/**
 * esbuild is not a declared dependency of the daemon; it is installed in the workspace store and hoisted there. Resolve it
 * from the daemon first (if it is ever declared), then from the store, so no dependency is added.
 */
export function loadEsbuild() {
  const bases = [path.join(DAEMON_DIR, "noop.js"), path.join(REPO_ROOT, "node_modules", ".pnpm", "node_modules", "noop.js")];
  for (const base of bases) {
    try {
      return createRequire(base)("esbuild");
    } catch {
      // Not resolvable from this base; try the next.
    }
  }
  throw new Error("esbuild is not installed: run pnpm install at the repo root");
}

/**
 * Workspace packages that stay external. Each one reads files next to its own module or by a fixed relative depth
 * (schema/*.sql, *.wasm, *.ps1, *.cs, *.json policy, worker files), which a single bundle file would move. They load from
 * their own dist exactly as the unbundled daemon does.
 */
export const EXTERNAL_WORKSPACE_PACKAGES = [
  "@ef-harness/brownfield",
  "@ef-harness/db",
  "@ef-harness/dictation",
  "@ef-harness/discovery",
  "@ef-harness/governor",
  "@ef-harness/integrator",
  "@ef-harness/intake",
  "@ef-harness/investigations",
  "@ef-harness/ipc",
  "@ef-harness/planner",
  "@ef-harness/portability",
  "@ef-harness/providers",
  "@ef-harness/research-engine",
  "@ef-harness/runtime-adapters",
  "@ef-harness/sandbox",
  "@ef-harness/shared-contracts",
  "@ef-harness/spec-expansion",
  "@ef-harness/verifier",
  "@ef-harness/worker-loop",
];

/** Native addons cannot be bundled; they load from node_modules at runtime. */
export const EXTERNAL_NATIVE_PACKAGES = ["better-sqlite3"];

/**
 * Declared daemon dependencies that stay external: they read their own file paths (typescript reads __filename at load, which
 * is undefined in an ES bundle) and load from node_modules at runtime, exactly as the unbundled dist does.
 */
export const EXTERNAL_RUNTIME_PACKAGES = ["typescript"];

/** Bundled CommonJS still calls require() for Node builtins and externals, so the ESM output gets a real require. */
export const REQUIRE_SHIM_BANNER = [
  'import { createRequire as __efCreateRequire } from "node:module";',
  'import { fileURLToPath as __efFileURLToPath } from "node:url";',
  'import { dirname as __efDirname } from "node:path";',
  "const require = __efCreateRequire(import.meta.url);",
  "const __filename = __efFileURLToPath(import.meta.url);",
  "const __dirname = __efDirname(__filename);",
].join("\n");

export function externalList() {
  return [
    "node:*",
    ...EXTERNAL_NATIVE_PACKAGES,
    ...EXTERNAL_RUNTIME_PACKAGES.flatMap((name) => [name, `${name}/*`]),
    ...EXTERNAL_WORKSPACE_PACKAGES.flatMap((name) => [name, `${name}/*`]),
  ];
}

/** The first 20 lines naming a compile error (or, when none do, the first 20 non-empty lines) of a failed tsc run. */
export function firstErrorLines(output) {
  const lines = String(output ?? "")
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0);
  const errors = lines.filter((line) => /error TS\d+/.test(line));
  return (errors.length > 0 ? errors : lines).slice(0, 20);
}

function mtimeOrNull(file, statFile = fs.statSync) {
  try {
    return statFile(file).mtimeMs;
  } catch {
    return null;
  }
}

/**
 * The daemon's own build (tsc -p tsconfig.json, the same as `pnpm run build`), run first so the bundle is never made from a
 * stale dist. When tsc reports errors but still writes dist/bootstrap/harnessd-main.js in this run, the emitted build is
 * bundled (with a warning). When it fails without emitting, this throws and nothing is bundled.
 */
export function buildDaemonDist({ daemonDir = DAEMON_DIR, run = spawnSync, statFile = fs.statSync } = {}) {
  const tsc = path.join(daemonDir, "node_modules", "typescript", "bin", "tsc");
  const entry = path.join(daemonDir, "dist", "bootstrap", "harnessd-main.js");
  const before = mtimeOrNull(entry, statFile);
  const result = run(process.execPath, [tsc, "-p", "tsconfig.json", "--pretty", "false"], {
    cwd: daemonDir,
    encoding: "utf8",
    windowsHide: true,
  });
  if (result.status === 0) return { emitted: true, errors: [] };
  const after = mtimeOrNull(entry, statFile);
  const emitted = after !== null && (before === null || after > before);
  const errors = firstErrorLines(`${result.stdout ?? ""}\n${result.stderr ?? ""}`);
  if (!emitted) throw new Error(`daemon build failed and emitted nothing:\n${errors.join("\n")}`);
  console.warn(`daemon build has errors; bundling the build it emitted (${errors.length} error lines shown).`);
  return { emitted: true, errors };
}

/** Builds both outputs: the daemon and the startup-probe worker it spawns from its own folder. */
export async function bundleDaemon({ outDir = BUNDLE_DIR, daemonDir = DAEMON_DIR, skipBuild = false } = {}) {
  if (!skipBuild) buildDaemonDist({ daemonDir });
  const { build } = loadEsbuild();
  fs.mkdirSync(outDir, { recursive: true });
  const common = {
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node20",
    external: externalList(),
    banner: { js: REQUIRE_SHIM_BANNER },
    logLevel: "warning",
    absWorkingDir: daemonDir,
  };
  // The bundle is built from the compiled dist/ (the same code the unbundled launch runs), so it is only as fresh as dist.
  // It is used only when newer than dist/bootstrap/harnessd-main.js (see the launchers).
  const distEntry = path.join(daemonDir, "dist", "bootstrap", "harnessd-main.js");
  const distWorker = path.join(daemonDir, "dist", "bootstrap", "startup-probe-worker.js");
  const distL0Worker = path.join(daemonDir, "dist", "bootstrap", "l0-scan-worker.js");
  for (const file of [distEntry, distWorker, distL0Worker]) {
    if (!fs.existsSync(file)) throw new Error(`dist is not built (${file} is missing): run pnpm --filter @ef-harness/daemon build first`);
  }
  await build({
    ...common,
    entryPoints: [distEntry],
    outfile: path.join(outDir, BUNDLE_ENTRY_NAME),
  });
  // The worker keeps its .js name: startup-probe-runner.ts resolves "./startup-probe-worker.js" next to the daemon.
  await build({
    ...common,
    entryPoints: [distWorker],
    outfile: path.join(outDir, "startup-probe-worker.js"),
  });
  // The L0 scan worker sits beside the daemon too (l0-scan-runner.ts resolves "./l0-scan-worker.js" from import.meta.url).
  await build({
    ...common,
    entryPoints: [distL0Worker],
    outfile: path.join(outDir, "l0-scan-worker.js"),
  });
  return {
    outDir,
    outputs: [
      path.join(outDir, BUNDLE_ENTRY_NAME),
      path.join(outDir, "startup-probe-worker.js"),
      path.join(outDir, "l0-scan-worker.js"),
    ],
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  bundleDaemon({ skipBuild: process.argv.includes("--skip-build") }).then(
    ({ outputs }) => {
      for (const file of outputs) console.log(`bundled ${file} (${fs.statSync(file).size} bytes)`);
    },
    (error) => {
      console.error(`daemon bundle failed: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    },
  );
}
