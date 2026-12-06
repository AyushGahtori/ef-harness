#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { FORK_PATCHES, OPENCODE_UPSTREAM_VERSION } from "./patches.mjs";

/**
 * Applies F1–F10 patches to a target OpenCode v2.4.5 checkout directory.
 *
 * @param {string} targetRoot
 * @param {{ dryRun?: boolean, force?: boolean }} [options]
 */
export function applyForkPatches(targetRoot, options = {}) {
  const dryRun = options.dryRun === true;
  const force = options.force === true;
  if (!fs.existsSync(targetRoot) || !fs.statSync(targetRoot).isDirectory()) {
    throw new Error(`Target OpenCode directory does not exist: ${targetRoot}`);
  }
  const pkgPath = path.join(targetRoot, "package.json");
  if (!force && fs.existsSync(pkgPath)) {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    if (pkg.version && pkg.version !== OPENCODE_UPSTREAM_VERSION) {
      throw new Error(
        `Expected OpenCode ${OPENCODE_UPSTREAM_VERSION}, got ${pkg.version} (pass --force to override)`,
      );
    }
  }

  const applied = [];
  for (const patch of FORK_PATCHES) {
    const filePath = path.join(targetRoot, patch.file);
    const existing = fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : "";
    const next = patch.apply(existing, targetRoot);
    const changed = next !== existing;
    if (!dryRun && changed) {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, next, "utf8");
    }
    applied.push({ id: patch.id, name: patch.name, file: patch.file, changed });
  }

  const receiptPath = path.join(targetRoot, ".ef-fork-patches.json");
  if (!dryRun) {
    fs.writeFileSync(
      receiptPath,
      `${JSON.stringify(
        {
          upstreamVersion: OPENCODE_UPSTREAM_VERSION,
          appliedAt: new Date().toISOString(),
          patches: applied.map((p) => ({ id: p.id, name: p.name, file: p.file })),
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
  }
  return { ok: true, dryRun, targetRoot, applied, receiptPath };
}

function parseArgs(argv) {
  let target;
  let dryRun = false;
  let force = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--target" && argv[i + 1]) {
      target = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--force") {
      force = true;
    } else if (!arg.startsWith("-")) {
      target = path.resolve(arg);
    }
  }
  return { target, dryRun, force };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"))) {
  const { target, dryRun, force } = parseArgs(process.argv.slice(2));
  if (!target) {
    console.error("Usage: node scripts/opencode-fork/apply-patches.mjs --target <opencode-dir> [--dry-run] [--force]");
    process.exit(2);
  }
  const res = applyForkPatches(target, { dryRun, force });
  console.log(JSON.stringify(res, null, 2));
}
