#!/usr/bin/env node
import path from "node:path";
import { auditFusionBundle } from "./lib/asar-audit.mjs";
import { repoRoot } from "./lib/paths.mjs";

function parseArgs(argv) {
  let target = path.join(repoRoot(), "node_modules", ".cache", "ef-harness-packaging", "fusion-resources");
  let requireCli = true;
  let cliPath;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--target" && argv[i + 1]) {
      target = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg === "--no-cli") {
      requireCli = false;
    } else if (arg === "--cli" && argv[i + 1]) {
      cliPath = path.resolve(argv[i + 1]);
      i += 1;
    } else if (!arg.startsWith("-")) {
      target = path.resolve(arg);
    }
  }
  return { target, requireCli, cliPath };
}

function main() {
  const { target, requireCli, cliPath } = parseArgs(process.argv.slice(2));
  const result = auditFusionBundle(target, { requireCli, cliPath });
  if (!result.ok) {
    for (const issue of result.issues) {
      console.error(`audit-fusion: ${issue}`);
    }
    process.exit(1);
  }
  console.log(`audit-fusion ok (${result.resourcesRoot})`);
}

main();
