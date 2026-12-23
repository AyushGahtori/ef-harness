import fs from "node:fs";
import path from "node:path";

/** Where each manager keeps its own script, relative to the folder that holds its `.cmd`. */
const ENTRIES = {
  npm: ["node_modules/npm/bin/npm-cli.js"],
  pnpm: ["node_modules/pnpm/bin/pnpm.cjs", "node_modules/pnpm/bin/pnpm.mjs", "bin/pnpm.cjs", "bin/pnpm.mjs"],
} as const;

/** The subcommands that only run a script of the project's package.json. */
const SCRIPT_RUNS = new Set(["run", "run-script", "test"]);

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
  if (named === undefined || !SCRIPT_RUNS.has(argv[1] ?? "")) return null;
  let manager = named;
  let entry = entryOf(manager, worktreePath, env);
  // With no pnpm script to start (a shim only), npm runs the same package.json script the same way.
  if (entry === null && manager === "pnpm") {
    manager = "npm";
    entry = entryOf(manager, worktreePath, env);
  }
  return entry === null ? null : [process.execPath, entry, ...FLAGS[manager], ...argv.slice(1)];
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
