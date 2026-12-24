#!/usr/bin/env node
// Resumable sequential runner for release tests.
// Runs one file at a time with --maxWorkers=1 and EF_TEST_BUDGET=warn.
// Finished files (recorded in test-results/release/state.json) are never run twice.

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const REPO_ROOT = process.cwd();
const OUT_DIR = path.join(REPO_ROOT, "test-results", "release");
const STATE_PATH = path.join(OUT_DIR, "state.json");
const SUMMARY_PATH = path.join(OUT_DIR, "summary.tsv");

const EXCLUDED_SUBSTRINGS = [
  "whole-path.release",
  "whole-path-web.release",
  "bad-model.release",
];

// Hard wall-clock safety timeout per file (20 min > 900s testTimeout).
const FILE_WALL_TIMEOUT_MS = 20 * 60 * 1000;

function stripAnsi(s) {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\x1B\[[0-9;]*[A-Za-z]/g, "");
}

function getTestFiles() {
  const out = execFileSync(
    "git",
    ["ls-files", "*.release.test.*", ":!opencode"],
    { cwd: REPO_ROOT, encoding: "utf8" },
  );
  return out
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .filter((f) => !EXCLUDED_SUBSTRINGS.some((ex) => f.includes(ex)));
}

function loadState() {
  if (!fs.existsSync(STATE_PATH)) {
    return { results: {} };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
    return { results: parsed.results ?? {} };
  } catch (err) {
    console.error(`Failed to read ${STATE_PATH}: ${err.message}`);
    process.exit(2);
  }
}

function saveState(state, files) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const tmp = `${STATE_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, STATE_PATH);

  const lines = ["index\tstatus\texitCode\tdurationMs\tfile\tlog"];
  files.forEach((file, idx) => {
    const n = idx + 1;
    const r = state.results[file];
    if (r) {
      lines.push(
        `${n}\t${r.status}\t${r.exitCode ?? ""}\t${r.durationMs}\t${file}\t${r.logFile}`,
      );
    } else {
      lines.push(`${n}\tpending\t\t\t${file}\t`);
    }
  });
  fs.writeFileSync(SUMMARY_PATH, lines.join("\n") + "\n", "utf8");
}

function killTree(pid) {
  if (!pid) return;
  try {
    if (process.platform === "win32") {
      execFileSync("taskkill", ["/T", "/F", "/PID", String(pid)], {
        stdio: "ignore",
      });
    } else {
      process.kill(-pid, "SIGKILL");
    }
  } catch {
    // Process may already have exited.
  }
}

function parseArgs(argv) {
  const opts = {
    list: false,
    limit: Infinity,
    only: null,
    status: false,
    start: 1,
    end: Infinity,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--list") opts.list = true;
    else if (a === "--status") opts.status = true;
    else if (a === "--limit") opts.limit = Number(argv[++i]);
    else if (a === "--only") opts.only = argv[++i];
    else if (a === "--start") opts.start = Number(argv[++i]);
    else if (a === "--end") opts.end = Number(argv[++i]);
    else {
      console.error(`Unknown arg: ${a}`);
      process.exit(2);
    }
  }
  return opts;
}

function runOne(n, file, logPath) {
  return new Promise((resolve) => {
    const args = [
      "node_modules/vitest/vitest.mjs",
      "run",
      file,
      "--project",
      "release",
      "--maxWorkers=1",
      "--testTimeout=900000",
    ];
    const startedAt = new Date().toISOString();
    const startMs = Date.now();
    const logStream = fs.createWriteStream(logPath, { encoding: "utf8" });
    logStream.write(
      `=== RELEASE TEST #${n} ===\nFILE: ${file}\nSTART: ${startedAt}\nCMD: node ${args.join(" ")}\n\n`,
    );

    const env = {
      ...process.env,
      EF_TEST_BUDGET: "warn",
      NO_COLOR: "1",
      FORCE_COLOR: "0",
    };

    const child = spawn(process.execPath, args, {
      cwd: REPO_ROOT,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      // Elsewhere the whole group is ended by its leader, so the child has to lead one.
      detached: process.platform !== "win32",
    });

    let timedOut = false;
    let interrupted = false;

    const timer = setTimeout(() => {
      timedOut = true;
      logStream.write(
        `\n=== WALL TIMEOUT AFTER ${FILE_WALL_TIMEOUT_MS}ms ===\n`,
      );
      killTree(child.pid);
    }, FILE_WALL_TIMEOUT_MS);

    const onSigint = () => {
      interrupted = true;
      logStream.write(`\n=== INTERRUPTED BY SIGINT ===\n`);
      killTree(child.pid);
    };
    process.once("SIGINT", onSigint);

    const writeChunk = (chunk) => {
      logStream.write(stripAnsi(chunk.toString("utf8")));
    };
    child.stdout.on("data", writeChunk);
    child.stderr.on("data", writeChunk);

    child.on("close", (code, signal) => {
      clearTimeout(timer);
      process.removeListener("SIGINT", onSigint);
      const durationMs = Date.now() - startMs;
      const finishedAt = new Date().toISOString();
      const status = interrupted
        ? "interrupted"
        : timedOut
          ? "timeout"
          : code === 0
            ? "pass"
            : "fail";
      logStream.write(
        `\n=== END ===\nEND: ${finishedAt}\nDURATION_MS: ${durationMs}\nEXIT_CODE: ${code}\nSIGNAL: ${signal ?? ""}\nSTATUS: ${status}\n`,
      );
      logStream.end(() => {
        resolve({
          status,
          exitCode: code,
          signal: signal ?? null,
          durationMs,
          startedAt,
          finishedAt,
        });
      });
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      process.removeListener("SIGINT", onSigint);
      const durationMs = Date.now() - startMs;
      logStream.write(`\n=== SPAWN ERROR ===\n${err.stack || err.message}\n`);
      logStream.end(() => {
        resolve({
          status: "error",
          exitCode: null,
          signal: null,
          durationMs,
          startedAt,
          finishedAt: new Date().toISOString(),
          error: err.message,
        });
      });
    });
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const files = getTestFiles();
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const state = loadState();

  if (opts.list) {
    files.forEach((f, i) => console.log(`${i + 1}\t${f}`));
    return;
  }

  if (opts.status) {
    let pass = 0;
    let fail = 0;
    let timeout = 0;
    let pending = 0;
    for (const f of files) {
      const r = state.results[f];
      if (!r) pending++;
      else if (r.status === "pass") pass++;
      else if (r.status === "timeout") timeout++;
      else fail++;
    }
    console.log(
      `Total: ${files.length} | Pass: ${pass} | Fail: ${fail} | Timeout: ${timeout} | Pending: ${pending}`,
    );
    return;
  }

  let ran = 0;
  for (let i = 0; i < files.length; i++) {
    const n = i + 1;
    const file = files[i];
    if (n < opts.start || n > opts.end) continue;
    if (opts.only && !file.includes(opts.only)) continue;
    if (state.results[file]) {
      continue; // Never run a finished file twice.
    }
    if (ran >= opts.limit) break;

    const logFile = `test-results/release/${n}.log`;
    const logPath = path.join(OUT_DIR, `${n}.log`);
    console.log(`[${n}/${files.length}] RUN ${file}`);
    const res = await runOne(n, file, logPath);
    ran++;

    if (res.status === "interrupted") {
      console.log(`[${n}/${files.length}] INTERRUPTED ${file} (not saved)`);
      process.exit(130);
    }

    state.results[file] = {
      index: n,
      ...res,
      logFile,
    };
    saveState(state, files);

    const secs = (res.durationMs / 1000).toFixed(1);
    console.log(
      `[${n}/${files.length}] ${res.status.toUpperCase()} (${secs}s, exit=${res.exitCode}) ${file}`,
    );
  }

  saveState(state, files);
  const doneCount = Object.keys(state.results).length;
  const passCount = Object.values(state.results).filter(
    (r) => r.status === "pass",
  ).length;
  const failCount = doneCount - passCount;
  console.log(
    `Done: ${doneCount}/${files.length} | Pass: ${passCount} | Fail/Timeout: ${failCount} | Ran this invocation: ${ran}`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
