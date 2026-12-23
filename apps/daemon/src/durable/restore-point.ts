/**
 * D2 "Restore an earlier version": the saved copies of a project's records, in plain words, and putting one back.
 * Nothing is deleted from the project folder: restored plan files are written over the current ones, and the state as it
 * was just before the restore is saved first.
 */
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  APP_SUPPORTED_SCHEMA_VERSION,
  assertDatabaseFileHealthy,
  planCopyOf,
  PRODUCTION_SCHEMA_VERSION,
  restoreVacuumBackup,
  runBackupBefore,
} from "@ef-harness/db";

export interface RestorePoint {
  readonly id: string;
  readonly at: number;
  readonly description: string;
  readonly hasPlanFiles: boolean;
}

const NAME = /^(before-[A-Za-z0-9-]+|daily-state-\d{4}-\d{2}-\d{2})\.db$/;
const STEPS: Readonly<Record<string, string>> = {
  build: "Before the build",
  redesign: "Before planning again",
  "plan-change": "Before a plan change",
  restore: "Before an earlier version was restored",
  clear: "Before the session was cleared",
};

export function listRestorePoints(backupsDir: string, matching: RegExp = NAME): RestorePoint[] {
  if (!fs.existsSync(backupsDir)) return [];
  return fs
    .readdirSync(backupsDir)
    .filter((name) => matching.test(name))
    .map((name) => {
      const file = path.join(backupsDir, name);
      const stamped = /^before-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z-(.+)\.db$/.exec(name);
      const at = stamped ? Date.parse(`${stamped[1]!}T${stamped[2]!}:${stamped[3]!}:${stamped[4]!}.${stamped[5]!}Z`) : fs.statSync(file).mtimeMs;
      const step = stamped ? (STEPS[stamped[6]!] ?? `Before ${stamped[6]!}`) : name.startsWith("pre-migration-") ? "Before an update" : "Daily copy";
      const when = new Date(at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
      return { id: name, at, description: [step, when, planLine(file)].filter(Boolean).join(", "), hasPlanFiles: fs.existsSync(planCopyOf(file)) };
    })
    .sort((left, right) => right.at - left.at);
}

/** "plan ready, 39 tasks", read from the copy itself; empty when the copy holds no plan. */
function planLine(file: string): string {
  try {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const row = db.prepare("SELECT value FROM meta WHERE key = 'pipeline_plan_snapshot'").get() as { value?: string } | undefined;
      if (!row?.value) return "no plan yet";
      const plan = JSON.parse(row.value) as { status?: string; tasks?: unknown[] };
      const tasks = plan.tasks?.length ?? 0;
      const state = plan.status === "ready" ? "plan ready" : `plan ${String(plan.status ?? "unknown").replaceAll("_", " ")}`;
      return tasks > 0 ? `${state}, ${String(tasks)} tasks` : state;
    } finally {
      db.close();
    }
  } catch {
    return "";
  }
}

/**
 * Puts a copy back. `close` must release the database before it is replaced. The chosen copy is set aside first, because
 * saving the current state can push the oldest copy out.
 */
export async function restorePoint(input: {
  readonly dbPath: string;
  readonly workspaceDir: string;
  readonly id: string;
  readonly close: () => Promise<void> | void;
}): Promise<{ readonly restored: string; readonly planFiles: boolean }> {
  const backupsDir = path.join(path.dirname(input.dbPath), "backups");
  if (!NAME.test(input.id) || !fs.existsSync(path.join(backupsDir, input.id))) throw new Error("That earlier version does not exist.");
  const source = path.join(backupsDir, input.id);
  assertDatabaseFileHealthy(source, "state");
  const aside = `${source}.restoring`;
  const asidePlans = `${aside}.plans`;
  fs.copyFileSync(source, aside);
  const hadPlans = fs.existsSync(planCopyOf(source));
  if (hadPlans) fs.cpSync(planCopyOf(source), asidePlans, { recursive: true });
  const planDir = path.join(input.workspaceDir, ".ef-harness", "plans");
  try {
    runBackupBefore({ dbPath: input.dbPath, backupsDir, step: "restore", planDir });
    await input.close();
    await restoreVacuumBackup(input.dbPath, aside);
    if (hadPlans) fs.cpSync(asidePlans, planDir, { recursive: true, force: true });
    return { restored: input.id, planFiles: hadPlans };
  } finally {
    fs.rmSync(aside, { force: true });
    fs.rmSync(asidePlans, { recursive: true, force: true });
  }
}

/** Copies an older EF can go back to also include the ones taken just before an update changed the data's shape. */
const OLDER_NAME = /^(before-[A-Za-z0-9-]+|daily-state-\d{4}-\d{2}-\d{2}|pre-migration-[A-Za-z0-9._-]+)\.db$/;

function dataVersion(file: string): number | null {
  try {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      return Number((db.prepare("PRAGMA user_version").get() as { user_version?: unknown }).user_version);
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

/** True when a newer EF wrote this project's records, so this copy of EF cannot open the project. */
export function isNewerData(dbPath: string): boolean {
  return fs.existsSync(dbPath) && (dataVersion(dbPath) ?? 0) > APP_SUPPORTED_SCHEMA_VERSION;
}

function readableHere(file: string): boolean {
  const version = dataVersion(file);
  if (version === null || version < PRODUCTION_SCHEMA_VERSION || version > APP_SUPPORTED_SCHEMA_VERSION) return false;
  try {
    assertDatabaseFileHealthy(file, "state");
    return true;
  } catch {
    return false;
  }
}

/** The saved copies this EF can read, newest first. */
export function listReadableCopies(backupsDir: string): RestorePoint[] {
  return listRestorePoints(backupsDir, OLDER_NAME).filter((point) => readableHere(path.join(backupsDir, point.id)));
}

/**
 * For a project a newer EF wrote, which cannot be opened here: copies the current files (database, its journal and the
 * plan files) into a folder of their own that nothing prunes, then puts the chosen readable copy in their place.
 */
export async function restoreOverNewerData(input: {
  readonly dbPath: string;
  readonly workspaceDir: string;
  readonly id: string;
  readonly now?: number;
}): Promise<{ readonly restored: string; readonly planFiles: boolean; readonly keptIn: string }> {
  const backupsDir = path.join(path.dirname(input.dbPath), "backups");
  const source = path.join(backupsDir, input.id);
  if (!OLDER_NAME.test(input.id) || !fs.existsSync(source) || !readableHere(source)) {
    throw new Error("That earlier version does not exist or this EF cannot read it.");
  }
  if (!isNewerData(input.dbPath)) throw new Error("This project's data is not from a newer EF, so nothing was changed.");
  const stamp = new Date(input.now ?? Date.now()).toISOString().replace(/[:.]/g, "-");
  const keptIn = path.join(backupsDir, `newer-${stamp}`);
  fs.mkdirSync(keptIn);
  for (const suffix of ["", "-wal", "-shm"]) {
    const current = `${input.dbPath}${suffix}`;
    if (!fs.existsSync(current)) continue;
    const kept = path.join(keptIn, `${path.basename(input.dbPath)}${suffix}`);
    fs.copyFileSync(current, kept, fs.constants.COPYFILE_EXCL);
    if (fs.statSync(kept).size !== fs.statSync(current).size) throw new Error("The current data could not be copied, so nothing was changed.");
  }
  const planDir = path.join(input.workspaceDir, ".ef-harness", "plans");
  const hadPlans = fs.existsSync(planCopyOf(source));
  if (fs.existsSync(planDir)) fs.cpSync(planDir, path.join(keptIn, "plans"), { recursive: true });
  await restoreVacuumBackup(input.dbPath, source);
  if (hadPlans) fs.cpSync(planCopyOf(source), planDir, { recursive: true, force: true });
  return { restored: input.id, planFiles: hadPlans, keptIn };
}
