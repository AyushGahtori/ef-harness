#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { selfCheckPatchKit, verifyForkPatches } from "../opencode-fork/verify-patches.mjs";
import { runBrandingScan, scanDirectoryForBranding } from "./branding-scan.mjs";
import { repoRoot } from "./lib/paths.mjs";

const REQUIRED_CACHE_BASELINES = [
  "apps/daemon/tests/models/cache-replay-baseline.json",
  "apps/daemon/tests/replay/cache-baseline.json",
  "apps/daemon/tests/replay/cache-baseline-discovery.json",
];

const CACHE_LOWERING_FILES = [
  "apps/daemon/src/models/cache-policy.ts",
  "apps/daemon/src/models/prompt-layout.ts",
  "apps/daemon/src/models/prompt-serialize.ts",
];

/**
 * Checks cache lowering baselines and source files for schema validity, tolerance bounds,
 * and optional hit-ratio regression against a candidate measurement map.
 *
 * @param {{ root?: string, measuredBaselines?: Record<string, Record<string, number>> }} [options]
 */
export function checkCacheLoweringDiff(options = {}) {
  const root = options.root ?? repoRoot();
  const issues = [];
  const baselines = {};

  for (const rel of REQUIRED_CACHE_BASELINES) {
    const full = path.join(root, rel);
    if (!fs.existsSync(full)) {
      issues.push(`Missing cache replay baseline: ${rel}`);
      continue;
    }
    const parsed = JSON.parse(fs.readFileSync(full, "utf8"));
    if (parsed.schema !== "cache-replay-baseline@1") {
      issues.push(`Unexpected baseline schema in ${rel}: ${String(parsed.schema)}`);
      continue;
    }
    if (typeof parsed.tolerancePoints !== "number" || parsed.tolerancePoints > 5 || parsed.tolerancePoints < 0) {
      issues.push(`Invalid tolerancePoints in ${rel}: ${String(parsed.tolerancePoints)} (expected 0..5)`);
    }
    if (!parsed.hitRatio || typeof parsed.hitRatio !== "object" || Object.keys(parsed.hitRatio).length === 0) {
      issues.push(`Empty hitRatio map in ${rel}`);
      continue;
    }
    baselines[rel] = parsed;

    const measured = options.measuredBaselines?.[rel];
    if (measured) {
      for (const [role, expected] of Object.entries(parsed.hitRatio)) {
        const actual = measured[role];
        if (actual === undefined) {
          issues.push(`${rel}: role ${role} missing from measured replay`);
          continue;
        }
        const dropPoints = (expected - actual) * 100;
        if (dropPoints > parsed.tolerancePoints + 0.01) {
          issues.push(
            `${rel}: role ${role} dropped ${dropPoints.toFixed(1)} points (${(actual * 100).toFixed(1)}% vs ${(expected * 100).toFixed(1)}%)`,
          );
        }
      }
    }
  }

  for (const rel of CACHE_LOWERING_FILES) {
    const full = path.join(root, rel);
    if (!fs.existsSync(full)) {
      issues.push(`Missing cache lowering module: ${rel}`);
      continue;
    }
    const content = fs.readFileSync(full, "utf8");
    if (content.includes("opencode://")) {
      issues.push(`Forbidden legacy opencode:// reference in ${rel}`);
    }
    if (content.includes("ELECTRON_RUN_AS_NODE")) {
      issues.push(`Forbidden ELECTRON_RUN_AS_NODE reference in ${rel}`);
    }
  }

  return {
    ok: issues.length === 0,
    checkedBaselines: Object.keys(baselines).length,
    checkedLoweringFiles: CACHE_LOWERING_FILES.length,
    issues,
  };
}

/**
 * Runs upstream sync verification: branding scan, F1–F10 fork patch kit verification,
 * and §11 / §16.6 cache lowering diff checks.
 *
 * @param {{
 *   forkDir?: string,
 *   brandingRoots?: string[],
 *   root?: string,
 *   measuredBaselines?: Record<string, Record<string, number>>,
 * }} [options]
 */
export function verifyUpstreamSync(options = {}) {
  const issues = [];

  const branding = runBrandingScan({ roots: options.brandingRoots });
  if (!branding.ok) {
    for (const v of branding.violations) {
      issues.push(`[branding] ${v.file}:${v.line} ${v.reason}`);
    }
  }

  const patchSelfCheck = selfCheckPatchKit();
  if (!patchSelfCheck.ok) {
    for (const issue of patchSelfCheck.issues) {
      issues.push(`[patch-kit] ${issue}`);
    }
  }

  let forkVerify = null;
  if (options.forkDir) {
    forkVerify = verifyForkPatches(options.forkDir, { runBrandingScan: false });
    if (!forkVerify.ok) {
      for (const issue of forkVerify.issues) {
        issues.push(`[fork-patches] ${issue}`);
      }
    }
    const forkScan = scanDirectoryForBranding(options.forkDir);
    if (!forkScan.ok) {
      for (const v of forkScan.violations) {
        issues.push(`[fork-branding] ${v.file}:${v.line} ${v.reason}`);
      }
    }
  }

  const cacheLowering = checkCacheLoweringDiff({
    root: options.root,
    measuredBaselines: options.measuredBaselines,
  });
  if (!cacheLowering.ok) {
    for (const issue of cacheLowering.issues) {
      issues.push(`[cache-lowering] ${issue}`);
    }
  }

  return {
    ok: issues.length === 0,
    branding: { ok: branding.ok, scannedFiles: branding.scannedFiles },
    patchKit: { ok: patchSelfCheck.ok, count: patchSelfCheck.count },
    forkVerify: forkVerify ? { ok: forkVerify.ok, checkedPatches: forkVerify.checkedPatches } : null,
    cacheLowering: {
      ok: cacheLowering.ok,
      checkedBaselines: cacheLowering.checkedBaselines,
      checkedLoweringFiles: cacheLowering.checkedLoweringFiles,
    },
    issues,
  };
}

function parseArgs(argv) {
  let forkDir;
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--fork-dir" && argv[i + 1]) {
      forkDir = path.resolve(argv[++i]);
    } else if (arg === "--json") {
      json = true;
    }
  }
  return { forkDir, json };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"))) {
  const { forkDir, json } = parseArgs(process.argv.slice(2));
  const res = verifyUpstreamSync({ forkDir });
  if (json) {
    console.log(JSON.stringify(res, null, 2));
  } else if (!res.ok) {
    for (const issue of res.issues) console.error(`verify-upstream-sync: ${issue}`);
  } else {
    console.log(
      `verify-upstream-sync ok (branding=${res.branding.scannedFiles} files, patches=${res.patchKit.count}, cacheBaselines=${res.cacheLowering.checkedBaselines})`,
    );
  }
  if (!res.ok) process.exit(1);
}
