#!/usr/bin/env node
// Brings the desktop app's source (the OpenCode fork with EF's changes) into this repository, under opencode/.
//
//   node scripts/packaging/sync-app.mjs [--app <clone>]
//
// It copies what git would keep in the clone (tracked, plus new files its .gitignore does not cover), rewrites only what
// changed, and removes files from opencode/ that the clone no longer has. The clone itself is only read.

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Build output and laptop-only files that git would otherwise pick up as new. */
export const isLocalOnly = (file) =>
  // The upstream project's own front pages, rules and pictures: this repository is EF's. LICENSE stays.
  /^(README(\.\w+)?\.md|CONTRIBUTING\.md|SECURITY\.md|CHANGELOG\.md|EF-BOOTSTRAP-NOTES\.md|screenshot-uk\.png)$/.test(file) ||
  /^packages\/desktop\/resources\/ef-cli/.test(file) || /^packages\/desktop\/electron\.vite\.config\.\d+\.mjs$/.test(file);

/** Every file under `root`, as forward-slash paths relative to it. Never enters node_modules. */
function walk(root, under = "") {
  return readdirSync(path.join(root, under), { withFileTypes: true }).flatMap((entry) => {
    const relative = under ? `${under}/${entry.name}` : entry.name;
    if (!entry.isDirectory()) return [relative];
    return entry.name === "node_modules" ? [] : walk(root, relative);
  });
}

const same = (from, to) => existsSync(to) && statSync(to).size === statSync(from).size && readFileSync(to).equals(readFileSync(from));

/**
 * Makes `into` hold the `files` of `from`. A listed file that is gone from `from` is removed from `into` too.
 * Build output inside `into` that git ignores there is left alone.
 */
export function mirror(from, into, files, ignored = () => false) {
  const wanted = new Set(files.filter((file) => !isLocalOnly(file) && existsSync(path.join(from, file))));
  let copied = 0;
  for (const file of wanted) {
    const source = path.join(from, file);
    const target = path.join(into, file);
    if (same(source, target)) continue;
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(source, target);
    copied += 1;
  }
  let removed = 0;
  for (const file of existsSync(into) ? walk(into) : []) {
    if (wanted.has(file) || ignored(file)) continue;
    rmSync(path.join(into, file));
    removed += 1;
    for (let folder = path.dirname(path.join(into, file)); folder !== into && readdirSync(folder).length === 0; folder = path.dirname(folder)) {
      rmdirSync(folder);
    }
  }
  return { copied, removed, total: wanted.size };
}

function git(cwd, args, input) {
  const run = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", input, maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  // check-ignore exits 1 when nothing matches.
  if (run.status !== 0 && !(args[0] === "check-ignore" && run.status === 1)) throw new Error(`git ${args[0]} failed: ${run.stderr}`);
  return run.stdout;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const flag = process.argv.indexOf("--app");
  const app = path.resolve(flag >= 0 ? process.argv[flag + 1] : path.join(REPO, "..", "ef-harness-app"));
  const into = path.join(REPO, "opencode");
  const files = git(app, ["ls-files", "-co", "--exclude-standard", "-z"]).split("\0").filter(Boolean);
  // Something that exists only in opencode/ and that git ignores there is build output, not a deleted source file.
  const present = existsSync(into) ? walk(into) : [];
  const ignored = new Set(
    present.length === 0
      ? []
      : git(REPO, ["check-ignore", "--no-index", "-z", "--stdin"], present.map((file) => `opencode/${file}`).join("\0"))
          .split("\0")
          .filter(Boolean)
          .map((file) => file.slice("opencode/".length)),
  );
  const done = mirror(app, into, files, (file) => ignored.has(file));
  console.log(`opencode/: ${done.total} files from ${app}; ${done.copied} copied, ${done.removed} removed`);
  const forced = git(app, ["ls-files", "-ci", "--exclude-standard", "-z"]).split("\0").filter(Boolean);
  if (forced.length > 0) console.log(`Commit these with git add -f, the app's own .gitignore covers them:\n${forced.map((file) => `  opencode/${file}`).join("\n")}`);
}
