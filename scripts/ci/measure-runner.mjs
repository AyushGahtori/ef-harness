#!/usr/bin/env node
// What this runner is slow at: tests that run out of time are judged against these numbers, not against guesses.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const time = (work) => {
  const from = performance.now();
  work();
  return Math.round(performance.now() - from);
};

for (const [name, parent] of [["temp", os.tmpdir()], ["checkout drive", process.cwd()]]) {
  const folder = fs.mkdtempSync(path.join(parent, "ef-speed-"));
  const synced = time(() => {
    for (let i = 0; i < 200; i += 1) {
      const fd = fs.openSync(path.join(folder, `${i}`), "w");
      fs.writeSync(fd, "x".repeat(4096));
      fs.fsyncSync(fd);
      fs.closeSync(fd);
    }
  });
  const removed = time(() => fs.rmSync(folder, { recursive: true, force: true }));
  console.log(`::notice title=speed::${name}: 200 files written and flushed in ${synced} ms, removed in ${removed} ms`);
}
for (const [name, file, args] of [["git", "git", ["--version"]], ["node", process.execPath, ["-e", ""]], ["powershell", "powershell.exe", ["-NoProfile", "-Command", "exit 0"]]]) {
  console.log(`::notice title=speed::${name} started 5 times in ${time(() => { for (let i = 0; i < 5; i += 1) spawnSync(file, args, { windowsHide: true }); })} ms`);
}
console.log(`::notice title=speed::${os.availableParallelism()} cores, ${Math.round(os.totalmem() / 1e9)} GB`);
