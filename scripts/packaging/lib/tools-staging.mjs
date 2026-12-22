// Ships Git, npm and pnpm inside the app, so a PC with no developer tools can build. Nothing is downloaded here: the
// owner unpacks the official archives (and checks their published SHA-256) into one folder and names it with
// --tools-dir or EF_TOOLS_DIR:
//   <folder>/git/   MinGit (MinGit-<version>-64-bit.zip), so <folder>/git/cmd/git.exe exists
//   <folder>/node/  Node's Windows zip, the same major version as the shipped node.exe (only npm is taken from it)
//   <folder>/pnpm/  pnpm: either the npm tarball's "package" contents (bin/pnpm.cjs) or the standalone pnpm.exe
// The result is harnessd/tools/{git,npm,pnpm}; the daemon puts those folders first on its PATH (required-tools.ts).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ensureDir } from "./paths.mjs";

const PNPM_ENTRIES = ["bin/pnpm.cjs", "bin/pnpm.mjs"];

function need(dir, file) {
  const full = path.join(dir, file);
  if (!fs.existsSync(full)) throw new Error(`Tools folder is missing ${full}`);
  return full;
}

/** Runs one staged tool with nothing but the shipped folders and Windows itself on the PATH. */
export function runStaged(harnessdRoot, tool) {
  const tools = path.join(harnessdRoot, "tools");
  const system = process.env.SystemRoot ?? "C:\\Windows";
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "PATH"));
  env.PATH = [path.join(tools, "git", "cmd"), path.join(tools, "npm"), path.join(tools, "pnpm"), harnessdRoot, path.join(system, "System32")].join(path.delimiter);
  return execFileSync(path.join(system, "System32", "cmd.exe"), ["/d", "/s", "/c", `${tool} --version`], {
    env,
    cwd: harnessdRoot,
    encoding: "utf8",
    windowsHide: true,
    timeout: 60_000,
  }).trim();
}

/**
 * @param {string} harnessdRoot
 * @param {string} toolsDir
 * @param {{ run?: (harnessdRoot: string, tool: string) => string }} [options]
 * @returns {{ git: string, npm: string, pnpm: string }} the version each shipped tool reports
 */
export function stageTools(harnessdRoot, toolsDir, options = {}) {
  // Every source is checked before anything is written.
  const git = path.join(toolsDir, "git");
  need(git, "cmd/git.exe");
  const node = path.join(toolsDir, "node");
  need(node, "npm.cmd");
  need(node, "node_modules/npm/bin/npm-cli.js");
  const pnpm = path.join(toolsDir, "pnpm");
  const standalone = fs.existsSync(path.join(pnpm, "pnpm.exe"));
  const entry = PNPM_ENTRIES.find((file) => fs.existsSync(path.join(pnpm, file)));
  if (!standalone && !entry) throw new Error(`Tools folder is missing pnpm.exe or ${PNPM_ENTRIES.join(" or ")} under ${pnpm}`);

  const out = path.join(harnessdRoot, "tools");
  const copy = (from, to) => fs.cpSync(from, to, { recursive: true, force: true, dereference: true });
  copy(git, path.join(out, "git"));
  ensureDir(path.join(out, "npm", "node_modules"));
  // npm.cmd uses the node.exe on the PATH when none is beside it, so the runtime is not shipped twice.
  for (const file of ["npm", "npm.cmd", "npx", "npx.cmd"]) {
    if (fs.existsSync(path.join(node, file))) fs.copyFileSync(path.join(node, file), path.join(out, "npm", file));
  }
  copy(path.join(node, "node_modules", "npm"), path.join(out, "npm", "node_modules", "npm"));
  copy(pnpm, path.join(out, "pnpm"));
  const shim = standalone ? `"%~dp0pnpm.exe" %*` : `"%~dp0..\\..\\node.exe" "%~dp0${entry.replaceAll("/", "\\")}" %*`;
  fs.writeFileSync(path.join(out, "pnpm", "pnpm.cmd"), `@echo off\r\n${shim}\r\n`, "utf8");

  const run = options.run ?? runStaged;
  const versions = Object.fromEntries(["git", "npm", "pnpm"].map((tool) => [tool, run(harnessdRoot, tool)]));
  fs.writeFileSync(path.join(out, "tools-source.json"), `${JSON.stringify(versions, null, 2)}\n`, "utf8");
  return versions;
}
