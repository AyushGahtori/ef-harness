// Which programs a slow test starts, and how long each takes. Use: node scripts/ci/spawn-times.mjs <test file> [...]
// `--group <part> <folder>` runs a part of the system tier for two minutes instead, and tells what the test that works in
// a folder of that name waited for, and what the other tests did meanwhile.
// It runs vitest with this same file loaded first in every process: there it times the children and writes a line for each.
import childProcess, { spawnSync } from "node:child_process";
import fs from "node:fs";
import { Session } from "node:inspector";
import { createRequire, syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const self = fileURLToPath(import.meta.url);
const log = process.env.EF_SPAWN_LOG;

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === self) (process.argv[2] === "--group" ? group : report)(process.argv.slice(2));
else if (log) record();

function record() {
  // A CPU profile of the process, to say what ran while no program did.
  const session = new Session();
  session.connect();
  session.post("Profiler.enable");
  session.post("Profiler.start");
  const began = Date.now();
  let kept = false;
  const keep = () => {
    if (kept) return;
    kept = true;
    session.post("Profiler.stop", (_error, result) => result && fs.writeFileSync(`${log}.${process.pid}.json`, JSON.stringify({ began, ...result.profile })));
  };
  // Vitest stops its workers hard on Windows, so the end is too late: the first 20 seconds are kept.
  setTimeout(keep, 20_000).unref();
  process.once("exit", keep);
  const name = (file, args) => {
    const words = Array.isArray(args) ? args.map(String) : [];
    const base = path.basename(String(file)).replace(/\.(exe|cmd)$/i, "");
    // git's options before its command say nothing here.
    if (/^cmd$/i.test(base)) return `cmd ${words.slice(3).join(" ")}`.slice(0, 110);
    const shown = base === "git" ? words.filter((word, at) => !(word === "-c" || word === "-C" || words[at - 1] === "-c" || words[at - 1] === "-C")).slice(0, 2) : words.slice(0, 3);
    return `${base} ${shown.join(" ")}`.replace(/\s+/g, " ").slice(0, 110);
  };
  const write = (from, what, how, cwd) => fs.appendFileSync(log, `${JSON.stringify({ pid: process.pid, from, to: Date.now(), what, how, cwd })}\n`);
  for (const fn of ["spawnSync", "execFileSync", "execSync"]) {
    const real = childProcess[fn];
    childProcess[fn] = (file, args, ...rest) => {
      const from = Date.now();
      try {
        return real(file, args, ...rest);
      } finally {
        write(from, name(file, args), "waits", `${rest[0]?.cwd ?? ""} ${(Array.isArray(args) ? args : []).join(" ")}`.slice(0, 200));
      }
    };
  }
  const spawn = childProcess.ChildProcess.prototype.spawn;
  childProcess.ChildProcess.prototype.spawn = function (options) {
    const from = Date.now();
    // A helper that stays never writes the line below, so its start is written on its own.
    if (!/git(\.exe)?$/i.test(options.file)) fs.appendFileSync(log, `${JSON.stringify({ pid: process.pid, from, to: from, what: name(options.file, options.args?.slice(1)), how: "started" })}\n`);
    this.once("exit", () => write(from, name(options.file, options.args?.slice(1)), "beside", `${options.cwd ?? ""} ${(options.args ?? []).join(" ")}`.slice(0, 200)));
    return spawn.call(this, options);
  };
  syncBuiltinESMExports();
}

async function group([, part, folder]) {
  const root = path.resolve(path.dirname(self), "..", "..");
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ef-spawns-")), "log.jsonl");
  const env = { ...process.env, EF_SPAWN_LOG: out, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import ${pathToFileURL(self).href}`.trim() };
  const run = childProcess.spawn(process.execPath, [path.join(root, "scripts", "ci", "run-shard.mjs"), "system", part], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
  let said = "";
  for (const pipe of [run.stdout, run.stderr]) pipe.on("data", (chunk) => (said += chunk));
  await Promise.race([new Promise((resolve) => run.once("exit", resolve)), new Promise((resolve) => setTimeout(resolve, Number(process.env.EF_GROUP_MS ?? 120_000)))]);
  if (run.exitCode === null) {
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(run.pid), "/T", "/F"]);
    else process.kill(-run.pid, "SIGKILL");
  }
  const all = fs.readFileSync(out, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)).sort((a, b) => a.from - b.from);
  const pid = all.find((row) => row.cwd?.includes(folder))?.pid;
  const own = all.filter((row) => row.pid === pid && row.how !== "started");
  const first = own.findIndex((row) => row.cwd?.includes(folder));
  const zero = own[first]?.from ?? 0;
  console.log(said.split("\n").filter((line) => /[✓×❯] /.test(line) && / \d{5,}ms/.test(line)).join("\n"));
  setTimeout(() => process.exit(0), 5_000).unref();
  console.log(`process ${pid}: what took 250 ms or more, and every stretch of 250 ms without a program (ms since the test's first program)`);
  if (pid === undefined) process.exit(1);
  let end = zero;
  for (const row of own.slice(first)) {
    if (row.from - zero > 60_000) break;
    if (row.from - end >= 250) console.log(`  ${String(end - zero).padStart(6)}  ${String(row.from - end).padStart(6)} ms  nothing ran`);
    if (row.to - row.from >= 250) console.log(`  ${String(row.from - zero).padStart(6)}  ${String(row.to - row.from).padStart(6)} ms  ${row.how}  ${row.what}`);
    end = Math.max(end, row.to);
  }
  console.log("per 5 seconds: programs this test started and their mean time; programs the others ran at the time");
  for (let at = 0; at < 60_000; at += 5_000) {
    const during = (row) => row.from < zero + at + 5_000 && row.to >= zero + at && row.how !== "started";
    const git = own.filter((row) => row.from >= zero + at && row.from < zero + at + 5_000 && row.what.startsWith("git "));
    const others = new Map();
    for (const row of all) if (row.pid !== pid && during(row)) others.set(row.what.split(" ").slice(0, 2).join(" ").slice(0, 60), (others.get(row.what.split(" ").slice(0, 2).join(" ").slice(0, 60)) ?? 0) + 1);
    const mean = git.length > 0 ? Math.round(git.reduce((sum, row) => sum + row.to - row.from, 0) / git.length) : 0;
    console.log(`  ${String(at / 1000).padStart(3)} s  ${git.length} git, ${mean} ms each   others: ${[...others].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([what, n]) => `${n} ${what}`).join(", ")}`);
  }
}

function report(files) {
  const root = path.resolve(path.dirname(self), "..", "..");
  const require = createRequire(path.join(root, "package.json"));
  const vitest = path.join(path.dirname(require.resolve("vitest/package.json")), "vitest.mjs");
  for (const file of files) {
    const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ef-spawns-")), "log.jsonl");
    const env = { ...process.env, EF_SPAWN_LOG: out, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import ${pathToFileURL(self).href}`.trim() };
    const run = spawnSync(process.execPath, [vitest, "run", file], { cwd: root, env, encoding: "utf8", maxBuffer: 1 << 28 });
    console.log(`\n===== ${file}`);
    console.log(`${run.stdout ?? ""}\n${run.stderr ?? ""}`.split("\n").filter((line) => /[✓×]|^\s*\w*Error:|timed out/.test(line)).slice(0, 24).join("\n"));
    const all = (fs.existsSync(out) ? fs.readFileSync(out, "utf8") : "").split("\n").filter(Boolean).map((line) => JSON.parse(line));
    // The test's own process: the one with the most children.
    const count = new Map();
    for (const row of all) count.set(row.pid, (count.get(row.pid) ?? 0) + 1);
    const pid = [...count].sort((a, b) => b[1] - a[1])[0]?.[0];
    const starts = all.filter((row) => row.pid === pid && row.how === "started").sort((a, b) => a.from - b.from);
    const rows = all.filter((row) => row.pid === pid && row.how !== "started").sort((a, b) => a.from - b.from);
    if (rows.length === 0) continue;
    let covered = 0;
    let end = rows[0].from;
    const gaps = [];
    for (const row of rows) {
      if (row.from > end) gaps.push({ ms: row.from - end, before: row.what, at: end - rows[0].from });
      covered += Math.max(0, row.to - Math.max(end, row.from));
      end = Math.max(end, row.to);
    }
    console.log(`${rows.length} programs in ${end - rows[0].from} ms; at least one running for ${covered} ms`);
    const kinds = new Map();
    for (const row of rows) {
      const key = row.what.split(" ").slice(0, 2).join(" ");
      const kind = kinds.get(key) ?? { n: 0, ms: 0, max: 0 };
      kinds.set(key, { n: kind.n + 1, ms: kind.ms + row.to - row.from, max: Math.max(kind.max, row.to - row.from) });
    }
    console.log("by program (times of programs running side by side add up):");
    for (const [key, kind] of [...kinds].sort((a, b) => b[1].ms - a[1].ms).slice(0, 25)) console.log(`  ${String(kind.ms).padStart(6)} ms  ${String(kind.n).padStart(4)} x  longest ${String(kind.max).padStart(5)}  ${key}`);
    console.log("started beside the rest in the first 12 seconds:");
    for (const row of starts.filter((start) => start.from - rows[0].from < 12_000)) console.log(`  ${String(row.from - rows[0].from).padStart(6)} ms  ${row.what}`);
    console.log("the longest single ones:");
    for (const row of [...rows].sort((a, b) => b.to - b.from - (a.to - a.from)).slice(0, 15)) console.log(`  ${String(row.to - row.from).padStart(6)} ms at ${String(row.from - rows[0].from).padStart(6)}  ${row.how}  ${row.what}`);
    console.log("the longest stretches with no program running, and what came next:");
    for (const gap of gaps.sort((a, b) => b.ms - a.ms).slice(0, 12)) {
      console.log(`  ${String(gap.ms).padStart(6)} ms at ${String(gap.at).padStart(6)}  then ${gap.before}`);
      if (gap.ms >= (process.env.EF_GAP_MS ?? 400)) for (const line of ranBetween(`${out}.${pid}.json`, rows[0].from + gap.at, rows[0].from + gap.at + gap.ms)) console.log(`            ${line}`);
    }
  }
}

/** What the process did between two moments: the functions with the most own time, and the project's code that called them. */
function ranBetween(file, from, to) {
  if (!fs.existsSync(file)) return ["(no profile)"];
  const profile = JSON.parse(fs.readFileSync(file, "utf8"));
  const nodes = new Map(profile.nodes.map((node) => [node.id, node]));
  for (const node of profile.nodes) for (const child of node.children ?? []) nodes.get(child).parent = node;
  const place = ({ callFrame: at }) => `${at.functionName || "(anonymous)"} ${at.url.replace(/^.*?(node_modules|packages|apps)[\\/]/, "$1/").replace(/\?.*/, "")}:${at.lineNumber + 1}`;
  const spent = new Map();
  let now = profile.startTime;
  profile.samples.forEach((id, index) => {
    now += profile.timeDeltas[index];
    const wall = profile.began + (now - profile.startTime) / 1000;
    if (wall < from || wall > to) return;
    const node = nodes.get(id);
    let caller = node;
    while (caller && (!/[\\/](packages|apps)[\\/]/.test(caller.callFrame.url) || /node_modules/.test(caller.callFrame.url))) caller = caller.parent;
    const key = `${place(node)}${caller && caller !== node ? `  <- ${place(caller)}` : ""}`;
    spent.set(key, (spent.get(key) ?? 0) + (profile.timeDeltas[index + 1] ?? 0) / 1000);
  });
  return [...spent].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([key, ms]) => `${ms.toFixed(0).padStart(5)} ms  ${key}`);
}
