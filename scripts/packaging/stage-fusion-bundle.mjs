#!/usr/bin/env node
import path from "node:path";
import { stageFusionResources } from "./lib/fusion-staging.mjs";
import { repoRoot } from "./lib/paths.mjs";

function parseArgs(argv) {
  let mode = "unsigned-dev";
  let outputRoot = path.join(repoRoot(), "node_modules", ".cache", "ef-harness-packaging", "fusion-resources");
  let nodeBin;
  let toolsDir;
  let appDir;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--release") mode = "release";
    else if (arg === "--unsigned-dev") mode = "unsigned-dev";
    else if ((arg === "--output" || arg === "--outputRoot") && argv[i + 1]) {
      outputRoot = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg === "--node-bin" && argv[i + 1]) {
      nodeBin = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg === "--app" && argv[i + 1]) {
      appDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg === "--tools-dir" && argv[i + 1]) {
      toolsDir = path.resolve(argv[i + 1]);
      i += 1;
    }
  }
  return { mode, outputRoot, nodeBin, toolsDir, appDir };
}

async function main() {
  const { mode, outputRoot, nodeBin, toolsDir, appDir } = parseArgs(process.argv.slice(2));
  const staged = await stageFusionResources(outputRoot, { mode, nodeBin, toolsDir, appDir });
  console.log(
    JSON.stringify(
      {
        ok: true,
        mode,
        resourcesRoot: staged.resourcesRoot,
        nodeVersion: staged.nodeInfo.version,
        tools: staged.toolVersions,
        daemonBytes: staged.daemonInfo.sizeBytes,
        nativeCount: staged.daemonInfo.nativeCount,
        manifestPath: staged.manifestPath,
      },
      null,
      2,
    ),
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exit(1);
});
