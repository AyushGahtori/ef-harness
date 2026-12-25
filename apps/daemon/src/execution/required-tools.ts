/**
 * The tools a build cannot do without (Git, a package manager, Windows Credential Manager): where the installer's own
 * copies are, whether each one is there, and what to tell the person when it is not. Looking is done on the PATH by
 * file name, so a check starts no process.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { vault } from "@ef-harness/governor";

export type ToolName = "git" | "npm" | "pnpm";

/** The folders of the tools the installer ships, under `harnessd/`. `harnessd/` itself holds `node.exe`. */
const BUNDLED_FOLDERS = [["tools", "git", "cmd"], ["tools", "npm"], ["tools", "pnpm"], []] as const;

/**
 * Puts the installed app's own tools first on the PATH, so every later `git`, `npm`, `pnpm` and `node` call finds them.
 * Does nothing when `harnessdRoot` holds no `tools` folder (a run from source). Returns the folders added.
 */
export function useBundledTools(harnessdRoot: string, env: NodeJS.ProcessEnv = process.env): readonly string[] {
  if (!fs.existsSync(path.join(harnessdRoot, "tools"))) return [];
  const added = BUNDLED_FOLDERS.map((parts) => path.join(harnessdRoot, ...parts)).filter((folder) => fs.existsSync(folder));
  const key = pathKey(env);
  env[key] = [...added, ...(env[key] ? [env[key]] : [])].join(path.delimiter);
  return added;
}

function pathKey(env: NodeJS.ProcessEnv): string {
  return Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
}

/** The file that would run for `tool`, or null. */
export function findTool(tool: ToolName, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
  // Only a shell can start the .cmd shims of npm and pnpm, and that is how they are started (`project-setup.ts`).
  const names = platform !== "win32" ? [tool] : tool === "git" ? ["git.exe"] : [`${tool}.cmd`];
  for (const folder of (env[pathKey(env)] ?? "").split(path.delimiter)) {
    const dir = folder.replace(/^"(.*)"$/, "$1");
    if (dir === "") continue;
    for (const name of names) {
      const file = path.join(dir, name);
      if (fs.existsSync(file)) return file;
    }
  }
  return null;
}

/** The package manager a build of this folder will use (as `prepareProject` picks it), or null for a yarn project. */
export function packageManagerFor(workspaceDir: string): "pnpm" | "npm" | null {
  const has = (file: string): boolean => fs.existsSync(path.join(workspaceDir, file));
  if (has("yarn.lock")) return null;
  if (has("package-lock.json")) return "npm";
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(workspaceDir, "package.json"), "utf8")) as { packageManager?: string };
    return pkg.packageManager?.startsWith("npm") ? "npm" : "pnpm";
  } catch {
    return "pnpm";
  }
}

/** Checks and tests load TypeScript through `module.registerHooks`, which came with this version. */
const NODE_NEEDED = [22, 15] as const;

function tooOld(version: string): boolean {
  const [major = 0, minor = 0] = version.replace(/^v/, "").split(".").map(Number);
  return major < NODE_NEEDED[0] || (major === NODE_NEEDED[0] && minor < NODE_NEEDED[1]);
}

export interface NodePorts {
  /** The version of the Node that runs EF and its checks. */
  readonly own?: string;
  /** What `node --version` says on the PATH, which the workers and the app use; null when there is none. */
  readonly onPath?: () => Promise<string | null>;
}

/** The plain message when a Node here is too old for a build, or null. The installed app brings its own. */
export async function nodeProblem(ports: NodePorts = {}): Promise<string | null> {
  const old = [ports.own ?? process.versions.node, await (ports.onPath ?? pathNodeVersion)()].find((version) => version !== null && tooOld(version));
  if (!old) return null;
  return `A build needs Node.js ${NODE_NEEDED.join(".")} or newer, and this computer runs ${old.trim().replace(/^v/, "")}. Install the LTS version from https://nodejs.org, close EF completely, open it again and start the build.`;
}

function pathNodeVersion(): Promise<string | null> {
  return new Promise((resolve) => {
    execFile("node", ["--version"], { windowsHide: true, timeout: 5_000 }, (error, stdout) => resolve(error ? null : String(stdout).trim()));
  });
}

const INSTALL_HELP: Readonly<Record<ToolName, string>> = {
  git: "Git is not installed, and EF needs it to save each step of your app. Install it from https://git-scm.com/download/win (the suggested choices are fine).",
  npm: "npm is not installed, and EF needs it to install your app's packages. Install Node.js (the LTS version) from https://nodejs.org.",
  pnpm: "pnpm is not installed, and EF needs it to install your app's packages. Install Node.js from https://nodejs.org, then run `npm install -g pnpm` in a terminal.",
};

/** The plain message for the tools a build of `workspaceDir` is missing, or null. */
export function missingTools(workspaceDir: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
  const manager = packageManagerFor(workspaceDir);
  const needed: ToolName[] = manager === null ? ["git"] : ["git", manager];
  const missing = needed.filter((tool) => findTool(tool, env, platform) === null);
  if (missing.length === 0) return null;
  return `${missing.map((tool) => INSTALL_HELP[tool]).join(" ")} Then close EF completely, open it again and start the build.`;
}

export const CREDENTIAL_SERVICE_HELP =
  "Windows Credential Manager is not running, so EF cannot read your saved AI key. Press Windows+R, run services.msc, open \"Credential Manager\" (service name VaultSvc), set Startup type to Automatic, press Start, then start the build again.";

export interface CredentialPorts {
  /** Whether the Credential Manager service says it is stopped. */
  readonly serviceStopped?: () => Promise<boolean>;
  /** Reads a saved entry that does not exist; rejects when the store does not work. */
  readonly probe?: () => Promise<unknown>;
  readonly platform?: NodeJS.Platform;
}

/**
 * Null when saved keys can be read. A stopped service is confirmed by really asking the store, because Windows can start
 * it on demand; a check that cannot be made at all blocks nothing.
 */
export async function credentialProblem(vaultDir: string, ports: CredentialPorts = {}): Promise<string | null> {
  if ((ports.platform ?? process.platform) !== "win32") return null;
  try {
    if (!(await (ports.serviceStopped ?? vaultServiceStopped)())) return null;
    await (ports.probe ?? (() => vault.sharedDpapiMaterialStore(vaultDir).readAndUnprotect("EFHarness:vault:service-check")))();
    return null;
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    const storeFailed = error instanceof vault.CredentialsNeedReentryError || (typeof code === "string" && code.startsWith("dpapi_"));
    return storeFailed ? CREDENTIAL_SERVICE_HELP : null;
  }
}

function vaultServiceStopped(): Promise<boolean> {
  return new Promise((resolve) => {
    execFile("sc.exe", ["query", "VaultSvc"], { windowsHide: true, timeout: 5_000 }, (error, stdout) => {
      // The state number (1 = stopped) is the same in every display language; the word beside it may not be.
      resolve(!error && /:\s*1\s+STOPPED/i.test(String(stdout)));
    });
  });
}
