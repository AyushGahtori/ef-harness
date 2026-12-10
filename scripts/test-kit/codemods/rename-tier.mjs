#!/usr/bin/env node
// Codemod (plan section 7.3): applies the tier suffix from the inventory.
//   proposed_label MOVE-RELEASE   -> <name>.release.test.<ext>
//   proposed_label REWRITE-SYSTEM -> <name>.system.test.<ext>
//   node scripts/test-kit/codemods/rename-tier.mjs [--paths <glob>] [--apply]
// Dry run by default. Renames only; the file content is not rewritten. Reads docs/test-migration/inventory.csv.
// The `--paths` glob matches the OLD path. Uses fs.rename (no git commands).
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT, matchesAnyGlob, parseFlags, readInventory } from "../lib.mjs";

const TIER_BY_LABEL = { "MOVE-RELEASE": "release", "REWRITE-SYSTEM": "system" };

// New posix path for a file that needs the tier suffix, or null when it needs none.
export function targetName(file, label) {
  const tier = TIER_BY_LABEL[label];
  if (!tier) return null;
  const m = /^(.*)\.test\.([cm]?[jt]sx?)$/.exec(path.posix.basename(file));
  if (!m) return null;
  if (new RegExp(`\\.${tier}$`).test(m[1])) return null; // already suffixed
  const dir = path.posix.dirname(file);
  const name = `${m[1]}.${tier}.test.${m[2]}`;
  return dir === "." ? name : `${dir}/${name}`;
}

export function planRenames(rows, globs = []) {
  const plans = [];
  for (const r of rows) {
    if (!matchesAnyGlob(r.path, globs)) continue;
    const to = targetName(r.path, r.proposed_label);
    if (to) plans.push({ from: r.path, to, label: r.proposed_label });
  }
  return plans;
}

function main() {
  const argv = process.argv.slice(2);
  const flags = parseFlags(argv, ["paths"]);
  const apply = flags.has("apply");
  const plans = planRenames(readInventory(), flags.values.paths ?? []);
  let done = 0;
  let skipped = 0;
  for (const p of plans) {
    const fromAbs = path.join(ROOT, p.from);
    const toAbs = path.join(ROOT, p.to);
    if (!fs.existsSync(fromAbs)) {
      console.log(`SKIP    ${p.from}: source is missing`);
      skipped++;
      continue;
    }
    if (fs.existsSync(toAbs)) {
      console.log(`FLAG    ${p.from} -> ${p.to}: target already exists`);
      skipped++;
      continue;
    }
    console.log(`${apply ? "RENAME  " : "would   "} ${p.from} -> ${p.to}  [${p.label}]`);
    if (apply) {
      fs.renameSync(fromAbs, toAbs);
      done++;
    }
  }
  console.log(`\nrename-tier: mode=${apply ? "APPLY" : "dry-run"}; planned=${plans.length}; renamed=${done}; skipped=${skipped}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
