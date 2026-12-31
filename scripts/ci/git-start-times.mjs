// How long one start of git takes on Windows, by which git.exe is started. Use: node scripts/ci/git-start-times.mjs
// `Git\cmd\git.exe` and `Git\bin\git.exe` are launchers: they start the real one (`ucrt64` or `mingw64`) and wait for it.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const found = spawnSync("where.exe", ["git"], { encoding: "utf8" }).stdout.split(/\r?\n/).filter(Boolean);
console.log(`on PATH: ${found.join(", ")}`);
const root = path.dirname(path.dirname(found[0]));
const each = ["cmd", "bin", "mingw64\\bin", "ucrt64\\bin", "clangarm64\\bin"].map((dir) => `${dir}\\git.exe`).map((file) => path.join(root, file)).filter((file) => fs.existsSync(file));
const times = new Map(each.map((file) => [file, []]));
// In turns, so that a slow moment of the machine hits all of them.
for (let round = 0; round < 40; round += 1) {
  for (const file of each) {
    const from = performance.now();
    const run = spawnSync(file, ["rev-parse", "HEAD"], { windowsHide: true });
    if (run.status !== 0) throw new Error(`${file}: ${run.stderr}`);
    times.get(file).push(performance.now() - from);
  }
}
for (const [file, all] of times) console.log(`${file}: median ${all.sort((a, b) => a - b)[all.length >> 1].toFixed(1)} ms`);
