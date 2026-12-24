#!/usr/bin/env node
// Says where one slow test spends its time on this runner: every git command it starts, how long each took, and the
// longest stretches with no git at all. It only reports; the test's own verdict comes from its shard.
//   node scripts/ci/trace-slow.mjs <test file>
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const trace = path.join(os.tmpdir(), `ef-trace-${process.pid}.jsonl`);
const run = spawnSync(process.execPath, ["node_modules/vitest/vitest.mjs", "run", "--project", "system", process.argv[2], "--testTimeout=240000"], {
  env: { ...process.env, GIT_TRACE2_EVENT: trace },
  encoding: "utf8",
});
console.log(run.stdout.split("\n").filter((line) => /✓|×|Tests |Duration/.test(line)).join("\n"));
const commands = new Map();
for (const line of fs.existsSync(trace) ? fs.readFileSync(trace, "utf8").split("\n") : []) {
  if (!line) continue;
  const event = JSON.parse(line);
  if (event.event === "start") commands.set(event.sid, { at: Date.parse(event.time), name: event.argv.slice(1).join(" ").slice(0, 100), ms: null });
  const command = commands.get(event.sid);
  if (command && event.event === "exit") command.ms = Math.round(event.t_abs * 1000);
}
const list = [...commands.values()].sort((a, b) => a.at - b.at);
const total = list.reduce((sum, command) => sum + (command.ms ?? 0), 0);
console.log(`${list.length} git commands, ${total} ms inside git`);
for (const command of [...list].sort((a, b) => (b.ms ?? Infinity) - (a.ms ?? Infinity)).slice(0, 8)) console.log(`slow  ${command.ms ?? "never ended"} ms  git ${command.name}`);
const gaps = list.slice(1).map((command, i) => ({ ms: command.at - list[i].at - (list[i].ms ?? 0), after: list[i].name, before: command.name }));
for (const gap of gaps.sort((a, b) => b.ms - a.ms).slice(0, 8)) console.log(`quiet ${gap.ms} ms  between git ${gap.after}  and  git ${gap.before}`);
