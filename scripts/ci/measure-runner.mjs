#!/usr/bin/env node
// What this runner is slow at: tests that run out of time are judged against these numbers, not against guesses.
import { spawn, spawnSync } from "node:child_process";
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
// A folder another process still stands in, for one second: does rmSync with retries wait for it, or fail at once?
const held = fs.mkdtempSync(path.join(os.tmpdir(), "ef-held-"));
const holder = spawn(process.execPath, ["-e", "process.stdout.write('up'); setTimeout(() => {}, 1000)"], { cwd: held, stdio: ["ignore", "pipe", "ignore"] });
await new Promise((resolve) => holder.stdout.once("data", resolve));
let outcome = "removed";
const waited = time(() => {
  try {
    fs.rmSync(held, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  } catch (error) {
    outcome = `failed with ${error.code}`;
  }
});
holder.kill();
const again = fs.mkdtempSync(path.join(os.tmpdir(), "ef-held-"));
const second = spawn(process.execPath, ["-e", "process.stdout.write('up'); setTimeout(() => {}, 1000)"], { cwd: again, stdio: ["ignore", "pipe", "ignore"] });
await new Promise((resolve) => second.stdout.once("data", resolve));
const from = performance.now();
const asyncOutcome = await fs.promises.rm(again, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }).then(() => "removed", (error) => `failed with ${error.code}`);
console.log(`::notice title=speed::the async rm of a folder in use for 1 s: ${asyncOutcome} after ${Math.round(performance.now() - from)} ms`);
second.kill();
console.log(`::notice title=speed::rmSync of a folder in use for 1 s: ${outcome} after ${waited} ms (node ${process.version})`);
// And a real git folder, whose object files are read only.
const repo = fs.mkdtempSync(path.join(os.tmpdir(), "ef-repo-"));
fs.writeFileSync(path.join(repo, "a.txt"), "a");
for (const args of [["init", "-q"], ["add", "-A"], ["-c", "user.name=ci", "-c", "user.email=ci@example.invalid", "commit", "-qm", "a"]]) spawnSync("git", args, { cwd: repo, windowsHide: true });
let removal = "removed";
try {
  fs.rmSync(repo, { recursive: true, force: true });
} catch (error) {
  removal = `failed with ${error.code}`;
}
console.log(`::notice title=speed::rmSync of a git folder: ${removal}`);
console.log(`::notice title=speed::${os.availableParallelism()} cores, ${Math.round(os.totalmem() / 1e9)} GB`);
