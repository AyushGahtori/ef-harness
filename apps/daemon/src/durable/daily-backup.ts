import fs from "node:fs";
import path from "node:path";
import {
  DAILY_BACKUP_RETENTION,
  runDailyRollingBackup,
  type DailyRollingBackupResult,
} from "@ef-harness/db";

export interface ActiveStateDbEntry {
  readonly projectId: string;
  readonly stateDbPath: string;
}

export interface DailyBackupHelperOptions {
  readonly globalDbPath: string;
  readonly globalBackupsDir: string;
  readonly listActiveStateDbs: () => readonly ActiveStateDbEntry[];
  readonly maxCopies?: number;
  readonly now?: () => number;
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

  runOnce(): DailyBackupSweepReport {
    const timestamp = this.now();
    const errors: Array<{ readonly target: string; readonly error: string }> = [];
    let globalResult: DailyRollingBackupResult | null = null;

    if (fs.existsSync(this.options.globalDbPath)) {
      try {
        globalResult = runDailyRollingBackup({
          dbPath: this.options.globalDbPath,
          backupsDir: this.options.globalBackupsDir,
          targetDb: "global",
          now: timestamp,
          maxCopies: this.maxCopies,
        });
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
        projects[entry.projectId] = runDailyRollingBackup({
          dbPath: entry.stateDbPath,
          backupsDir: path.join(path.dirname(entry.stateDbPath), "backups"),
          targetDb: "state",
          now: timestamp,
          maxCopies: this.maxCopies,
        });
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
      this.runOnce();
    }, 0);
    initial.unref?.();
    this.timer = setInterval(() => {
      this.runOnce();
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }
}
