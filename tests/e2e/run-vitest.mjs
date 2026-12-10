import { createRequire } from "node:module";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, "../..");
const rootConfig = path.join(ROOT, "vitest.config.ts");
const require = createRequire(import.meta.url);
const vitestBin = path.join(path.dirname(require.resolve("vitest/package.json")), "vitest.mjs");
const tokens = process.argv.slice(2).filter((arg) => arg !== "--");

function toPosix(file) {
  return file.split(path.sep).join("/");
}

/** Paths passed to this script are relative to tests/e2e; vitest runs from the repo root. */
function vitestArgs() {
  if (tokens.length === 0) return ["tests/e2e"];
  return tokens.map((token) => {
    if (token.startsWith("-")) return token;
    if (path.isAbsolute(token)) return toPosix(token);
    return toPosix(path.relative(ROOT, path.resolve(here, token)));
  });
}

const child = spawnSync(
  process.execPath,
  [vitestBin, "run", "--config", rootConfig, ...vitestArgs()],
  { cwd: ROOT, stdio: "inherit", env: process.env },
);
process.exit(child.status ?? 1);