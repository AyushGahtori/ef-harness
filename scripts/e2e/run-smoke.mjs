#!/usr/bin/env node
// Wave 5 live smoke driver (VISION-TO-PRODUCT-PLAN P3.3). Drives real harnessd processes over their named pipes on
// scratch profiles and fixture repos. Scenarios: greenfield, brownfield, resume (kill + restart + second project).
//
//   node scripts/e2e/run-smoke.mjs [--scenario greenfield|brownfield|resume|all] [--runs N] [--dry-run] [--help]
//
//   --scenario   which scenario to run (default all)
//   --runs N     repeat the chosen scenarios N times, each from a fresh scratch profile (default 1)
//   --dry-run    run everything that needs no model: fixtures, X-Ray, kill/restart/restore on a planned project,
//                two projects at once. build.start and the change request are skipped.
//   --help       usage and the manual GUI checklist
//
// Provider key: read ONLY from the process env var EF_E2E_PROVIDER_KEY (provider name from EF_E2E_PROVIDER,
// default "deepseek"). It goes straight into connections.saveKey over the pipe. It is never written to disk or to
// logs, and every line this driver prints is passed through redact() first.
//
// Isolation: each run uses its own temp profile (EF_HARNESS_PROFILE), its own pipe (EF_HARNESS_PIPE with a random
// suffix) and its own fixture repos. Daemons are children of this process. RAM is summed over the process trees
// rooted at the daemon pids this process spawned, found from parent-pid links (never by process name). Only pids
// this driver spawned are ever killed.
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  LOCALCRAFT_IDEA_PROMPT,
  LOCALCRAFT_OWNER_SPEC,
  answerDiscoveryQuestion,
  scoreOwnerAnswerFidelity,
} from "./owner-simulator.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const HARNESSD = pathToFileURL(path.join(REPO, "apps/daemon/dist/bootstrap/harnessd-main.js")).href;
const IPC = pathToFileURL(path.join(REPO, "packages/ipc/dist/index.js")).href;
const BS = String.fromCharCode(92);

const SCENARIOS = ["greenfield", "brownfield", "resume", "big-nextjs"];
const HELP = `run-smoke.mjs: Wave 5 live smoke (P3.3). Usage:

  node scripts/e2e/run-smoke.mjs [--scenario greenfield|brownfield|resume|all] [--runs N] [--dry-run]

  greenfield  empty fixture, discovery, plan, two parallel build tasks, merge queue idle
  brownfield  fixture with pre-existing test debt; X-Ray baseline, change request, baseline-aware build, verified merge
  resume      kill harnessd (own pid only) mid-build or on a planned project, restart on the same profile,
              check restore, welcome-back Resume, and a second concurrent project
  --dry-run   no model calls: everything except the change request and build.start
  Key: set EF_E2E_PROVIDER_KEY in the environment only. It is never written to disk or logs.

Automated assertions are printed in the results table. GUI-only checks are NOT asserted here; check them by hand:
  [ ] Reef stage renders the workers and the Head with no layout overflow (greenfield, during build)
  [ ] Swarm / Board / Canvas panels update live while the build runs (greenfield)
  [ ] X-Ray panel opens and lists the baseline debt for the brownfield repo (brownfield)
  [ ] "Restored from HH:MM" header appears after restart, and the mid-sentence resume is offered (resume)
  [ ] Welcome-back "Resume" prompt is visible and blocks dispatch until clicked (resume, full run)
  [ ] Second project shows its own notification and the sidebar badge; clicking it jumps to that project (resume)
  [ ] Tray icon stays alive after closing the window mid-build; reopen from tray (resume)
  [ ] Preview and point-to-fix work on the built greenfield app; /ship opens a PR (greenfield, full run)
`;

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  process.stdout.write(HELP);
  process.exit(0);
}
const DRY_RUN = args.includes("--dry-run");
function argValue(name, fallback) {
  const i = args.indexOf(name);
  if (i < 0) return fallback;
  const v = args[i + 1];
  if (v === undefined || v.startsWith("--")) throw new Error(`${name} needs a value`);
  return v;
}
const SCENARIO_ARG = argValue("--scenario", "all");
if (SCENARIO_ARG !== "all" && !SCENARIOS.includes(SCENARIO_ARG)) {
  throw new Error(`--scenario must be greenfield, brownfield, resume, big-nextjs or all (got ${SCENARIO_ARG})`);
}
const CHOSEN = SCENARIO_ARG === "all" ? ["greenfield", "brownfield", "resume"] : [SCENARIO_ARG];
const RUNS = (() => {
  const n = Number(argValue("--runs", "1"));
  if (!Number.isInteger(n) || n < 1 || n > 20) throw new Error("--runs takes an integer 1..20");
  return n;
})();
const PROVIDER_KEY = process.env.EF_E2E_PROVIDER_KEY ?? "";
const PROVIDER = process.env.EF_E2E_PROVIDER ?? "deepseek";
const EFFORT_ARG = (argValue("--effort", process.env.EF_E2E_EFFORT ?? "") || "").trim().toLowerCase();
const VALID_EFFORTS = new Set(["off", "low", "medium", "high", "max"]);
if (EFFORT_ARG && !VALID_EFFORTS.has(EFFORT_ARG)) {
  throw new Error(`--effort must be off, low, medium, high, or max (got ${EFFORT_ARG})`);
}
const MODEL_ARG = (argValue("--model", process.env.EF_E2E_MODEL ?? "") || "").trim();
const BUDGET_USD_ARG = argValue("--cap", process.env.EF_E2E_BUDGET_USD ?? "");
const BUDGET_USD = BUDGET_USD_ARG ? Number(BUDGET_USD_ARG) : null;
if (BUDGET_USD !== null && (!Number.isFinite(BUDGET_USD) || BUDGET_USD <= 0)) {
  throw new Error(`--cap must be a positive USD number (got ${BUDGET_USD_ARG})`);
}
const STEP_TIMEOUT_MS = Number(process.env.EF_E2E_STEP_TIMEOUT_MIN ?? 30) * 60_000;
const BUILD_TIMEOUT_MS = Number(process.env.EF_E2E_BUILD_TIMEOUT_MIN ?? 60) * 60_000;
const XRAY_TIMEOUT_MS = 10 * 60_000;
/** Task states that mean an agent is working (used for the parallelism count). */
const ACTIVE_STATES = new Set(["LEASED", "CODING", "STATIC_AUDIT", "CLEAN_VERIFY"]);
/** Methods that take an op id in their params (mutating or retry-deduped on the daemon side). */
const OP_ID_METHODS = new Set([
  "project.create",
  "discovery.autopilot",
  "plan.approveStart",
  "build.start",
  "build.resume",
  "daemon.shutdown",
]);

/** Every output line goes through here so the provider key never reaches stdout or stderr. */
function redact(text) {
  let out = String(text);
  if (PROVIDER_KEY.length > 0) out = out.split(PROVIDER_KEY).join("[REDACTED]");
  return out;
}
function log(msg) {
  process.stdout.write(`${redact(msg)}\n`);
}
function errText(error) {
  return redact(error instanceof Error ? error.message : String(error));
}
function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
async function waitFor(pred, ms, label) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (pred()) return;
    await sleep(500);
  }
  throw new Error(`timed out waiting for ${label}`);
}

// ---------- process tree and RAM ----------

/** One PowerShell call: every process with its parent pid, working set (bytes) and command line. */
function listProcesses() {
  const ps = spawnSync(
    "powershell",
    [
      "-NoProfile",
      "-Command",
      "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,WorkingSetSize,CommandLine | ConvertTo-Json -Compress",
    ],
    { encoding: "utf8", windowsHide: true, maxBuffer: 64 * 1024 * 1024 },
  );
  if (ps.status !== 0) throw new Error(`process listing failed: ${redact(ps.stderr ?? "")}`);
  const raw = JSON.parse(ps.stdout.trim() || "[]");
  return Array.isArray(raw) ? raw : [raw];
}

/** Pids of the process tree rooted at `rootPid` (root included), from the parent-pid links of `procs`. */
function descendantsOf(procs, rootPid) {
  const children = new Map();
  for (const p of procs) {
    const list = children.get(p.ParentProcessId) ?? [];
    list.push(p.ProcessId);
    children.set(p.ParentProcessId, list);
  }
  const seen = new Set([rootPid]);
  const queue = [rootPid];
  while (queue.length > 0) {
    const pid = queue.shift();
    for (const child of children.get(pid) ?? []) {
      if (!seen.has(child)) {
        seen.add(child);
        queue.push(child);
      }
    }
  }
  return seen;
}

/** Samples the working set of the process trees under `rootsFn()` once per second until stop() is called. */
function startRamSampler(rootsFn) {
  const samples = [];
  let busy = false;
  let peakTreePids = 0;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    try {
      const roots = rootsFn();
      if (roots.length === 0) return;
      const procs = listProcesses();
      const tree = new Set();
      for (const root of roots) for (const pid of descendantsOf(procs, root)) tree.add(pid);
      peakTreePids = Math.max(peakTreePids, tree.size);
      let bytes = 0;
      for (const p of procs) if (tree.has(p.ProcessId)) bytes += Number(p.WorkingSetSize) || 0;
      samples.push({ mb: bytes / (1024 * 1024) });
    } catch {
      samples.push({ mb: NaN });
    } finally {
      busy = false;
    }
  }, 1000);
  return {
    stop() {
      clearInterval(timer);
      const valid = samples.filter((s) => Number.isFinite(s.mb));
      const peak = valid.reduce((m, s) => Math.max(m, s.mb), 0);
      const avg = valid.length ? valid.reduce((a, s) => a + s.mb, 0) / valid.length : 0;
      return { samples: samples.length, validSamples: valid.length, peakMb: peak, avgMb: avg, peakProcs: peakTreePids };
    },
  };
}

// ---------- real-state counters (compared before and after each run) ----------

function countFiles(dir) {
  if (!fs.existsSync(dir)) return 0;
  let n = 0;
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else n += 1;
    }
  };
  walk(dir);
  return n;
}

function realStateSnapshot() {
  const home = os.homedir();
  const appData = process.env.APPDATA ?? path.join(home, "AppData", "Roaming");
  const efState = path.join(home, ".local", "state", "ef-harness");
  const appDirs = fs.existsSync(appData) ? fs.readdirSync(appData).filter((name) => name.startsWith("com.efharness.")) : [];
  let appFiles = 0;
  for (const name of appDirs) appFiles += countFiles(path.join(appData, name));
  return { efStateFiles: countFiles(efState), appDataDirs: appDirs.length, appDataFiles: appFiles };
}

// ---------- git fixtures ----------

function git(cwd, argv) {
  const r = spawnSync("git", ["-c", "user.email=e2e@example.invalid", "-c", "user.name=e2e", ...argv], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  });
  if (r.status !== 0) throw new Error(`git ${argv[0]} failed: ${redact(r.stderr || r.stdout)}`);
  return r.stdout.trim();
}

function commitAll(dir, message) {
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", message]);
  return git(dir, ["rev-parse", "HEAD"]);
}

/** Greenfield: an empty repo with one README (no code yet). */
function makeGreenfieldFixture(dir) {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, ["init", "-q", "-b", "main"]);
  fs.writeFileSync(path.join(dir, "README.md"), "# Totals fixture\n\nTiny greenfield repo for the EF Harness smoke.\n");
  return commitAll(dir, "chore: fixture");
}

/**
 * Brownfield: existing code with pre-existing debt. The "legacy rounding" test fails on main before any change, and
 * src/totals.js carries an unused variable (lint debt). A baseline-aware gate must ignore both and block only new
 * regressions.
 */
function makeBrownfieldFixture(dir) {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, ["init", "-q", "-b", "main"]);
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.mkdirSync(path.join(dir, "test"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "src", "totals.js"),
    "// pre-existing lint debt: unused variable below\nconst legacyUnused = 1;\nexport function totals(rows) {\n  return rows.reduce((a, r) => a + r.amount, 0);\n}\n",
  );
  fs.writeFileSync(
    path.join(dir, "test", "totals.test.js"),
    [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'import { totals } from "../src/totals.js";',
      'test("sums amounts", () => assert.equal(totals([{ amount: 2 }, { amount: 3 }]), 5));',
      '// pre-existing debt, fails on main before any change:',
      'test("legacy rounding", () => assert.equal(totals([{ amount: 0.1 }, { amount: 0.2 }]), 0.3));',
      "",
    ].join("\n"),
  );
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "totals-fixture", version: "0.0.0", type: "module", scripts: { test: "node --test" } }, null, 2) + "\n",
  );
  fs.writeFileSync(path.join(dir, "README.md"), "# Totals (brownfield fixture)\n\nExisting repo with pre-existing test and lint debt.\n");
  return commitAll(dir, "chore: brownfield fixture with pre-existing debt");
}

function worktreeCount(dir) {
  return git(dir, ["worktree", "list", "--porcelain"]).split(/\r?\n/).filter((l) => l.startsWith("worktree ")).length;
}

// ---------- daemon and pipe ----------

async function startDaemon(profile, suffix) {
  const env = {
    ...process.env,
    EF_HARNESS_PROFILE: profile,
    EF_HARNESS_PIPE: `${BS}${BS}.${BS}pipe${BS}${suffix}`,
    EF_HARNESS_IDLE_MS: "3600000",
    EF_BUILD_ACTIVITY_FILE: path.join(profile, "build-activity.json"),
  };
  // main() is called explicitly; importing the module does not self-start (argv[1] check).
  const code = `const m = await import(${JSON.stringify(HARNESSD)}); await m.main(process.env);`;
  // EF_E2E_PACKAGED=<resources/harnessd> drives the service exactly as the installer ships it, on its own Node.
  const packaged = process.env.EF_E2E_PACKAGED;
  const node = packaged ? path.join(packaged, "node.exe") : process.execPath;
  const entry = packaged ? [path.join(packaged, "app", "harnessd-main.js")] : ["--input-type=module", "-e", code];
  const child = spawn(node, entry, {
    env,
    stdio: ["ignore", "ignore", "pipe"],
    windowsHide: true,
  });
  let stderr = "";
  child.stderr.on("data", (c) => {
    stderr += String(c);
    if (stderr.length > 64_000) stderr = stderr.slice(-64_000);
  });
  child.getStderrTail = (chars = 8_000) => stderr.slice(-chars);
  child.exitInfo = null;
  child.once("exit", (code2) => {
    child.exitInfo = { code: code2, stderr: stderr.slice(-2000) };
  });
  // A ready file from a killed daemon can linger, so readiness means the ready file names THIS child's pid.
  const readyFromThisChild = () => {
    try {
      return JSON.parse(fs.readFileSync(path.join(profile, "harnessd.ready.json"), "utf8")).pid === child.pid;
    } catch {
      return false;
    }
  };
  try {
    await waitFor(() => readyFromThisChild() || child.exitInfo !== null, 60_000, "daemon ready");
  } catch (error) {
    // The child is not in the scenario's daemon list yet, so a ready timeout used to leak it and keep this
    // driver alive on the stderr pipe. Kill only this child, and keep its stderr on the error.
    const tail = redact(stderr.slice(-1500));
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
    throw new Error(`${errText(error)}${tail.length > 0 ? `: ${tail}` : ""}`);
  }
  if (child.exitInfo) throw new Error(`daemon exited during startup: ${redact(child.exitInfo.stderr)}`);
  return child;
}

async function openPipe(profile, suffix) {
  const ipc = await import(IPC);
  const client = new ipc.NamedPipeClient({
    pipePath: `${BS}${BS}.${BS}pipe${BS}${suffix}`,
    tokenPath: path.join(profile, "session.token"),
    clientName: "e2e-smoke",
    clientVersion: "0.0.0",
    requestTimeoutMs: STEP_TIMEOUT_MS,
    maxRetries: 2,
  });
  await client.start();
  return client;
}

function rpc(client, method, params = {}, timeoutMs) {
  const sent = OP_ID_METHODS.has(method) ? { ...params, op_id: `smoke-${method}-${crypto.randomUUID()}` } : params;
  return client.request(method, sent, undefined, timeoutMs);
}

/** Summarizes token and cost totals from usage rows without double-counting cached or reasoning sub-totals. */
function summarizeUsage(summary) {
  const totals = {
    tokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    reasoningTokens: 0,
    costMicroUsd: 0,
    rows: 0,
  };
  const rows = Array.isArray(summary?.rows) ? summary.rows : [];
  totals.rows = rows.length;
  for (const row of rows) {
    const inp = typeof row.inputTokens === "number" ? row.inputTokens : typeof row.input_tokens === "number" ? row.input_tokens : 0;
    const out = typeof row.outputTokens === "number" ? row.outputTokens : typeof row.output_tokens === "number" ? row.output_tokens : 0;
    const cached = typeof row.cachedTokens === "number" ? row.cachedTokens : typeof row.cached_tokens === "number" ? row.cached_tokens : 0;
    const reasoning = typeof row.reasoningTokens === "number" ? row.reasoningTokens : typeof row.reasoning_tokens === "number" ? row.reasoning_tokens : 0;
    const cost = typeof row.costMicroUsd === "number" ? row.costMicroUsd : typeof row.cost_micro_usd === "number" ? row.cost_micro_usd : 0;
    totals.inputTokens += inp;
    totals.outputTokens += out;
    totals.cachedTokens += cached;
    totals.reasoningTokens += reasoning;
    totals.costMicroUsd += cost;
  }
  totals.tokens = totals.inputTokens + totals.outputTokens;
  return totals;
}

function writeDiagnostics(ctx, fixtureDir, label) {
  const diagPath = (process.env.EF_E2E_DIAGNOSTICS_FILE ?? "").trim();
  const sections = [];
  sections.push(`=== EF Smoke Diagnostics (${ctx.row.scenario} / ${label}) ===`);
  sections.push(`phase=${String(ctx.lastBuildPhase ?? "?")}`);
  const board = ctx.lastSnap?.sections?.board;
  if (Array.isArray(board?.tasks)) {
    sections.push("Tasks:");
    for (const t of board.tasks) {
      const tid = String(t.id ?? t.taskId ?? t.task ?? t.key ?? "?");
      sections.push(`  - ${tid} [${String(t.state)}] live=${String(t.live ?? false)} title=${String(t.title ?? "")}`);
    }
  }
  if (ctx.projectId) {
    const dbPath = path.join(ctx.profile, "projects", ctx.projectId, "state.db");
    if (fs.existsSync(dbPath)) {
      let db = null;
      try {
        db = new DatabaseSync(dbPath, { open: true, readOnly: true });
        const attempts = db
          .prepare("SELECT id, task, n, state, model, outcome FROM attempts ORDER BY started_at ASC")
          .all();
        if (attempts.length > 0) {
          sections.push(`Attempts (${attempts.length}):`);
          for (const a of attempts) {
            sections.push(`  - ${String(a.task)} #${String(a.n)} [${String(a.state)}] model=${String(a.model)} outcome=${String(a.outcome ?? "").slice(0, 350)}`);
            if (String(a.state) !== "accepted") {
              const turns = db
                .prepare("SELECT step, tool_call, result_summary FROM turn_log WHERE attempt = ? ORDER BY step DESC LIMIT 8")
                .all(String(a.id))
                .reverse();
              for (const tr of turns) {
                sections.push(`      step ${String(tr.step)} tool=${String(tr.tool_call ?? "(none)")} -> ${String(tr.result_summary ?? "").slice(0, 220)}`);
              }
            }
          }
        }
        try {
          const auditRuns = db
            .prepare("SELECT id, status, reason, created_at FROM audit_runs ORDER BY created_at DESC LIMIT 4")
            .all();
          if (auditRuns.length > 0) {
            sections.push(`Audit Runs (${auditRuns.length}):`);
            for (const ar of auditRuns) {
              sections.push(`  - ${String(ar.id)} [${String(ar.status)}] reason=${String(ar.reason ?? "").slice(0, 300)}`);
            }
          }
          const findings = db
            .prepare("SELECT severity, check_id, file_path, detail FROM audit_findings ORDER BY rowid DESC LIMIT 12")
            .all();
          if (findings.length > 0) {
            sections.push(`Audit Findings (${findings.length}):`);
            for (const f of findings) {
              sections.push(`  - [${String(f.severity)}] ${String(f.check_id ?? "")} ${String(f.file_path ?? "")}: ${String(f.detail ?? "").slice(0, 300)}`);
            }
          }
        } catch {
          // audit tables may not exist in older DBs
        }
      } catch (err) {
        sections.push(`Attempts query failed: ${errText(err)}`);
      } finally {
        try {
          db?.close();
        } catch {
          // ignore close error
        }
      }
    }
  }
  const acts = Array.isArray(ctx.lastSnap?.sections?.activity?.items) ? ctx.lastSnap.sections.activity.items : [];
  if (acts.length > 0) {
    sections.push("Recent Activity (latest 20):");
    for (const a of acts.slice(0, 20)) {
      sections.push(`  - ${String(a?.text ?? a?.message ?? a?.summary ?? JSON.stringify(a)).slice(0, 300)}`);
    }
  }
  if (fixtureDir && fs.existsSync(fixtureDir)) {
    try {
      const files = git(fixtureDir, ["ls-tree", "-r", "--name-only", "harness/integration"])
        .split(/\r?\n/)
        .filter(Boolean);
      sections.push(`harness/integration files (${files.length}):`);
      for (const f of files.slice(0, 80)) sections.push(`  - ${f}`);
    } catch {
      sections.push("harness/integration: not created or unreadable");
    }
  }
  const tail = typeof ctx.daemon?.getStderrTail === "function" ? ctx.daemon.getStderrTail(8_000) : "";
  if (tail.trim().length > 0) {
    sections.push("Daemon stderr tail:");
    sections.push(tail.trim());
  }
  const report = redact(sections.join("\n")) + "\n";
  if (diagPath) {
    try {
      fs.appendFileSync(diagPath, report, "utf8");
    } catch {
      // Best-effort diagnostics write.
    }
  }
  return report;
}

// ---------- build observation (shared by greenfield, brownfield and resume) ----------

/** Polls snapshot.get until the merge queue is idle and no task is live. Updates the row's parallel and worktree counts. */
async function waitForBuildIdle(ctx, fixtureDir, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let board = null;
  let lastProgress = "";
  while (Date.now() < deadline) {
    const snap = await rpc(ctx.client, "snapshot.get", {});
    ctx.lastSnap = snap;
    board = snap?.sections?.board ?? board;
    const phase = String(snap?.sections?.project?.phase ?? "?");
    ctx.lastBuildPhase = phase;
    const tasks = Array.isArray(board?.tasks) ? board.tasks : [];
    const live = tasks.filter((t) => t.live === true || ACTIVE_STATES.has(String(t.state))).length;
    const done = acceptedCount(board);
    const failed = tasks.filter((t) => /FAILED|BLOCKED|PARKED|EXHAUSTED/.test(String(t.state))).length;
    ctx.row.maxParallelAgents = Math.max(ctx.row.maxParallelAgents, live);
    ctx.row.worktreesCreated = Math.max(ctx.row.worktreesCreated, worktreeCount(fixtureDir) - 1);
    const summary = `phase=${phase} tasks=${done}/${tasks.length} live=${live} failed=${failed} mergeIdle=${String(board?.capacity?.mergeQueueIdle)}`;
    if (summary !== lastProgress) {
      log(`[${ctx.row.scenario}] build: ${summary}`);
      lastProgress = summary;
    }
    if (phase === "complete" && live === 0) return board;
    if (phase === "stopped" || phase === "paused") {
      const states = tasks.map((t) => `${String(t.id ?? t.taskId ?? "?")}:${String(t.state)}`).join(", ");
      const acts = Array.isArray(snap?.sections?.activity?.items)
        ? snap.sections.activity.items.slice(0, 5).map((a) => String(a?.text ?? a?.message ?? a?.summary ?? "")).filter(Boolean).join(" | ")
        : "";
      log(`[${ctx.row.scenario}] build ${phase}: tasks=[${states}]${acts ? ` recentActivity=[${acts}]` : ""}`);
      ctx.row.steps.push(`build-${phase}(${done}/${tasks.length})`);
      writeDiagnostics(ctx, fixtureDir, `build-${phase}`);
      return board;
    }
    // Never exit while phase === "building" with failed === 0: all tasks done means final_check (boot + Playwright + audit) is running!
    if (board?.capacity?.mergeQueueIdle === true && live === 0 && tasks.length > 0 && failed > 0 && done + failed >= tasks.length) {
      return board;
    }
    await sleep(5000);
  }
  throw new Error("build did not reach an idle merge queue before the build timeout");
}

function acceptedCount(board) {
  return (board?.tasks ?? []).filter((t) => /ACCEPTED|MERGED/.test(String(t.state))).length;
}

// ---------- run context ----------

/** Per-run state: daemons spawned, their pids, fixtures, the current pipe client, and the result row. */
function newContext(scenario, index) {
  const tag = `${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;
  const base = fs.mkdtempSync(path.join(os.tmpdir(), `ef-smoke-${scenario}-${tag}-`));
  const profile = path.join(base, "profile");
  fs.mkdirSync(profile, { recursive: true });
  const ctx = {
    scenario,
    base,
    profile,
    suffix: `efharness-e2e-smoke-${tag}`,
    fixtures: [],
    daemons: [],
    daemon: null,
    client: null,
    sampler: null,
    spawnedTreePids: new Set(),
    row: {
      scenario,
      run: index,
      mode: DRY_RUN ? "dry-run" : "full",
      result: "FAIL",
      wallSec: 0,
      tokens: "n/a",
      costMicroUsd: "n/a",
      maxParallelAgents: 0,
      worktreesCreated: 0,
      worktreesRemoved: null,
      worktreesLeft: 0,
      peakRamMb: 0,
      avgRamMb: 0,
      ramSamples: 0,
      leftoverProcesses: null,
      stateDelta: null,
      profileRemoved: false,
      failure: null,
      assertions: [],
      steps: [],
    },
  };
  return ctx;
}

/** Boots (or re-boots) the daemon on this run's profile and pipe, and connects a client to it. */
async function bootDaemon(ctx) {
  const child = await startDaemon(ctx.profile, ctx.suffix);
  ctx.daemons.push(child);
  ctx.daemon = child;
  ctx.client = await openPipe(ctx.profile, ctx.suffix);
  if (!ctx.sampler) ctx.sampler = startRamSampler(() => ctx.daemons.filter((d) => d.exitInfo === null).map((d) => d.pid));
  return child;
}

/** Records this daemon's tree now, then kills only that daemon's own pid tree (taskkill /T on our pid). */
async function killDaemon(ctx) {
  const child = ctx.daemon;
  if (!child || child.exitInfo !== null) return;
  for (const pid of descendantsOf(listProcesses(), child.pid)) ctx.spawnedTreePids.add(pid);
  spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
  await waitFor(() => child.exitInfo !== null, 30_000, "killed daemon exit");
  if (ctx.client) {
    await ctx.client.close().catch(() => undefined);
    ctx.client = null;
  }
  ctx.row.steps.push(`daemon-killed(pid=${child.pid})`);
}

/** Graceful stop over the daemon's own RPC; falls back to the pid-scoped kill. */
async function stopDaemon(ctx) {
  const child = ctx.daemon;
  if (!child || child.exitInfo !== null) return;
  for (const pid of descendantsOf(listProcesses(), child.pid)) ctx.spawnedTreePids.add(pid);
  try {
    const shut = await openPipe(ctx.profile, ctx.suffix);
    await rpc(shut, "daemon.shutdown", {}, 30_000).catch(() => undefined);
    await shut.close().catch(() => undefined);
    await waitFor(() => child.exitInfo !== null, 30_000, "daemon exit");
  } catch {
    // Fall through to the pid-scoped kill below.
  }
  if (child.exitInfo === null) spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
  if (ctx.client) {
    await ctx.client.close().catch(() => undefined);
    ctx.client = null;
  }
}

function assertThat(ctx, label, ok, detail = "") {
  ctx.row.assertions.push({ label, ok: Boolean(ok), detail: redact(detail) });
  if (!ok) throw new Error(`assertion failed: ${label}${detail ? ` (${redact(detail)})` : ""}`);
  ctx.row.steps.push(`ok: ${label}`);
}

/** Records an observation without failing the run (for shapes that depend on a live model). */
function observe(ctx, label, value) {
  ctx.row.steps.push(`observed: ${label}=${redact(JSON.stringify(value)).slice(0, 300)}`);
}

async function finishRun(ctx, startedAt) {
  const row = ctx.row;
  try {
    if (ctx.sampler) {
      const sampled = ctx.sampler.stop();
      ctx.sampler = null;
      row.peakRamMb = Math.round(sampled.peakMb);
      row.avgRamMb = Math.round(sampled.avgMb);
      row.ramSamples = sampled.validSamples;
      row.peakTreePids = sampled.peakProcs;
    }
  } catch {
    // Sampler stop is best-effort in the cleanup path.
  }
  await stopDaemon(ctx).catch((error) => {
    row.failure = `${row.failure ?? ""} stop: ${errText(error)}`.trim();
  });
  // Any daemon that is still alive (for example one a scenario did not stop) is terminated by its own pid.
  for (const child of ctx.daemons) {
    if (child.exitInfo === null) spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
  }
  // Cleanup proof: no tree pid still alive, and no process whose command line names this run's profile or pipe.
  await sleep(1000);
  const after = listProcesses();
  const stillTree = [...ctx.spawnedTreePids].filter((pid) => after.some((p) => p.ProcessId === pid));
  const byMarker = after.filter(
    (p) => typeof p.CommandLine === "string" && (p.CommandLine.includes(ctx.profile) || p.CommandLine.includes(ctx.suffix)),
  );
  row.leftoverProcesses = stillTree.length + byMarker.length;
  if (row.leftoverProcesses > 0) {
    const names = after.filter((p) => stillTree.includes(p.ProcessId) || byMarker.includes(p));
    log(redact(`leftover: ${names.map((p) => `${p.ProcessId} ${String(p.CommandLine ?? p.Name).slice(0, 220)}`).join(" | ")}`));
  }
  // Worktrees still registered after the daemon stopped: created during the run minus what is left.
  let leftover = 0;
  for (const f of ctx.fixtures) {
    if (!fs.existsSync(f.dir)) continue;
    leftover += Math.max(0, worktreeCount(f.dir) - f.worktreesBefore);
  }
  row.worktreesLeft = leftover;
  row.worktreesRemoved = Math.max(0, row.worktreesCreated - leftover);
  const stateAfter = realStateSnapshot();
  row.stateDelta = {
    efStateFiles: stateAfter.efStateFiles - ctx.stateBefore.efStateFiles,
    appDataDirs: stateAfter.appDataDirs - ctx.stateBefore.appDataDirs,
    appDataFiles: stateAfter.appDataFiles - ctx.stateBefore.appDataFiles,
  };
  // EF_E2E_KEEP_PROFILE=1 keeps the scratch profile for diagnosis (dry-run only; a keyed run never keeps a profile).
  const keep = process.env.EF_E2E_KEEP_PROFILE === "1" && DRY_RUN;
  if (keep) log(`kept scratch profile for diagnosis: ${ctx.base}`);
  try {
    if (!keep && fs.existsSync(ctx.base)) {
      if (process.platform === "win32") {
        // Clear read-only attributes set by node_modules/pnpm/sealed worktree hardening before removing scratch dir.
        spawnSync("attrib", ["-R", "/S", "/D", path.join(ctx.base, "*")], { windowsHide: true });
      }
      try {
        fs.rmSync(ctx.base, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 });
      } catch {
        if (process.platform === "win32") {
          const user = process.env.USERNAME || "Users";
          spawnSync("icacls", [ctx.base, "/grant", `${user}:(OI)(CI)F`, "/T", "/Q"], { windowsHide: true });
        }
        fs.rmSync(ctx.base, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 });
      }
    }
  } catch (error) {
    row.failure = `${row.failure ?? ""} cleanup: ${errText(error)}`.trim();
  }
  row.profileRemoved = !fs.existsSync(ctx.base);
  const cleanOk =
    row.leftoverProcesses === 0 && row.stateDelta.efStateFiles === 0 && row.stateDelta.appDataFiles === 0 && row.profileRemoved && row.worktreesLeft === 0;
  if (!cleanOk) {
    row.result = "FAIL";
    row.failure = `${row.failure ?? ""} cleanup proof failed`.trim();
  }
  row.wallSec = Math.round((Date.now() - startedAt) / 1000);
  return row;
}

// ---------- scenarios ----------

async function driveDiscoveryAndPlan(ctx, ideaText, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  log(`[${ctx.row.scenario}] sending idea via chat.send`);
  await rpc(ctx.client, "chat.send", { target: null, text: ideaText, clauses: [] }, timeoutMs);
  ctx.row.steps.push("chat-send-idea");

  let autopilotTriggered = false;
  let acceptedBatches = 0;
  let staleReopenPolls = 0;
  let lastStatus = "";
  while (Date.now() < deadline) {
    const snap = await rpc(ctx.client, "snapshot.get", {});
    const phase = String(snap?.sections?.project?.phase ?? "?");
    const card = snap?.sections?.discovery?.currentCard;
    const planRes = await rpc(ctx.client, "plan.get", { noWait: true });
    const plan = planRes?.plan ?? {};
    const tasksCount = Array.isArray(plan.tasks) ? plan.tasks.length : 0;
    const latestAct = Array.isArray(snap?.sections?.activity?.items)
      ? snap.sections.activity.items[0]
      : Array.isArray(snap?.sections?.activity)
        ? snap.sections.activity[0]
        : null;
    const actText = latestAct && typeof latestAct === "object"
      ? String(latestAct.text ?? latestAct.summary ?? latestAct.message ?? latestAct.label ?? "").slice(0, 90)
      : "";
    const statusLine = `phase=${phase} card=${String(card?.status ?? "none")} planStatus=${String(plan.status ?? "none")} tasks=${tasksCount}${actText ? ` act="${actText}"` : ""}`;
    if (statusLine !== lastStatus) {
      log(`[${ctx.row.scenario}] planning: ${statusLine}${plan.error ? ` error=${String(plan.error)}` : ""}`);
      lastStatus = statusLine;
    }

    if (plan.status === "failed" || plan.status === "rejected") {
      throw new Error(`planning failed (${plan.status}): ${String(plan.error ?? "unknown error")}`);
    }
    if (tasksCount > 0 && (plan.status === "ready" || planRes?.planPreview?.available === true || phase === "plan")) {
      ctx.row.steps.push(`plan-ready(${tasksCount})`);
      return planRes;
    }

    if (card && card.status === "open" && typeof card.batchId === "string" && card.batchId.length > 0) {
      staleReopenPolls = 0;
      acceptedBatches += 1;
      if (acceptedBatches > 6) {
        throw new Error(`discovery exceeded 6 question batches (last batch=${card.batchId})`);
      }
      const qSummary = Array.isArray(card.questions)
        ? card.questions
            .map((q) => {
              const rec = Array.isArray(q.options) ? q.options.find((o) => o.recommended) ?? q.options[0] : null;
              return `${String(q.criterionId ?? q.questionId)} -> ${String(rec?.id ?? rec?.label ?? "?")}`;
            })
            .join("; ")
        : "";
      log(`[${ctx.row.scenario}] accepting recommended answers for batch ${card.batchId}${qSummary ? ` [${qSummary}]` : ""}`);
      await rpc(ctx.client, "discovery.acceptRecommended", {
        batchId: card.batchId,
        scope: "batch",
        includeMustAsk: true,
      }, timeoutMs);
      ctx.row.steps.push(`accept-recommended(${acceptedBatches})`);
      await sleep(2000);
      continue;
    }

    if (plan.status === "reopen_discovery" && (!card || card.status !== "open")) {
      staleReopenPolls += 1;
      if (staleReopenPolls >= 5) {
        throw new Error(`planning reopened discovery without an open card: ${String(plan.error ?? "unknown error")}`);
      }
    } else {
      staleReopenPolls = 0;
    }

    if (!autopilotTriggered && phase === "discovery" && (!card || card.status !== "open")) {
      autopilotTriggered = true;
      log(`[${ctx.row.scenario}] running discovery.autopilot`);
      try {
        await rpc(ctx.client, "discovery.autopilot", {}, timeoutMs);
        ctx.row.steps.push("discovery-autopilot");
      } catch (err) {
        log(`[${ctx.row.scenario}] discovery.autopilot note: ${errText(err)}`);
      }
    }

    await sleep(4000);
  }
  throw new Error("timed out waiting for planning to reach ready state");
}

async function scenarioGreenfield(ctx) {
  const fixture = path.join(ctx.base, "fixture");
  makeGreenfieldFixture(fixture);
  ctx.fixtures.push({ dir: fixture, worktreesBefore: worktreeCount(fixture) });
  await bootDaemon(ctx);
  ctx.row.steps.push("daemon-up");
  const project = await rpc(ctx.client, "project.create", { workspaceDir: fixture, title: "Simple To-Do List" }, STEP_TIMEOUT_MS);
  const projectId = project?.project?.projectId;
  ctx.projectId = projectId;
  const repoDir = project?.project?.workspaceDir ?? fixture;
  ctx.repoDir = repoDir;
  if (repoDir !== fixture && fs.existsSync(repoDir)) {
    ctx.fixtures.push({ dir: repoDir, worktreesBefore: worktreeCount(repoDir) });
  }
  let head = "";
  try {
    head = git(repoDir, ["rev-parse", "HEAD"]);
  } catch {
    head = "";
  }
  log(`[${ctx.row.scenario}] project created: id=${String(projectId)} repoDir=${repoDir}`);
  assertThat(ctx, "project.create returned a projectId", projectId);
  await saveKeyIfFull(ctx, projectId);
  if (DRY_RUN) {
    await rpc(ctx.client, "discovery.autopilot", {}, STEP_TIMEOUT_MS);
    ctx.row.steps.push("discovery-autopilot");
    const plan = await rpc(ctx.client, "plan.get", {});
    assertThat(ctx, "plan.get returned a plan", plan && typeof plan === "object");
    await rpc(ctx.client, "plan.approveStart", { explicitStartBuildClick: true });
    ctx.row.steps.push("plan-approve-start");
    return;
  }
  const plan = await driveDiscoveryAndPlan(
    ctx,
    "Build a simple personal to-do list web app where I can add, complete, and delete tasks. No user accounts needed; store tasks locally.",
    STEP_TIMEOUT_MS,
  );
  assertThat(ctx, "plan.get returned tasks", Array.isArray(plan?.plan?.tasks) && plan.plan.tasks.length > 0, `tasks=${String(plan?.plan?.tasks?.length ?? 0)}`);
  // A smoke run on a machine with no sandbox tier accepts that build commands can use the network.
  await rpc(ctx.client, "project.setSandboxOptIn", { allowNetwork: true }, BUILD_TIMEOUT_MS);
  await rpc(ctx.client, "plan.approveStart", { explicitStartBuildClick: true }, BUILD_TIMEOUT_MS);
  ctx.row.steps.push("plan-approve-start");
  await rpc(ctx.client, "build.start", { crew: "install" }, BUILD_TIMEOUT_MS);
  ctx.row.steps.push("build-start");
  const board = await waitForBuildIdle(ctx, repoDir, BUILD_TIMEOUT_MS);
  const accepted = acceptedCount(board);
  const totalTasks = Array.isArray(board?.tasks) ? board.tasks.length : 0;
  writeDiagnostics(ctx, repoDir, `build-end-${String(ctx.lastBuildPhase ?? "unknown")}`);
  assertThat(ctx, "at least 2 tasks accepted or merged", accepted >= 2, `accepted=${accepted}`);
  assertThat(ctx, "harness/integration advanced past the fixture", git(repoDir, ["rev-parse", "harness/integration"]) !== head);
  const builtFiles = git(repoDir, ["ls-tree", "-r", "--name-only", "harness/integration"]).split(/\r?\n/).filter(Boolean);
  log(`[${ctx.row.scenario}] built files on harness/integration (${builtFiles.length}): ${builtFiles.slice(0, 25).join(", ")}${builtFiles.length > 25 ? " ..." : ""}`);
  assertThat(ctx, "built product contains application source files", builtFiles.some((f) => f !== "README.md" && !f.startsWith(".ef/")), `files=${builtFiles.length}`);
  assertThat(ctx, "build reached complete phase with all tasks finished", ctx.lastBuildPhase === "complete", `phase=${String(ctx.lastBuildPhase)} accepted=${accepted}/${totalTasks}`);
  await captureUsage(ctx);
}

/**
 * W3.1: Drives discovery with the realistic Owner Simulator (answering each question individually
 * from LOCALCRAFT_OWNER_SPEC instead of rubber-stamping acceptRecommended).
 */
async function driveDiscoveryWithOwnerSimulator(ctx, ideaText, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  log(`[${ctx.row.scenario}] sending LocalCraft Studio idea via chat.send`);
  await rpc(ctx.client, "chat.send", { target: null, text: ideaText, clauses: [] }, timeoutMs);
  ctx.row.steps.push("chat-send-idea");

  let autopilotTriggered = false;
  let answeredCount = 0;
  let staleReopenPolls = 0;
  let lastStatus = "";
  const answeredQuestionIds = new Set();

  while (Date.now() < deadline) {
    const snap = await rpc(ctx.client, "snapshot.get", {});
    const phase = String(snap?.sections?.project?.phase ?? "?");
    const card = snap?.sections?.discovery?.currentCard;
    const planRes = await rpc(ctx.client, "plan.get", { noWait: true });
    const plan = planRes?.plan ?? {};
    const tasksCount = Array.isArray(plan.tasks) ? plan.tasks.length : 0;
    const statusLine = `phase=${phase} card=${String(card?.status ?? "none")} planStatus=${String(plan.status ?? "none")} tasks=${tasksCount}`;
    if (statusLine !== lastStatus) {
      log(`[${ctx.row.scenario}] planning: ${statusLine}${plan.error ? ` error=${String(plan.error)}` : ""}`);
      lastStatus = statusLine;
    }

    if (plan.status === "failed" || plan.status === "rejected") {
      throw new Error(`planning failed (${plan.status}): ${String(plan.error ?? "unknown error")}`);
    }
    if (tasksCount > 0 && (plan.status === "ready" || planRes?.planPreview?.available === true || phase === "plan")) {
      ctx.row.steps.push(`plan-ready(${tasksCount})`);
      return planRes;
    }

    if (card && card.status === "open" && Array.isArray(card.questions) && card.questions.length > 0) {
      staleReopenPolls = 0;
      const openQuestions = card.questions.filter(
        (q) => q.status !== "settled" && !answeredQuestionIds.has(`${card.batchId}:${q.questionId}:${String(q.optionsVersion ?? 0)}`),
      );
      if (openQuestions.length > 0) {
        answeredCount += 1;
        if (answeredCount > 30) {
          throw new Error(`discovery exceeded 30 individual owner answers (last batch=${String(card.batchId)})`);
        }
        // Answer ONE question per tick and re-fetch snapshot.get so refreshed optionsVersion is always current.
        const q = openQuestions[0];
        const ans = answerDiscoveryQuestion(q, LOCALCRAFT_OWNER_SPEC);
        answeredQuestionIds.add(`${card.batchId}:${q.questionId}:${String(q.optionsVersion ?? 0)}`);
        log(`[${ctx.row.scenario}] owner-sim answering ${String(q.criterionId ?? q.questionId)} (rule=${ans.ruleKey}, option=${String(ans.optionId ?? "freeText")})`);
        await rpc(
          ctx.client,
          "discovery.answer",
          {
            questionId: String(q.questionId),
            ...(typeof q.optionsVersion === "number" ? { optionsVersion: q.optionsVersion } : {}),
            ...(ans.optionId ? { selectedOptionIds: [ans.optionId] } : {}),
            ...(ans.text ? { freeText: ans.text } : {}),
          },
          timeoutMs,
        );
        ctx.row.steps.push(`owner-answer(${ans.ruleKey})`);
        await sleep(1500);
        continue;
      }
    }

    if (plan.status === "reopen_discovery" && (!card || card.status !== "open")) {
      staleReopenPolls += 1;
      if (staleReopenPolls >= 5) {
        throw new Error(`planning reopened discovery without an open card: ${String(plan.error ?? "unknown error")}`);
      }
    } else {
      staleReopenPolls = 0;
    }

    if (!autopilotTriggered && phase === "discovery" && (!card || card.status !== "open")) {
      autopilotTriggered = true;
      log(`[${ctx.row.scenario}] running discovery.autopilot to finalize settled scope`);
      try {
        await rpc(ctx.client, "discovery.autopilot", {}, timeoutMs);
        ctx.row.steps.push("discovery-autopilot");
      } catch (err) {
        log(`[${ctx.row.scenario}] discovery.autopilot note: ${errText(err)}`);
      }
    }
    await sleep(4000);
  }
  throw new Error("timed out waiting for LocalCraft Studio planning to reach ready state");
}

function collectTrack8Metrics(ctx, repoDir) {
  const metrics = {
    maxParallelAgents: ctx.row.maxParallelAgents,
    kbCallsTotal: 0,
    kbSearchesRecorded: 0,
    assumptionsOpen: 0,
    assumptionsEscalated: 0,
    cachedChecksPassed: 0,
    hydrationErrorCount: 0,
    ownerAnswerFidelity: null,
  };
  if (ctx.projectId) {
    const dbPath = path.join(ctx.profile, "projects", ctx.projectId, "state.db");
    if (fs.existsSync(dbPath)) {
      let db = null;
      try {
        db = new DatabaseSync(dbPath, { open: true, readOnly: true });
        const count = (sql) => Number(db.prepare(sql).get()?.c ?? 0);
        metrics.kbCallsTotal = count("SELECT COUNT(*) AS c FROM turn_log WHERE tool_call LIKE 'kb.%'");
        metrics.kbSearchesRecorded = count("SELECT COUNT(*) AS c FROM search_reads");
        try {
          metrics.assumptionsOpen = count("SELECT COUNT(*) AS c FROM assumptions WHERE status = 'open'");
          metrics.assumptionsEscalated = count("SELECT COUNT(*) AS c FROM assumptions WHERE status = 'escalated'");
          metrics.cachedChecksPassed = count("SELECT COUNT(*) AS c FROM verification_cache WHERE passed = 1");
        } catch {
          // Older DB schema without v10 tables
        }
        metrics.hydrationErrorCount = count(
          "SELECT COUNT(*) AS c FROM turn_log WHERE result_summary LIKE '%hydration%' OR result_summary LIKE '%Hydration%'",
        );
      } catch {
        // best-effort telemetry
      } finally {
        try {
          db?.close();
        } catch {
          // ignore
        }
      }
    }
  }
  // Extract harness/integration to a disposable temp folder to score owner-answer fidelity on the built product.
  const inspectDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-fidelity-"));
  try {
    const files = git(repoDir, ["ls-tree", "-r", "--name-only", "harness/integration"]).split(/\r?\n/).filter(Boolean);
    for (const rel of files) {
      if (rel.startsWith("node_modules/") || rel.startsWith(".next/")) continue;
      if (!/\.(?:ts|tsx|js|jsx|mjs|cjs|sql|json)$/.test(rel)) continue;
      const content = git(repoDir, ["show", `harness/integration:${rel}`]);
      const dest = path.join(inspectDir, ...rel.split("/"));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, content, "utf8");
    }
    metrics.ownerAnswerFidelity = scoreOwnerAnswerFidelity(inspectDir, LOCALCRAFT_OWNER_SPEC);
  } catch {
    // best-effort fidelity scoring
  } finally {
    fs.rmSync(inspectDir, { recursive: true, force: true });
  }
  return metrics;
}

/**
 * W3.1: ~$3 Multi-Feature Next.js Live Benchmark (LocalCraft Studio — 5 features,
 * realistic Owner Simulator with 8 non-recommended rules, strict USD budget cap).
 */
async function scenarioBigNextjs(ctx) {
  const fixture = path.join(ctx.base, "fixture");
  makeGreenfieldFixture(fixture);
  ctx.fixtures.push({ dir: fixture, worktreesBefore: worktreeCount(fixture) });
  await bootDaemon(ctx);
  ctx.row.steps.push("daemon-up");
  const project = await rpc(ctx.client, "project.create", { workspaceDir: fixture, title: LOCALCRAFT_OWNER_SPEC.projectName }, STEP_TIMEOUT_MS);
  const projectId = project?.project?.projectId;
  ctx.projectId = projectId;
  const repoDir = project?.project?.workspaceDir ?? fixture;
  ctx.repoDir = repoDir;
  if (repoDir !== fixture && fs.existsSync(repoDir)) {
    ctx.fixtures.push({ dir: repoDir, worktreesBefore: worktreeCount(repoDir) });
  }
  let head = "";
  try {
    head = git(repoDir, ["rev-parse", "HEAD"]);
  } catch {
    head = "";
  }
  assertThat(ctx, "project.create returned a projectId", projectId);
  await saveKeyIfFull(ctx, projectId);
  if (DRY_RUN) {
    ctx.row.steps.push("big-nextjs-dry-run-ok");
    return;
  }

  const plan = await driveDiscoveryWithOwnerSimulator(ctx, LOCALCRAFT_IDEA_PROMPT, STEP_TIMEOUT_MS);
  assertThat(ctx, "plan.get returned multi-feature tasks", Array.isArray(plan?.plan?.tasks) && plan.plan.tasks.length >= 6, `tasks=${String(plan?.plan?.tasks?.length ?? 0)}`);
  await rpc(ctx.client, "project.setSandboxOptIn", { allowNetwork: true }, BUILD_TIMEOUT_MS);
  await rpc(ctx.client, "plan.approveStart", { explicitStartBuildClick: true }, BUILD_TIMEOUT_MS);
  ctx.row.steps.push("plan-approve-start");
  await rpc(ctx.client, "build.start", { crew: "install" }, BUILD_TIMEOUT_MS);
  ctx.row.steps.push("build-start");

  const board = await waitForBuildIdle(ctx, repoDir, BUILD_TIMEOUT_MS);
  const accepted = acceptedCount(board);
  const totalTasks = Array.isArray(board?.tasks) ? board.tasks.length : 0;
  writeDiagnostics(ctx, repoDir, `build-end-${String(ctx.lastBuildPhase ?? "unknown")}`);
  const track8 = collectTrack8Metrics(ctx, repoDir);
  log(`[${ctx.row.scenario}] Track 8 Benchmark Metrics: ${JSON.stringify(track8)}`);
  observe(ctx, "track8-metrics", track8);

  assertThat(ctx, "harness/integration advanced past fixture", git(repoDir, ["rev-parse", "harness/integration"]) !== head);
  assertThat(ctx, "at least 6 tasks accepted or merged", accepted >= 6, `accepted=${accepted}/${totalTasks}`);
  assertThat(ctx, "zero React hydration errors", track8.hydrationErrorCount === 0, `hydrationErrors=${track8.hydrationErrorCount}`);
  assertThat(ctx, "build reached complete phase", ctx.lastBuildPhase === "complete", `phase=${String(ctx.lastBuildPhase)} accepted=${accepted}/${totalTasks}`);
  await captureUsage(ctx);
}

async function scenarioBrownfield(ctx) {
  const fixture = path.join(ctx.base, "fixture");
  makeBrownfieldFixture(fixture);
  const head = git(fixture, ["rev-parse", "HEAD"]);
  ctx.fixtures.push({ dir: fixture, worktreesBefore: worktreeCount(fixture) });
  await bootDaemon(ctx);
  // Put on the folder itself, as the app does for "read my existing code": only then is the folder read.
  const created = await rpc(ctx.client, "project.create", { workspaceDir: fixture, title: "Totals brownfield", inPlace: true }, STEP_TIMEOUT_MS);
  const projectId = created?.project?.projectId;
  assertThat(ctx, "project.create returned a projectId", projectId);
  // Wait for the X-Ray section, then check its baseline.
  const xray = await waitForXray(ctx);
  observe(ctx, "xray-section-keys", Object.keys(xray.sections));
  observe(ctx, "xray-section", xray.section);
  const xrayText = JSON.stringify(xray.section);
  const brokenTest = xrayText.match(/\{"id":"[^"]+","kind":"broken_test"[^}]*\}/);
  if (brokenTest) observe(ctx, "broken_test", brokenTest[0]);
  // A "broken_test" anomaly is only produced from the baseline test-health input (xray-service testHealth status
  // "broken" with failingPaths or the suite summary). The file-name check alone would pass without B1, so it is not used.
  assertThat(
    ctx,
    "X-Ray carries the baseline broken-test anomaly from pre-existing failing tests",
    /"kind":"broken_test"/.test(xrayText),
    "no broken_test anomaly: the baseline test health did not reach X-Ray",
  );
  await saveKeyIfFull(ctx, projectId);
  if (DRY_RUN) return;
  // Change request, then the baseline-aware build. The change must not be rejected for the pre-existing debt.
  await rpc(ctx.client, "chat.send", {
    target: null,
    text: "Add a formatCents(n) helper that returns a string like \"$1.50\", with a test.",
    clauses: [],
  });
  ctx.row.steps.push("change-requested");
  await rpc(ctx.client, "discovery.autopilot", {}, STEP_TIMEOUT_MS);
  await rpc(ctx.client, "plan.approveStart", { explicitStartBuildClick: true });
  await rpc(ctx.client, "build.start", { crew: "install" }, BUILD_TIMEOUT_MS);
  const board = await waitForBuildIdle(ctx, fixture, BUILD_TIMEOUT_MS);
  const accepted = acceptedCount(board);
  assertThat(ctx, "the change was accepted and merged (verified merge)", accepted >= 1, `accepted=${accepted}`);
  const rejectedForDebt = (board.tasks ?? []).some((t) => /legacy rounding|pre-existing/i.test(JSON.stringify(t)) && !/ACCEPTED|MERGED/.test(String(t.state)));
  assertThat(ctx, "no task was blocked by the pre-existing debt", !rejectedForDebt);
  assertThat(ctx, "harness/integration advanced past the fixture", git(fixture, ["rev-parse", "harness/integration"]) !== head);
  await captureUsage(ctx);
}

/** Polls the snapshot until an X-Ray / brownfield section is present and no longer running. */
async function waitForXray(ctx) {
  const deadline = Date.now() + XRAY_TIMEOUT_MS;
  let snap = null;
  while (Date.now() < deadline) {
    snap = await rpc(ctx.client, "snapshot.get", {});
    const sections = snap?.sections ?? {};
    const key = Object.keys(sections).find((k) => /brownfield|xray|x_ray|x-ray/i.test(k));
    // The X-Ray snapshot is null until the brownfield service has finished its baseline steps (B1 test health
    // runs before the xray step). A null section is "not built yet", never a completed X-Ray.
    if (key && sections[key] !== null && sections[key] !== undefined) {
      return { sections, section: sections[key] };
    }
    await sleep(3000);
  }
  throw new Error(`X-Ray did not complete within ${XRAY_TIMEOUT_MS / 60000} min; section keys: ${Object.keys(snap?.sections ?? {}).join(",")}`);
}

async function scenarioResume(ctx) {
  const fixtureA = path.join(ctx.base, "fixture-a");
  const fixtureB = path.join(ctx.base, "fixture-b");
  const headA = makeGreenfieldFixture(fixtureA);
  makeGreenfieldFixture(fixtureB);
  ctx.fixtures.push({ dir: fixtureA, worktreesBefore: worktreeCount(fixtureA) });
  ctx.fixtures.push({ dir: fixtureB, worktreesBefore: worktreeCount(fixtureB) });

  await bootDaemon(ctx);
  const created = await rpc(ctx.client, "project.create", { workspaceDir: fixtureA, title: "Resume project" }, STEP_TIMEOUT_MS);
  const projectA = created?.project?.projectId;
  assertThat(ctx, "project A created", projectA);
  await saveKeyIfFull(ctx, projectA);
  await rpc(ctx.client, "discovery.autopilot", {}, STEP_TIMEOUT_MS);
  const planBefore = await rpc(ctx.client, "plan.get", {});
  const planIdBefore = planBefore?.planId ?? planBefore?.plan?.planId ?? null;
  await rpc(ctx.client, "plan.approveStart", { explicitStartBuildClick: true });
  ctx.row.steps.push("planned-and-approved");

  if (!DRY_RUN) {
    await rpc(ctx.client, "build.start", { crew: "install" }, BUILD_TIMEOUT_MS);
    // Kill only once a task is actually live, so the kill lands mid-build.
    const liveDeadline = Date.now() + STEP_TIMEOUT_MS;
    let live = 0;
    while (Date.now() < liveDeadline && live === 0) {
      const snap = await rpc(ctx.client, "snapshot.get", {});
      live = (snap?.sections?.board?.tasks ?? []).filter((t) => t.live === true || ACTIVE_STATES.has(String(t.state))).length;
      if (live === 0) await sleep(2000);
    }
    assertThat(ctx, "a task was live when harnessd was killed", live > 0);
  }

  await killDaemon(ctx);
  await bootDaemon(ctx);
  ctx.row.steps.push("daemon-restarted-same-profile");

  const reopened = await rpc(ctx.client, "project.open", { workspaceDir: fixtureA }, STEP_TIMEOUT_MS);
  assertThat(ctx, "project A reopens after the restart", reopened?.project?.projectId === projectA, `got=${reopened?.project?.projectId}`);
  const snapAfter = await rpc(ctx.client, "snapshot.get", { projectId: projectA });
  const restoreKeys = Object.keys(snapAfter?.sections ?? {});
  observe(ctx, "sections-after-restart", restoreKeys);
  const welcome = snapAfter?.sections?.welcomeBack ?? reopened?.welcomeBack ?? null;
  observe(ctx, "welcomeBack", welcome);
  if (DRY_RUN) {
    const planAfter = await rpc(ctx.client, "plan.get", {});
    const planIdAfter = planAfter?.planId ?? planAfter?.plan?.planId ?? null;
    assertThat(ctx, "the planned project keeps its plan across the restart", planIdBefore === null || planIdBefore === planIdAfter, `before=${planIdBefore} after=${planIdAfter}`);
  } else {
    assertThat(ctx, "welcome-back state is present after the kill", welcome !== null);
    assertThat(
      ctx,
      "welcome-back reports the build blocked until Resume",
      welcome?.blockedUntilResume === true || /resume/i.test(JSON.stringify(welcome)),
      JSON.stringify(welcome).slice(0, 200),
    );
    await rpc(ctx.client, "build.resume", {}, BUILD_TIMEOUT_MS);
    const board = await waitForBuildIdle(ctx, fixtureA, BUILD_TIMEOUT_MS);
    assertThat(ctx, "the build resumed and accepted at least one task after the restart", acceptedCount(board) >= 1);
    assertThat(ctx, "harness/integration advanced after resume", git(fixtureA, ["rev-parse", "harness/integration"]) !== headA);
  }

  // Second concurrent project: created while A is open, gets its own project scope and state.
  const createdB = await rpc(ctx.client, "project.create", { workspaceDir: fixtureB, title: "Second project" }, STEP_TIMEOUT_MS);
  const projectB = createdB?.project?.projectId;
  assertThat(ctx, "second project created while the first is open", projectB && projectB !== projectA);
  const snapA = await rpc(ctx.client, "snapshot.get", { projectId: projectA });
  const snapB = await rpc(ctx.client, "snapshot.get", { projectId: projectB });
  const titleA = snapA?.sections?.project?.title;
  const titleB = snapB?.sections?.project?.title;
  assertThat(ctx, "each project snapshot is its own scope", titleA !== titleB && snapA?.sections?.project?.projectId !== snapB?.sections?.project?.projectId, `A=${titleA} B=${titleB}`);
  observe(ctx, "second-project-phase", snapB?.sections?.project?.phase);
  await captureUsage(ctx);
}

async function saveKeyIfFull(ctx, projectId) {
  if (DRY_RUN) return;
  if (!PROVIDER_KEY) throw new Error("EF_E2E_PROVIDER_KEY is not set (full run needs a provider key; use --dry-run without it)");
  const saved = await rpc(ctx.client, "connections.saveKey", {
    projectId,
    label: `E2E ${PROVIDER} (scratch)`,
    rawKey: PROVIDER_KEY,
    provider: PROVIDER,
  });
  assertThat(
    ctx,
    "vault accepted the provider key",
    saved?.outcome === "saved",
    `outcome=${String(saved?.outcome)}${saved?.message ? ` message=${String(saved.message)}` : ""}`,
  );
  if (BUDGET_USD !== null) {
    const capMicroUsd = Math.round(BUDGET_USD * 1_000_000);
    await rpc(ctx.client, "budget.setCap", { capMicroUsd });
    log(`[${ctx.row.scenario}] spending cap set to $${BUDGET_USD.toFixed(2)} (${capMicroUsd} micro-USD)`);
  }
  if (EFFORT_ARG || MODEL_ARG) {
    const model = MODEL_ARG || "default";
    const effort = EFFORT_ARG || "low";
    // DeepSeek/EF planning stages support off|low|high|max (no native "medium").
    // For test-only --effort medium, use "low" (thinking still ON, reduced reasoning tokens vs high/max).
    const stageEffort = effort === "medium" ? "low" : effort;
    await rpc(ctx.client, "connections.setRouting", {
      activeBackend: { kind: "api", id: PROVIDER, model, effort: stageEffort },
      connectionDefaults: { [`api:${PROVIDER}`]: { model, effort: stageEffort } },
    });
    for (const stage of ["architecture", "planning", "task"]) {
      await rpc(ctx.client, "planning.effort.set", { stage, effort: stageEffort });
    }
    await rpc(ctx.client, "crew.set", {
      crew: {
        levels: {
          L1: { effort: stageEffort },
          L2: { effort: stageEffort },
          L3: { effort: effort === "medium" ? "high" : stageEffort },
        },
      },
    });
    log(`[${ctx.row.scenario}] test effort override applied: provider=${PROVIDER} model=${model} effort=${effort} (stage/crew=${stageEffort})`);
  }
}

async function captureUsage(ctx) {
  try {
    const raw = await rpc(ctx.client, "connections.usage", { op: "summarize" });
    const totals = summarizeUsage(raw);
    ctx.row.tokens = totals.tokens;
    ctx.row.costMicroUsd = totals.costMicroUsd;
    log(
      `[${ctx.row.scenario}] usage summary: totalTokens=${totals.tokens} (in=${totals.inputTokens} out=${totals.outputTokens} cached=${totals.cachedTokens} reasoning=${totals.reasoningTokens}) cost=$${(totals.costMicroUsd / 1_000_000).toFixed(4)} rows=${totals.rows} cache=${JSON.stringify(raw?.cache ?? null)}`,
    );
  } catch (error) {
    ctx.row.steps.push(`usage-unavailable: ${errText(error)}`);
  }
}

const SCENARIO_FN = {
  greenfield: scenarioGreenfield,
  brownfield: scenarioBrownfield,
  resume: scenarioResume,
  "big-nextjs": scenarioBigNextjs,
};

async function runScenario(scenario, index) {
  const startedAt = Date.now();
  const ctx = newContext(scenario, index);
  ctx.stateBefore = realStateSnapshot();
  try {
    await SCENARIO_FN[scenario](ctx);
    ctx.row.result = "PASS";
  } catch (error) {
    ctx.row.failure = errText(error);
    if (ctx.client) {
      try {
        ctx.lastSnap = await rpc(ctx.client, "snapshot.get", {}, 15_000);
        ctx.lastBuildPhase = String(ctx.lastSnap?.sections?.project?.phase ?? ctx.lastBuildPhase ?? "?");
      } catch {
        // Best-effort snapshot capture on failure.
      }
    }
    writeDiagnostics(ctx, ctx.repoDir ?? ctx.fixtures[0]?.dir, "scenario-error");
    if (ctx.client && !DRY_RUN && ctx.row.tokens === "n/a") {
      await captureUsage(ctx);
    }
  }
  return finishRun(ctx, startedAt);
}

// ---------- main ----------

async function main() {
  if (!DRY_RUN && PROVIDER_KEY.length === 0) {
    log("Full run needs EF_E2E_PROVIDER_KEY in the environment. Use --dry-run to run without a key.");
    process.exitCode = 2;
    return;
  }
  const rows = [];
  for (let i = 1; i <= RUNS; i += 1) {
    for (const scenario of CHOSEN) {
      log(`--- run ${i}/${RUNS} scenario=${scenario} (${DRY_RUN ? "dry-run" : "full"}) ---`);
      rows.push(await runScenario(scenario, i));
    }
  }
  log("");
  log("| run | scenario | mode | result | wall s | tokens | cost (micro-USD) | max parallel | worktrees created | worktrees removed | peak RAM MB | avg RAM MB | leftover procs | state delta | profile removed | failure |");
  log("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
  for (const r of rows) {
    log(
      `| ${r.run} | ${r.scenario} | ${r.mode} | ${r.result} | ${r.wallSec} | ${r.tokens} | ${r.costMicroUsd} | ${r.maxParallelAgents} | ${r.worktreesCreated} | ${r.worktreesRemoved} | ${r.peakRamMb} | ${r.avgRamMb} | ${r.leftoverProcesses} | ${JSON.stringify(r.stateDelta)} | ${r.profileRemoved} | ${r.failure ?? ""} |`,
    );
  }
  log("");
  for (const r of rows) {
    log(`${r.scenario} run ${r.run} assertions: ${r.assertions.map((a) => `${a.ok ? "PASS" : "FAIL"} ${a.label}`).join("; ") || "none"}`);
    log(`${r.scenario} run ${r.run} steps: ${r.steps.join(" | ")}`);
  }
  if (rows.some((r) => r.result !== "PASS")) process.exitCode = 1;
}

main().catch((error) => {
  log(`driver failed: ${errText(error)}`);
  process.exitCode = 1;
});
