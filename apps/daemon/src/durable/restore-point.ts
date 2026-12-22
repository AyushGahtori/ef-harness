/**
 * D2 "Restore an earlier version": the saved copies of a project's records, in plain words, and putting one back.
 * Nothing is deleted from the project folder: restored plan files are written over the current ones, and the state as it
 * was just before the restore is saved first.
 */
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { assertDatabaseFileHealthy, planCopyOf, restoreVacuumBackup, runBackupBefore } from "@ef-harness/db";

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
};

export function listRestorePoints(backupsDir: string): RestorePoint[] {
  if (!fs.existsSync(backupsDir)) return [];
  return fs
    .readdirSync(backupsDir)
    .filter((name) => NAME.test(name))
    .map((name) => {
      const file = path.join(backupsDir, name);
      const stamped = /^before-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z-(.+)\.db$/.exec(name);
      const at = stamped ? Date.parse(`${stamped[1]!}T${stamped[2]!}:${stamped[3]!}:${stamped[4]!}.${stamped[5]!}Z`) : fs.statSync(file).mtimeMs;
      const step = stamped ? (STEPS[stamped[6]!] ?? `Before ${stamped[6]!}`) : "Daily copy";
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
      const row = db.prepare("SELECT value FROM meta WHERE key = 'pipeline_plan'").get() as { value?: string } | undefined;
      if (!row?.value) return "no plan yet";
      const plan = JSON.parse(row.value) as { status?: string; tasks?: unknown[] };
      const tasks = plan.tasks?.length ?? 0;
      const state = plan.status === "plan_preview" || plan.status === "approved" ? "plan ready" : `plan ${String(plan.status ?? "unknown").replaceAll("_", " ")}`;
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
