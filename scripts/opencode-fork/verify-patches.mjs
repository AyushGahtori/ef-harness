#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { scanDirectoryForBranding } from "../packaging/branding-scan.mjs";
import { FORK_PATCHES } from "./patches.mjs";

/**
 * Validates the patch kit definitions themselves (10 unique patches F1–F10).
 */
export function selfCheckPatchKit() {
  const issues = [];
  if (FORK_PATCHES.length !== 10) {
    issues.push(`Expected 10 fork patches (F1-F10), found ${FORK_PATCHES.length}`);
  }
  const seen = new Set();
  for (let i = 1; i <= 10; i += 1) {
    const expectedId = `F${i}`;
    const patch = FORK_PATCHES.find((p) => p.id === expectedId);
    if (!patch) {
      issues.push(`Missing patch ${expectedId}`);
      continue;
    }
    if (seen.has(patch.id)) issues.push(`Duplicate patch ${patch.id}`);
    seen.add(patch.id);
    if (!patch.file || typeof patch.apply !== "function") {
      issues.push(`Patch ${patch.id} is missing file or apply()`);
    }
    if (!Array.isArray(patch.requiredMarkers) || patch.requiredMarkers.length === 0) {
      issues.push(`Patch ${patch.id} has no requiredMarkers`);
    }
  }
  return { ok: issues.length === 0, issues, count: FORK_PATCHES.length };
}

/**
 * Verifies all F1–F10 invariants and branding scan on a patched OpenCode fork directory.
 *
 * @param {string} targetRoot
 * @param {{ runBrandingScan?: boolean }} [options]
 */
export function verifyForkPatches(targetRoot, options = {}) {
  const issues = [];
  if (!fs.existsSync(targetRoot) || !fs.statSync(targetRoot).isDirectory()) {
    return { ok: false, issues: [`Target directory does not exist: ${targetRoot}`] };
  }
  for (const patch of FORK_PATCHES) {
    const filePath = path.join(targetRoot, patch.file);
    if (!fs.existsSync(filePath)) {
      issues.push(`[${patch.id}] missing patched file: ${patch.file}`);
      continue;
    }
    const content = fs.readFileSync(filePath, "utf8");
    for (const marker of patch.requiredMarkers) {
      if (!content.includes(marker)) {
        issues.push(`[${patch.id}] missing required marker ${JSON.stringify(marker)} in ${patch.file}`);
      }
    }
    for (const forbidden of patch.forbiddenMarkers) {
      if (content.includes(forbidden)) {
        issues.push(`[${patch.id}] forbidden marker ${JSON.stringify(forbidden)} still present in ${patch.file}`);
      }
    }
  }
  if (options.runBrandingScan !== false) {
    const scan = scanDirectoryForBranding(targetRoot);
    for (const v of scan.violations) {
      issues.push(`[branding] ${v.file}:${v.line} ${v.reason}`);
    }
  }
  return { ok: issues.length === 0, issues, checkedPatches: FORK_PATCHES.length };
}

function parseArgs(argv) {
  let target;
  let selfCheck = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--target" && argv[i + 1]) {
      target = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg === "--self-check") {
      selfCheck = true;
    } else if (!arg.startsWith("-")) {
      target = path.resolve(arg);
    }
  }
  return { target, selfCheck };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"))) {
  const { target, selfCheck } = parseArgs(process.argv.slice(2));
  if (selfCheck || !target) {
    const res = selfCheckPatchKit();
    if (!res.ok) {
      for (const issue of res.issues) console.error(`verify-patches: ${issue}`);
      process.exit(1);
    }
    console.log(`verify-patches self-check ok (${res.count} patches)`);
    process.exit(0);
  }
  const res = verifyForkPatches(target);
  if (!res.ok) {
    for (const issue of res.issues) console.error(`verify-patches: ${issue}`);
    process.exit(1);
  }
  console.log(`verify-patches ok (${res.checkedPatches} patches verified)`);
}
