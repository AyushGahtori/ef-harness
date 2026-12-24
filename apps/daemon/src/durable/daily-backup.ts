import fs from "node:fs";
import path from "node:path";
import { DAILY_BACKUP_RETENTION, type DailyRollingBackupResult } from "@ef-harness/db";
import { runStartupProbeJob } from "../bootstrap/startup-probe-runner.js";
import { noteCode } from "./code-record.js";

export interface ActiveStateDbEntry {
  readonly projectId: string;
  readonly stateDbPath: string;
  /** The project's folder, so the copy can note which code goes with it. */
  readonly workspaceDir?: string;
}

export interface DailyBackupHelperOptions {
  readonly globalDbPath: string;
  readonly globalBackupsDir: string;
  readonly listActiveStateDbs: () => readonly ActiveStateDbEntry[];
  readonly maxCopies?: number;
  readonly now?: () => number;
  /** Test seam: the worker the copies run on. */
  readonly workerFile?: string;
  readonly log?: (level: "info" | "warn" | "error", msg: string, fields: Record<string, unknown>) => void;
}

export interface DailyBackupSweepReport {
  readonly global: DailyRollingBackupResult | null;
  readonly projects: Readonly<Record<string, DailyRollingBackupResult>>;
  readonly errors: readonly { readonly target: string; readonly error: string }[];
}

/**
 * Keeps 7 rolling daily SQLite backups (`VACUUM INTO` + `PRAGMA quick_check`) of `global.db`
 * and every active project's `state.db` (Fusion §15.4 G).
 */
export class DailyBackupHelper {
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly maxCopies: number;
  private readonly now: () => number;

  constructor(private readonly options: DailyBackupHelperOptions) {
    this.maxCopies = Math.max(1, options.maxCopies ?? DAILY_BACKUP_RETENTION);
    this.now = options.now ?? Date.now;
  }

  /** One copy, on a worker thread: `VACUUM INTO` and `quick_check` of a large file must not stall the daemon (S7). */
  private copy(dbPath: string, backupsDir: string, targetDb: "global" | "state", now: number): Promise<DailyRollingBackupResult> {
    return runStartupProbeJob<DailyRollingBackupResult>(
      { job: "daily-backup", options: { dbPath, backupsDir, targetDb, now, maxCopies: this.maxCopies } },
      { timeoutMs: 600_000, ...(this.options.workerFile === undefined ? {} : { workerFile: this.options.workerFile }) },
    );
  }

  async runOnce(): Promise<DailyBackupSweepReport> {
    const timestamp = this.now();
    const errors: Array<{ readonly target: string; readonly error: string }> = [];
    let globalResult: DailyRollingBackupResult | null = null;

    if (fs.existsSync(this.options.globalDbPath)) {
      try {
        globalResult = await this.copy(this.options.globalDbPath, this.options.globalBackupsDir, "global", timestamp);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        errors.push({ target: "global", error: message });
        this.options.log?.("warn", "daily_backup.global_failed", { error: message });
      }
    }

    const projects: Record<string, DailyRollingBackupResult> = {};
    for (const entry of this.options.listActiveStateDbs()) {
      if (!fs.existsSync(entry.stateDbPath)) continue;
      try {
        const copied = await this.copy(entry.stateDbPath, path.join(path.dirname(entry.stateDbPath), "backups"), "state", timestamp);
        if (copied.created && entry.workspaceDir !== undefined) noteCode(copied.path, entry.workspaceDir);
        projects[entry.projectId] = copied;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        errors.push({ target: entry.projectId, error: message });
        this.options.log?.("warn", "daily_backup.state_failed", { projectId: entry.projectId, error: message });
      }
    }

    return { global: globalResult, projects, errors };
  }

  start(intervalMs = 6 * 60 * 60 * 1000): void {
    if (this.timer) return;
    const initial = setTimeout(() => {
      void this.runOnce();
    }, 0);
    initial.unref?.();
    this.timer = setInterval(() => {
      void this.runOnce();
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }
}
