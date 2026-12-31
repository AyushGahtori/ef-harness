import fs from "node:fs";
import path from "node:path";
import type { PolicySegment } from "./command-policy.js";

/** Where each manager keeps its own script, relative to the folder that holds its `.cmd`. */
const ENTRIES = {
  npm: ["node_modules/npm/bin/npm-cli.js"],
  pnpm: ["node_modules/pnpm/bin/pnpm.cjs", "node_modules/pnpm/bin/pnpm.mjs", "bin/pnpm.cjs", "bin/pnpm.mjs"],
} as const;

/** The subcommands that run a script or installed project tool without fetching packages. */
const SCRIPT_RUNS = new Set(["run", "run-script", "test", "exec", "x"]);

/** Nothing is fetched to run a script: no update notice, no other pnpm version, no install first. */
const FLAGS = {
  npm: ["--update-notifier=false"],
  pnpm: ["--config.manage-package-manager-versions=false", "--config.verify-deps-before-run=false"],
} as const;

/** The script of the first `manager` on the PATH, never one the attempt folder holds. */
function entryOf(manager: keyof typeof ENTRIES, worktreePath: string, env: NodeJS.ProcessEnv): string | null {
  const key = Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
  const root = path.resolve(worktreePath).toLowerCase();
  const folders = (env[key] ?? "").split(path.delimiter).map((folder) => folder.replace(/^"(.*)"$/, "$1"));
  // npm ships beside node.exe, so it is there even when the PATH does not say so.
  if (manager === "npm") folders.push(path.dirname(process.execPath));
  for (const folder of folders) {
    if (!path.isAbsolute(folder)) continue;
    const resolved = path.resolve(folder).toLowerCase();
    if (resolved === root || resolved.startsWith(`${root}${path.sep}`)) continue;
    const entry = ENTRIES[manager].map((file) => path.join(folder, file)).find((file) => fs.existsSync(file));
    if (entry !== undefined) return entry;
  }
  return null;
}

/**
 * Under the Windows guard the PATH holds only Windows and the started program's folder, so `npm` and `pnpm` are not
 * found. A script run is started with the manager's own JavaScript and this Node instead: the same command, under the
 * same token and folder rights. The manager then adds `node_modules\.bin` and runs pre/post steps, quotes, variables
 * and pipes through cmd.exe, all inside the guard. Null for anything but a script run, which stays as it was.
 *
 * The caller checks the command policy on the command as written, before asking for this.
 */
export function packageScriptLaunch(
  argv: readonly string[],
  worktreePath: string,
  env: NodeJS.ProcessEnv = process.env,
): readonly string[] | null {
  const named = /^(npm|pnpm)(\.cmd)?$/i.exec(argv[0] ?? "")?.[1]?.toLowerCase() as keyof typeof ENTRIES | undefined;
  const sub = argv[1] ?? "";
  if (named === undefined || !SCRIPT_RUNS.has(sub)) return null;
  // P0.3: For `pnpm exec <tool> ...` / `pnpm x <tool> ...` / `npm exec <tool> ...`, resolve the project-local
  // tool binary directly via `node.exe <worktree/node_modules/<tool>/bin/...>` first so scrubbed Windows PATH
  // never fails with `'pnpm' is not recognized`.
  if (sub === "exec" || sub === "x") {
    const rest = argv[2] === "--" ? argv.slice(3) : argv.slice(2);
    const directTool = projectToolLaunch(rest, worktreePath);
    if (directTool !== null) return directTool;
  }
  let manager = named;
  let entry = entryOf(manager, worktreePath, env);
  // With no pnpm script to start (a shim only), npm runs the same package.json script the same way.
  if (entry === null && manager === "pnpm") {
    manager = "npm";
    entry = entryOf(manager, worktreePath, env);
  }
  if (entry === null) return null;
  // `npm` uses `exec` rather than `x` if pnpm fell back to npm.
  const forwarded = manager === "npm" && sub === "x" ? ["exec", ...argv.slice(2)] : argv.slice(1);
  return [process.execPath, entry, ...FLAGS[manager], ...forwarded];
}

/**
 * A script that calls `pnpm run x` cannot find pnpm under the guard: its PATH holds Windows and Node's folder, and pnpm
 * is usually installed in the person's own profile, which is not added because programs there can be changed without
 * admin rights. Said in the output, since the shell's own words read like a mistake in the project.
 */
export function missingPnpmNote(output: string): string | null {
  return /'pnpm(\.cmd)?' is not recognized/i.test(output)
    ? "\nEF: pnpm cannot be called from inside another command under EF's Windows guard, because the folder it is installed in is not on the guard's PATH. This is not a fault in the code. In the script, `npm run <name>` does the same and works.\n"
    : null;
}

const BUILD_TOOLS = /^(?:vitest|vite|jest|mocha|playwright|tsc|vue-tsc|eslint|biome|prettier|next|nuxt|astro|svelte-kit|webpack|rollup|esbuild|turbo|tsx?-node)$/;

/** Tools whose package has another name. */
const TOOL_PACKAGE: Readonly<Record<string, string>> = { tsc: "typescript", biome: "@biomejs/biome", "svelte-kit": "@sveltejs/kit" };

/**
 * `tsc --noEmit` means the version the project installed. Without this it is the one on the computer: another version
 * that finds other faults, or none at all. Started as `node <the tool's own script>`, so it also works where a `.cmd`
 * cannot be started. Null when the project has no such tool, or when it is not a Node script.
 *
 * The caller checks the command policy on the command as written, before asking for this.
 */
export function projectToolLaunch(argv: readonly string[], worktreePath: string): readonly string[] | null {
  const tool = argv[0] ?? "";
  if (!BUILD_TOOLS.test(tool)) return null;
  const home = path.join(worktreePath, "node_modules", TOOL_PACKAGE[tool] ?? tool);
  try {
    const { bin } = JSON.parse(fs.readFileSync(path.join(home, "package.json"), "utf8")) as { bin?: string | Record<string, string> };
    const named = typeof bin === "string" ? bin : bin?.[tool];
    if (named === undefined) return null;
    const file = path.resolve(home, named);
    const start = fs.readFileSync(file).subarray(0, 100).toString("latin1");
    return /^#!.*\bnode\b/.test(start) ? [process.execPath, file, ...argv.slice(1)] : null;
  } catch {
    return null;
  }
}

/** A named test, build or check tool, or a package script; not a loose file of the project (`node x.js`). */
export function isBuildTool(command: string | readonly string[]): boolean {
  const text = (typeof command === "string" ? command : command.join(" ")).trim();
  // A chain could carry anything behind the tool's name.
  if (/[&|;<>`\r\n]/.test(text)) return false;
  const [program = "", first = "", second = ""] = text.split(/\s+/);
  const name = program.replace(/^.*[\\/]/, "").replace(/\.(?:cmd|exe)$/i, "").toLowerCase();
  if (/^(?:npm|pnpm|yarn)$/.test(name)) return /^(?:run|run-script|test|t)$/.test(first) || (/^(?:exec|x)$/.test(first) && BUILD_TOOLS.test(second));
  if (name === "npx") return BUILD_TOOLS.test(/^-/.test(first) ? second : first);
  if (name === "node") return /(?:^|[\\/])node_modules[\\/]/.test(first);
  return BUILD_TOOLS.test(name);
}

/**
 * A command that is nothing but build tools joined by `&&` (`pnpm run lint && pnpm run typecheck`), as the policy split
 * it: its segments when every one can be started on its own under the guard, else null, which keeps any other shape as
 * one command. A segment qualifies when it has no redirect and is rewritable or passes `isBuildTool`. The operators are
 * the policy's own: a denied command has no decision to split, and the policy denies `&`, subshells, substitutions and
 * heredocs outright, so an allowed decision holds none of them. A quoted `&&` stays inside its argument.
 *
 * The caller checks the command policy on the whole command first, and starts each returned segment as a single command.
 */
export function buildChainSegments(
  segments: readonly PolicySegment[],
  worktreePath: string,
  env: NodeJS.ProcessEnv = process.env,
): readonly PolicySegment[] | null {
  if (segments.length < 2) return null;
  const runnable = segments.every(
    (segment, index) =>
      segment.operator === (index === 0 ? null : "&&") &&
      segment.argv.length > 0 &&
      segment.redirects.length === 0 &&
      (isBuildTool(segment.argv) ||
        packageScriptLaunch(segment.argv, worktreePath, env) !== null ||
        projectToolLaunch(segment.argv, worktreePath) !== null),
  );
  return runnable ? segments : null;
}

/** Programs of the person's own that the guard's PATH leaves out. A name that is not here is read as the project's fault. */
const HOST_PROGRAMS = "git|node|npm|npx|pnpm|yarn|corepack|bun|deno|python|python3|py|pip|go|cargo|rustc|java|mvn|gradle|dotnet|make|docker|bash|sh|pwsh|powershell";

const GUARD_BLOCKS: readonly RegExp[] = [
  // Installed packages are read-only under the guard: a tool that keeps a cache among them cannot.
  /\b(EPERM|EACCES)\b[^\n]*node_modules/,
  // A guarded process cannot start another one with its output piped back to it (test workers, esbuild).
  /\bspawn(Sync)?\b[^\n]*\b(EPERM|EACCES)\b/,
  new RegExp(`'(${HOST_PROGRAMS})(\\.exe|\\.cmd)?' is not recognized as`, "i"),
  new RegExp(`\\bspawn(Sync)? (${HOST_PROGRAMS})(\\.exe|\\.cmd)? ENOENT`, "i"),
];

/**
 * The line of a failed command's output that shows the guard stopped it, or null. Such a failure says nothing about the
 * code: it is reported as not run.
 */
export function guardBlockReason(output: string): string | null {
  for (const line of output.split(/\r?\n/)) {
    if (GUARD_BLOCKS.some((pattern) => pattern.test(line))) return line.trim().slice(0, 300);
  }
  return null;
}
