#!/usr/bin/env node
// Prints the matrix of the Windows proof for this run as GitHub step outputs: every group, or the one that was asked for
// by hand or by a line "only: <group>[,<group>]" in .github/windows-proof-trigger.
import fs from "node:fs";

const groups = ["sandbox-guard", "key-storage", "launchers", "installer", "windows-other", "whole-path", "whole-path-web", "bad-model", "release-proof", "speed", "desktop-smoke", "fast", "one-at-a-time"];
const all = [...groups.map((shard) => ({ shard, part: "" })), ...["system", "release"].flatMap((shard) => [1, 2, 3, 4].map((n) => ({ shard, part: `${n}/4` })))];
const line = /^only:\s*(\S+)\s*$/m.exec(fs.readFileSync(".github/windows-proof-trigger", "utf8"));
const only = process.argv[2] || line?.[1] || "";
// Several groups may be asked for, separated by commas.
const asked = only.split(",");
// "system:3/4" asks for one part of a group that has parts.
const include = only === "" ? all : all.filter((entry) => asked.includes(entry.shard) || asked.includes(`${entry.shard}:${entry.part}`));
if (include.length === 0) {
  console.error(`no group is called ${only}`);
  process.exit(1);
}
console.log(`matrix=${JSON.stringify({ include })}`);
console.log(`only=${only}`);
