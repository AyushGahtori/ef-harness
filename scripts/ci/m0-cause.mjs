#!/usr/bin/env node
// Why the M0 on-disk crash runs failed on a Windows computer: the two on-disk runs as they are now, then with each of the
// two named-pipe fixes taken out again, on this machine. It only reports, and puts the files back.
import { spawnSync } from "node:child_process";
import fs from "node:fs";

const probe = `
  const { replaySeed } = await import("./packages/sim/dist/index.js");
  const result = await replaySeed(80000, "disk");
  console.log(JSON.stringify(result.violations).slice(0, 600));
`;
const run = (label) => {
  const from = Date.now();
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", probe], { input: "", encoding: "utf8", timeout: 120_000 });
  console.log(`::notice title=m0::${label}: ${(child.stdout || child.stderr || String(child.error)).trim().slice(-600)} (${Date.now() - from} ms)`);
};
const without = (label, file, from, to) => {
  const before = fs.readFileSync(file, "utf8");
  if (!before.includes(from)) return console.log(`::warning::${label}: the text to take out is not in ${file}`);
  fs.writeFileSync(file, before.replace(from, to));
  try {
    run(label);
  } finally {
    fs.writeFileSync(file, before);
  }
};

run("as it is now");
without("without the PowerShell module path fix", "packages/ipc/dist/transport/windows-security.js", '!== "psmodulepath"', '!== ""');
without("without the stdin pipe hang fix", "packages/ipc/src/transport/windows-pipe-acl.ps1", "thread.Join(200)", "thread.Join(-1)");
without("with a PowerShell that takes 3 s longer to start", "packages/ipc/src/transport/windows-pipe-acl.ps1", '$ErrorActionPreference = "Stop"', '$ErrorActionPreference = "Stop"\nStart-Sleep -Seconds 3');
