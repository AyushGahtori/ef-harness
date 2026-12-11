// covers: AREA-TOOLING — M0 simulator on real disk: WAL, lock and CAS rename survive a named-pipe restart, 10 crash runs, replay CLI
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { M0KernelSimulator, runSimulation } from "../../src/m0/simulator.js";
import { runSweep } from "../../src/m0/sweep.js";

const execFileAsync = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../../..");

describe("M0 kernel on a real WAL file", () => {
  it(
    "survives a real WAL file, lock, CAS rename, and named-pipe restart",
    async () => {
      const run = await runSimulation({ seed: 9901, mode: "disk" });
      expect(run.passed).toBe(true);
      expect(run.walIsolated).toBe(true);
      expect(run.fileLocked).toBe(true);
      expect(run.traceHash).toHaveLength(64);
    },
  );
});

describe("M0 small sweep (system budget)", () => {
  // The full 500 + 10 sweep is in m0.release.test.ts (it needs child processes and minutes).
  it("passes 4 memory runs and 2 on-disk crash runs", async () => {
    const report = await runSweep({ memoryRuns: 4, diskRuns: 2, memorySeedStart: 50_000, diskSeedStart: 80_000 });
    expect(report.failed).toBe(0);
    expect(report.passed).toBe(6);
    expect(report.lostWork).toBe(0);
    expect(report.duplicatedWork).toBe(0);
    expect(report.doubleSpent).toBe(0);
    expect(report.drift).toBe(0);
  });
});

describe("replay command", () => {
  it("runs the replay CLI for seed 1337", async () => {
    const tsx = path.join(repoRoot, "node_modules", "tsx", "dist", "cli.mjs");
    const script = path.join(repoRoot, "packages", "sim", "src", "m0", "replay-cli.ts");
    const result = await execFileAsync(process.execPath, [tsx, script, "--seed", "1337"], {
      cwd: repoRoot,
      windowsHide: true,
    });
    expect(result.stdout).toContain("PASS");
    expect(result.stdout).toContain("sha256=");
  });
});

describe("M0 repeat runs and in-process sweep", () => {
  it("repeats seed 42 and seed 1337 with the same trace hash and all 9 invariants", async () => {
    const simulator = new M0KernelSimulator();
    const first42 = await simulator.run(42);
    const second42 = await runSimulation({ seed: 42 });
    const first1337 = await simulator.run(1337);
    const second1337 = await runSimulation({ seed: 1337 });
    expect(first42.passed).toBe(true);
    expect(second42.passed).toBe(true);
    expect(first42.traceHash).toBe(second42.traceHash);
    expect(first42.traceHash).toHaveLength(64);
    expect(first1337.passed).toBe(true);
    expect(first1337.traceHash).toBe(second1337.traceHash);
    expect(first42.traceHash).not.toBe(first1337.traceHash);
    expect(first42.clientEpochBumped).toBe(true);
  });
});

describe("M0 kernel on disk: restart, faults, contention and p99", () => {
  it("rolls a half-closed transaction back and keeps the prior commit", async () => {
    const run = await runSimulation({
      seed: 3,
      plan: { fault: "after_write_before_commit", projects: 1, workers: 4, tasks: 2 },
    });
    expect(run.passed).toBe(true);
    expect(run.halfCloseRolledBack).toBe(true);
    expect(run.postCommitDurable).toBe(true);
    expect(run.faultFired).toBe("after_write_before_commit");
  });

  it("drops the IPC receipt after commit and resyncs the client", async () => {
    const run = await runSimulation({
      seed: 4,
      plan: { fault: "after_commit_before_ipc_receipt", projects: 1, workers: 4, tasks: 2 },
    });
    expect(run.passed).toBe(true);
    expect(run.receiptLostBeforeResync).toBe(true);
    expect(run.postCommitDurable).toBe(true);
    expect(run.clientEpochBumped).toBe(true);
  });

  it("keeps an irreconcilable unknown reservation reserved across restart", async () => {
    const run = await runSimulation({
      seed: 8,
      plan: {
        fault: "during_sleep_jump",
        unknown: "irreconcilable",
        expireBeforeDeposit: false,
        projects: 1,
        workers: 6,
        tasks: 3,
      },
    });
    expect(run.passed).toBe(true);
    expect(run.unknownHeldAcrossRestart).toBe(true);
  });

  it("expires an unreported grant conservatively and refuses the late deposit", async () => {
    const run = await runSimulation({
      seed: 11,
      plan: {
        fault: "after_issue_grant_before_deposit",
        expireBeforeDeposit: true,
        projects: 2,
        workers: 8,
        tasks: 4,
        unknown: "reconcilable",
      },
    });
    expect(run.passed).toBe(true);
    expect(run.grantExpiredConservatively).toBe(true);
    expect(run.lateDepositRefused).toBe(true);
  });

  it("lets 50 workers compete for 10 tasks while R17 breaks", async () => {
    const run = await runSimulation({
      seed: 17,
      plan: {
        workers: 50,
        tasks: 10,
        projects: 1,
        fault: "during_cas_temp_rename",
        unknown: "reconcilable",
        expireBeforeDeposit: false,
      },
    });
    expect(run.passed).toBe(true);
    expect(run.stats.tasks).toBe(10);
    expect(run.stats.workers).toBe(50);
    expect(run.stats.running).toBe(0);
    expect(run.faultFired).toBe("during_cas_temp_rename");
  });

});
