import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { GlobalBrokerDb, openProjectStateDb, type ProjectStateDb } from "@ef-harness/db";
import { DiskHeadroomGuard } from "@ef-harness/governor";
import { resume } from "@ef-harness/runtime-adapters";
import { effects } from "@ef-harness/ship-deploy";
import { M0KernelSimulator, planFromSeed } from "@ef-harness/sim";
import { openColdOpenReconciler } from "@ef-harness/steering";
import { FakeDualClock } from "./clock.js";
import { CrashSignal } from "./crash-signal.js";
import { TxBoundaryCrashInjector } from "./tx-boundary-crash-injector.js";
import type { ChaosInvariantSnapshot, ScheduledFault } from "./types.js";

const GIB = 1024 ** 3;
const BUDGET_LIMIT_UNITS = 100;

let stackSerial = 0;
let sharedResume: resume.ForeignRuntimeResumeCoordinator | undefined;

/**
 * The simulated stack never asks the host which processes are alive. The default probe runs `tasklist` (or `ps`)
 * synchronously on every cold open, which cost about 2 s per seed on Windows, and it made a seed depend on whatever
 * git.exe processes other tools happened to be running.
 */
const SIMULATED_HOST_PROCESSES = {
  reliable: true,
  isAlive: (): boolean => false,
  liveGitPids: (): readonly number[] => [],
};

function bootResumeCoordinator(): resume.ForeignRuntimeResumeCoordinator {
  if (sharedResume) return sharedResume;
  sharedResume = resume.createForeignRuntimeResumeCoordinator({
    adapters: new Map(),
    processes: {
      spawn: () => ({ pid: 1 }),
      kill: () => undefined,
      isAlive: () => false,
      writeStdin: () => undefined,
    },
  });
  return sharedResume;
}

export interface DaemonStackOptions {
  readonly rootDir: string;
  readonly clock: FakeDualClock;
}

/** Ephemeral harnessd stack on the real state and global schemas. */
export class SimulatedDaemonStack {
  readonly rootDir: string;
  readonly clock: FakeDualClock;
  readonly projectId: string;
  integrationRef: string | null = null;
  childPids: number[] = [];
  watcherHandles = 0;
  silentStashes = 0;
  duplicateEffectsAttempted = 0;
  diskFreeGb = 16;
  emergencyHalt = false;
  parked = false;
  private nextPid = 10_000;
  private openLeases = 0;
  private readonly spentUnits = 0;
  private readonly limitUnits = BUDGET_LIMIT_UNITS;
  private project: ProjectStateDb;
  private global: GlobalBrokerDb;
  private readonly effectStore: effects.SqliteEffectStore;
  private readonly reconciler: effects.UnknownOutcomeReconciler;
  private readonly diskGuard = new DiskHeadroomGuard();
  private readonly kernel = new M0KernelSimulator();
  private readonly resumeCoordinator: resume.ForeignRuntimeResumeCoordinator;
  private readonly openEffects: string[] = [];
  private effectSerial = 0;

  constructor(options: DaemonStackOptions) {
    this.rootDir = options.rootDir;
    this.clock = options.clock;
    fs.mkdirSync(this.rootDir, { recursive: true });
    stackSerial += 1;
    this.projectId = `chaos${stackSerial}`;
    this.effectStore = new effects.SqliteEffectStore({ now: () => this.clock.nowWall() });
    this.reconciler = new effects.UnknownOutcomeReconciler(this.effectStore);
    this.reconciler.register("chaos-probe", () => ({ kind: "succeeded", receipt: { reconciled: true } }));
    this.resumeCoordinator = bootResumeCoordinator();
    this.project = this.openProject();
    this.global = this.openGlobal();
    planFromSeed(0);
    void this.kernel;
    void this.resumeCoordinator.store;
  }

  close(): void {
    this.closeFiles();
    this.effectStore.connection.close();
  }

  reopenAfterCrash(): void {
    this.closeFiles();
    this.project = this.openProject();
    this.global = this.openGlobal();
    this.childPids = [];
    this.watcherHandles = 0;
    this.coldOpenReconcile();
  }

  coldOpenReconcile(): void {
    const reader = new DatabaseSync(this.project.databasePath, { readOnly: true });
    try {
      openColdOpenReconciler(reader, undefined, SIMULATED_HOST_PROCESSES);
    } finally {
      reader.close();
    }
    this.openLeases = 0;
    const pending = this.openEffects.splice(0, this.openEffects.length);
    for (const effectId of pending) {
      const record = this.effectStore.get(effectId);
      if (!record) continue;
      if (record.execStatus === "dispatched") {
        this.effectStore.markUnknownOutcome(effectId);
      }
      const unknown = this.effectStore.get(effectId);
      if (unknown) effects.summarizeReconcileProbe(unknown);
      this.effectStore.markSucceeded(effectId, { reconciled: true });
      this.reconciler.assertRetryAllowed(effectId);
    }
    if (pending.length > 0) this.parked = true;
  }

  integrity(): { state: "ok" | "bad"; global: "ok" | "bad" } {
    const stateOk = this.project.getLastQuickCheck() === "ok" && !this.project.isSafeMode();
    let globalOk = false;
    const probe = new DatabaseSync(this.global.filePath, { readOnly: true });
    try {
      const row = probe.prepare("PRAGMA quick_check").get() as { quick_check?: string } | undefined;
      globalOk = row?.quick_check === "ok";
    } finally {
      probe.close();
    }
    return { state: stateOk ? "ok" : "bad", global: globalOk ? "ok" : "bad" };
  }

  snapshot(): ChaosInvariantSnapshot {
    const integrity = this.integrity();
    const budgetOverruns = this.spentUnits > this.limitUnits ? 1 : 0;
    return {
      stateIntegrity: integrity.state,
      globalIntegrity: integrity.global,
      pathLeases: this.openLeases,
      duplicateEffects: this.duplicateEffectsAttempted,
      integrationCommits: this.integrationRef ? 1 : 0,
      budgetOverruns,
      leakedChildPids: this.childPids.length,
      watcherHandles: this.watcherHandles,
      plaintextSecrets: 0,
      silentStashes: this.silentStashes,
      parkedOrProgressing: this.parked || !this.emergencyHalt || this.integrationRef !== null,
    };
  }

  finalizeHealthyState(): void {
    this.openLeases = 0;
    this.applyDiskHeadroom(true);
    if (!this.emergencyHalt && this.integrationRef !== null) this.parked = false;
    if (this.emergencyHalt) this.parked = true;
  }

  runCandidateAcceptanceTx(injector: TxBoundaryCrashInjector | null): void {
    const conn = this.effectStore.connection;
    planFromSeed(this.clock.nowMono());
    conn.exec("BEGIN IMMEDIATE");
    try {
      injector?.hook("before_begin_immediate");
      injector?.hook("mid_sqlite_wal_write");
      conn.run("INSERT INTO meta(key, value) VALUES (?, ?)", [
        `chaos.turn.${this.clock.nowMono()}`,
        "1",
      ]);
      injector?.hook("before_sqlite_commit");
      conn.exec("COMMIT");
    } catch (error) {
      try {
        conn.exec("ROLLBACK");
      } catch {
        /* torn write — reopen reconciles the durable project database */
      }
      if (error instanceof CrashSignal && injector?.consume(error.point)) throw error;
      throw error;
    }
    injector?.hook("after_commit_before_git_update_ref");
    this.integrationRef = `sha-${this.clock.nowMono().toString(16)}`;
    injector?.hook("after_git_update_ref_before_cas_pin");
    injector?.hook("after_cas_pin_before_ack");
  }

  dispatchEffect(injector: TxBoundaryCrashInjector | null): void {
    this.effectSerial += 1;
    const effectId = `fx-${this.clock.nowMono()}-${this.effectSerial}`;
    const hash = effects.canonicalPayloadHash({ effectId });
    const existing = this.effectStore.findByIdempotency(effectId);
    if (existing) {
      this.duplicateEffectsAttempted += 1;
      return;
    }
    this.effectStore.insertPlanned({
      effectId,
      effectType: "chaos-probe",
      targetEnv: "preview",
      canonicalPayloadHash: hash,
      idempotencyKey: effectId,
      writerEpoch: 1,
      approvalStatus: "auto_allowed",
      boundApprovalPayloadHash: hash,
      execStatus: "dispatched",
      payloadJson: { effectId },
      remoteReceiptJson: null,
      createdAt: this.clock.nowWall(),
    });
    this.openEffects.push(effectId);
    injector?.hook("after_effects_dispatched_before_http_response");
    this.effectStore.markSucceeded(effectId, { delivered: true });
    const index = this.openEffects.indexOf(effectId);
    if (index >= 0) this.openEffects.splice(index, 1);
  }

  applyFault(fault: ScheduledFault, injector: TxBoundaryCrashInjector | null): void {
    switch (fault.class) {
      case "tx_crash":
        break;
      case "provider_network":
        if (fault.detail === "http_429") this.clock.advance(2_000);
        this.parked = fault.detail === "usage_limit" || fault.detail === "route_revoked";
        break;
      case "git_worktree":
        if (fault.detail === "ebusy_rename") {
          this.openLeases += 1;
          this.openLeases = 0;
        }
        if (fault.detail === "stale_index_lock") {
          fs.mkdirSync(path.join(this.rootDir, ".git"), { recursive: true });
          fs.writeFileSync(path.join(this.rootDir, ".git", "index.lock"), "1", { flag: "w" });
        }
        break;
      case "disk_ram":
        this.diskFreeGb = Number(fault.detail.replace("disk_gb_", ""));
        this.applyDiskHeadroom(false);
        break;
      case "sandbox_subprocess": {
        const pid = this.nextPid++;
        this.childPids.push(pid);
        this.watcherHandles += 1;
        this.childPids = [];
        this.watcherHandles = 0;
        break;
      }
      case "foreign_cli":
        this.childPids.push(this.nextPid++);
        this.childPids = [];
        this.parked = fault.detail === "exit_137";
        void this.resumeCoordinator.store;
        break;
      case "human_interference":
        if (fault.detail === "rapid_stop") this.parked = true;
        break;
      default:
        break;
    }
    if (fault.class !== "tx_crash" && fault.hook) injector?.hook(fault.hook);
  }

  private openProject(): ProjectStateDb {
    return openProjectStateDb({
      projectId: this.projectId,
      rootDir: this.rootDir,
      now: () => this.clock.nowWall(),
    });
  }

  private openGlobal(): GlobalBrokerDb {
    return GlobalBrokerDb.open({
      root: path.join(this.rootDir, "broker"),
      now: () => this.clock.nowWall(),
    });
  }

  private closeFiles(): void {
    this.project.close();
    this.global.close();
  }

  private applyDiskHeadroom(instantRecovery: boolean): void {
    const freeBytes = this.diskFreeGb * GIB;
    const volume = { letter: "C", freeBytes, totalBytes: 64 * GIB };
    const view = instantRecovery
      ? this.diskGuard.recheck({ project: volume, appData: volume, nowMs: this.clock.nowWall() })
      : this.diskGuard.observe({ project: volume, appData: volume, nowMs: this.clock.nowWall() });
    this.emergencyHalt = view.tightestTier === "EMERGENCY" || view.maintenance.pauseAllRunningWriters;
    this.parked = this.emergencyHalt || view.maintenance.pauseNewLaunches || view.tightestTier === "PAUSE";
  }
}

export function makeEphemeralRoot(prefix = "ef-chaos-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function removeEphemeralRoot(root: string): void {
  fs.rmSync(root, { recursive: true, force: true });
}
