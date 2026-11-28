import { createRequire } from "node:module";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const vitestBin = path.join(path.dirname(require.resolve("vitest/package.json")), "vitest.mjs");
const tokens = process.argv.slice(2).filter((arg) => arg !== "--");
const child = spawnSync(
  process.execPath,
  [vitestBin, "run", "--config", path.join(here, "vitest.config.ts"), ...tokens],
  { cwd: here, stdio: "inherit", env: process.env },
);
process.exit(child.status ?? 1);
