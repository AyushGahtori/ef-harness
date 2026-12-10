// Materialises the proposed manifests under their real names for LOCAL work only.
// package.json and tsconfig.json are frozen paths (the pre-commit hook rejects them), so
// the branch commits the *.proposed.* copies and the integration maintainer renames them. This script lets a
// developer build and test the package before that happens. The materialised files are listed in
// .git/info/exclude so they can never be committed by accident.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.resolve(here, "..");
// Vitest uses the repo root vitest.config.ts. Do not materialise a package
// vitest.config.ts; task 10 deleted those and package test scripts call the root config.
const pairs = [
  ["package.proposed.json", "package.json"],
  ["tsconfig.proposed.json", "tsconfig.json"],
];
for (const [from, to] of pairs) fs.copyFileSync(path.join(pkg, from), path.join(pkg, to));
const gitDir = execFileSync("git", ["rev-parse", "--git-dir"], { cwd: pkg, encoding: "utf8" }).trim();
const excludeFile = path.resolve(pkg, gitDir, "info", "exclude");
fs.mkdirSync(path.dirname(excludeFile), { recursive: true });
const existing = fs.existsSync(excludeFile) ? fs.readFileSync(excludeFile, "utf8") : "";
const rel = path.relative(execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: pkg, encoding: "utf8" }).trim(), pkg).replaceAll("\\", "/");
const lines = pairs.map(([, to]) => `/${rel}/${to}`).filter((line) => !existing.includes(line));
if (lines.length > 0) fs.appendFileSync(excludeFile, `${existing.endsWith("\n") || existing === "" ? "" : "\n"}${lines.join("\n")}\n`);
console.log("wired:", pairs.map(([, to]) => to).join(", "), "(not committable; see scripts/wire-local.mjs)");
