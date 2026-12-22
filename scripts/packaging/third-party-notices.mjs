#!/usr/bin/env node
// Writes the third-party licence notices the installer ships, from what is really shipped.
//
//   node scripts/packaging/third-party-notices.mjs --out <file> [--base <file>] [--tree <dir>]...
//     [--project <package dir>]... [--tools-dir <dir>] [--allow-missing]
//
// --base       text that opens the file (the app's own MIT notice for OpenCode)
// --tree       a staged folder: every package under any node_modules inside it is listed
// --project    a package whose "dependencies" are built into a shipped bundle: they and theirs are listed
// --tools-dir  the shipped Git, Node (with npm) and pnpm (lib/tools-staging.mjs): their licence files are added
//
// A package with no licence file fails the run. Add its text as scripts/packaging/license-texts/<name>.txt
// (a "/" in the name written as "__"). --allow-missing only warns, for a local build that will not be released.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const OVERRIDES = path.join(path.dirname(fileURLToPath(import.meta.url)), "license-texts");
const LICENSE_FILE = /^(licen[cs]e|copying|notice)([-.].*)?$/i;

/** The installer is for 64-bit Windows only: another platform's binaries are installed here but never shipped. */
const forWindows = (manifest) =>
  [[manifest.os, "win32"], [manifest.cpu, "x64"]].every(([list, mine]) => !list || [list].flat().includes(mine) || [list].flat().every((item) => item.startsWith("!") && item !== `!${mine}`));

const readManifest = (dir) => JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));

function licenseText(dir) {
  const files = fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => !entry.isDirectory() && LICENSE_FILE.test(entry.name));
  return files.map((entry) => fs.readFileSync(path.join(dir, entry.name), "utf8").trim()).filter(Boolean).sort().join("\n\n");
}

/** Every installed package folder under any node_modules inside `root`. */
function packagesInTree(root) {
  const found = [];
  const walk = (dir, inModules) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const full = path.join(dir, entry.name);
      const scope = inModules && entry.name.startsWith("@");
      if (inModules && !scope && fs.existsSync(path.join(full, "package.json"))) found.push(full);
      walk(full, scope || entry.name === "node_modules");
    }
  };
  walk(root, path.basename(root) === "node_modules");
  return found;
}

function installedDir(name, from) {
  for (let dir = from; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, "node_modules", name);
    if (fs.existsSync(path.join(candidate, "package.json"))) return fs.realpathSync(candidate);
    if (path.dirname(dir) === dir) return null;
  }
}

/** The third-party packages `project` needs when it runs, following this repository's own packages through. */
function packagesOfProject(project) {
  const found = [];
  const seen = new Set();
  const visit = (dir) => {
    const manifest = readManifest(dir);
    for (const name of Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies })) {
      const at = installedDir(name, dir);
      if (!at) {
        // An optional dependency for another platform is not installed.
        if (manifest.optionalDependencies?.[name]) continue;
        throw new Error(`${manifest.name ?? dir} depends on ${name}, which is not installed`);
      }
      if (seen.has(at)) continue;
      seen.add(at);
      if (at.split(path.sep).includes("node_modules")) found.push(at);
      visit(at);
    }
  };
  visit(fs.realpathSync(project));
  return found;
}

function toolNotices(toolsDir) {
  const wanted = [
    ["Git (MinGit)", "git", ["LICENSE.txt"]],
    ["Node.js and npm", "node", ["LICENSE"]],
    ["pnpm", "pnpm", ["LICENSE"]],
  ];
  return wanted.map(([title, folder, names]) => {
    const file = names.map((name) => path.join(toolsDir, folder, name)).find((candidate) => fs.existsSync(candidate));
    return { title, license: "", text: file ? fs.readFileSync(file, "utf8").trim() : "" };
  });
}

/**
 * @param {{ trees?: string[], projects?: string[], toolsDir?: string, base?: string, overrides?: string }} input
 * @returns {{ text: string, missing: string[], count: number }}
 */
export function buildNotices({ trees = [], projects = [], toolsDir, base = "", overrides = OVERRIDES }) {
  const entries = new Map();
  for (const dir of [...trees.flatMap(packagesInTree), ...projects.flatMap(packagesOfProject)]) {
    const manifest = readManifest(dir);
    if (!manifest.name || !manifest.version || !forWindows(manifest)) continue;
    const title = `${manifest.name} ${manifest.version}`;
    if (entries.get(title)?.text) continue;
    const override = path.join(overrides, `${manifest.name.replaceAll("/", "__")}.txt`);
    const text = fs.existsSync(override) ? fs.readFileSync(override, "utf8").trim() : licenseText(dir);
    const license = typeof manifest.license === "string" ? manifest.license : (manifest.license?.type ?? "");
    entries.set(title, { title, license, text });
  }
  const all = [...(toolsDir ? toolNotices(toolsDir) : []), ...[...entries.values()].sort((a, b) => a.title.localeCompare(b.title))];
  const sections = all.map(({ title, license, text }) =>
    [`## ${title}`, ...(license ? [`Declared licence: ${license}`] : []), ...(text ? ["````text", text, "````"] : [])].join("\n\n"),
  );
  return {
    text: `${[base.trim() || "# Third-Party Licenses", ...sections].join("\n\n")}\n`,
    missing: all.filter((entry) => !entry.text).map((entry) => entry.title),
    count: all.length,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const values = (name) => args.flatMap((arg, i) => (arg === name && args[i + 1] ? [path.resolve(args[i + 1])] : []));
  const out = values("--out")[0];
  if (!out) throw new Error("--out <file> is required");
  const base = values("--base")[0];
  const result = buildNotices({
    trees: values("--tree"),
    projects: values("--project"),
    toolsDir: values("--tools-dir")[0],
    base: base ? fs.readFileSync(base, "utf8") : "",
  });
  if (result.missing.length > 0) {
    console.error(`No licence text for ${result.missing.length} of ${result.count}:\n  ${result.missing.join("\n  ")}`);
    if (!args.includes("--allow-missing")) process.exit(1);
  }
  fs.writeFileSync(out, result.text, "utf8");
  console.log(`${out}: ${result.count} notices`);
}
