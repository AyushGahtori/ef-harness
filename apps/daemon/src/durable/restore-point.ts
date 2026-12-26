/**
 * D2 "Restore an earlier version": the saved copies of a project's records, in plain words, and putting one back.
 * Nothing is deleted from the project folder: restored plan files are written over the current ones, and the state as it
 * was just before the restore is saved first. The build's code goes back with the records: `harness/integration` moves to
 * the commit the copy noted. Build branches are renamed, never deleted, and the person's branches and files are not touched.
 */
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  APP_SUPPORTED_SCHEMA_VERSION,
  assertDatabaseFileHealthy,
  codeFileOf,
  deleteOwnedFolder,
  planCopyOf,
  PRODUCTION_SCHEMA_VERSION,
  restoreVacuumBackup,
} from "@ef-harness/db";
import { execGit } from "../execution/git-exec.js";
import { checkpointFolder, dropHeldCheckpoints } from "../resume/checkpoint-store.js";
import { backupWithCode, CHECKPOINTS_IN_COPY, readCode, type CodeRecord } from "./code-record.js";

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

export interface KeptBranches {
  readonly keptBranches: readonly { readonly from: string; readonly to: string }[];
  readonly notKept: readonly { readonly branch: string; readonly why: string }[];
  /** For the person: what happened to the code, and any branch that could not be set aside. */
  readonly note?: string;
}

/** Features with finished work in the records; none when the copy holds no build. */
function featuresWithWork(dbPath: string): Set<string> {
  try {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const rows = db.prepare("SELECT DISTINCT feature FROM task_runtime WHERE state IN ('ACCEPTED', 'MERGED_TO_FEATURE')").all();
      return new Set(rows.map((row) => String(row.feature)));
    } finally {
      db.close();
    }
  } catch {
    return new Set();
  }
}

const INTEGRATION = "refs/heads/harness/integration";
const NOT_TURNED = "The code was not turned back";

/** True when `dir` is `parent` or inside it. */
function inside(dir: string, parent: string): boolean {
  const real = (value: string): string => (fs.existsSync(value) ? fs.realpathSync(value) : path.resolve(value));
  const rest = path.relative(real(parent), real(dir));
  return !rest.startsWith("..") && !path.isAbsolute(rest);
}

/**
 * True when the folder moved since the copy and now holds work of the build (`build` is its branch before the restore):
 * merged, squashed or copied over. Null when the copy did not note where the folder was, so nothing can be said.
 */
async function folderGotBuildWork(git: (...args: string[]) => ReturnType<typeof execGit>, recorded: CodeRecord, build: string): Promise<boolean | null> {
  const then = recorded.head;
  if (!then) return null;
  if ((await git("rev-parse", "--verify", "-q", "HEAD")).stdout.trim() === then) return false;
  const shared = (await git("merge-base", build, "HEAD")).stdout.trim();
  if (shared !== "" && (await git("merge-base", "--is-ancestor", shared, then)).status !== 0) return true;
  // Squashed: no commit of the build is in the folder, but files it changed read the same there.
  const names = async (from: string, to: string): Promise<string[]> =>
    (await git("diff", "--name-only", "--no-renames", from, to, "--", ".", ":(exclude).ef-harness")).stdout.split(/\r?\n/).filter(Boolean);
  const differ = new Set(await names("HEAD", build));
  return (await names(then, build)).some((file) => !differ.has(file));
}

/**
 * Moves `harness/integration` to the commit the restored copy noted, after setting the current one aside as
 * `harness/kept/<time>/integration`. Nothing moves when that could touch something of the person's.
 */
async function turnCodeBack(
  workspaceDir: string,
  dataDir: string,
  recorded: CodeRecord | undefined,
  stamp: string,
): Promise<{ readonly turned: boolean; readonly note?: string }> {
  if (!fs.existsSync(path.join(workspaceDir, ".git"))) return { turned: false };
  const git = (...args: string[]) => execGit(["-C", workspaceDir, ...args]);
  const found = await git("rev-parse", "--verify", "-q", INTEGRATION);
  const current = found.status === 0 ? found.stdout.trim() : null;
  if (recorded === undefined) {
    return current === null ? { turned: false } : { turned: false, note: `${NOT_TURNED}: this copy was saved before EF noted which code goes with it.` };
  }
  const target = recorded.integration;
  const inFolder = current !== null && (await folderGotBuildWork(git, recorded, current));
  const unknown = "EF cannot tell whether your folder holds work of the newer build: this copy did not note where your folder was.";
  if (current === target) return { turned: true, ...(inFolder === false ? {} : { note: inFolder === null ? unknown : "What the build put into your folder since then is still there." }) };
  const stay = (why: string) => ({ turned: false, note: `${NOT_TURNED}: ${why}` });
  if (target !== null && (await git("cat-file", "-e", `${target}^{commit}`)).status !== 0) {
    return stay("the commit this copy was saved with is no longer in the project's git.");
  }
  if ((await git("symbolic-ref", "-q", "HEAD")).stdout.trim() === INTEGRATION) {
    return stay("your folder is on harness/integration itself. Switch to your own branch, then restore this copy again.");
  }
  // Planning writes and removes the features' journey checks itself, so those are no work of yours either.
  const changes = await git("status", "--porcelain", "--untracked-files=all", "--", ".", ":(exclude).ef-harness", ":(exclude,glob)features/*/journey.test.mjs");
  if (changes.status !== 0 || changes.stdout.trim() !== "") {
    return stay("your folder has changes that are not saved in git. Commit or undo them, then restore this copy again.");
  }
  // A folder of EF's own that has the branch open is taken off it; its files stay. Any other folder blocks the move.
  let folder = "";
  for (const line of (await git("worktree", "list", "--porcelain")).stdout.split(/\r?\n/)) {
    if (line.startsWith("worktree ")) folder = line.slice("worktree ".length);
    if (line !== `branch ${INTEGRATION}`) continue;
    if (!inside(folder, dataDir) || (await execGit(["-C", folder, "checkout", "--detach"])).status !== 0) {
      return stay(`harness/integration is open in another folder (${folder}). Close it there, then restore this copy again.`);
    }
  }
  const kept = `harness/kept/${stamp}/integration`;
  if (current === null) {
    const made = await git("branch", "harness/integration", target!);
    return made.status === 0 ? { turned: true, note: "The code of that build is back on harness/integration." } : stay(made.stderr.trim());
  }
  // With no build at that time the branch only changes its name; otherwise a copy of it is kept and it moves.
  const aside = target === null ? await git("branch", "-m", "harness/integration", kept) : await git("branch", kept, current);
  if (aside.status !== 0) return stay(aside.stderr.trim());
  if (target !== null) {
    const moved = await git("update-ref", INTEGRATION, target, current);
    if (moved.status !== 0) return stay(moved.stderr.trim());
  }
  // Work already put into the person's folder stays there, and the next build starts from it.
  return {
    turned: true,
    note: inFolder
      ? `The build's own branch is back to what it was then, and the newer code is kept as ${kept}. Your folder was not changed: what the build put into it since then is still there.`
      : `The code is back to what it was then. The newer code is kept as ${kept}.${inFolder === null ? ` ${unknown}` : ""}`,
  };
}

/** The feature branches as the copy noted them, for the features whose work the restored records hold. */
async function bringBackFeatureBranches(dbPath: string, workspaceDir: string, recorded: CodeRecord, stamp: string): Promise<void> {
  const git = (...args: string[]) => execGit(["-C", workspaceDir, ...args]);
  for (const feature of featuresWithWork(dbPath)) {
    const sha = recorded.features[feature];
    if (sha === undefined || (await git("cat-file", "-e", `${sha}^{commit}`)).status !== 0) continue;
    const branch = `harness/f/${feature}`;
    const now = (await git("rev-parse", "--verify", "-q", `refs/heads/${branch}`)).stdout.trim();
    if (now === sha) continue;
    if (now !== "" && (await git("branch", "-m", branch, `harness/kept/${stamp}/${feature}`)).status !== 0) continue;
    await git("branch", branch, sha);
  }
}

/** The records are back; now the code and the branches of the build are made to fit them. */
async function fitCode(dbPath: string, workspaceDir: string, recorded: CodeRecord | undefined): Promise<KeptBranches> {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const code = await turnCodeBack(workspaceDir, path.dirname(dbPath), recorded, stamp);
  const branches = await keepUnknownFeatureBranches(dbPath, workspaceDir, stamp);
  if (code.turned && recorded) await bringBackFeatureBranches(dbPath, workspaceDir, recorded, stamp);
  const note = [code.note, branches.note].filter(Boolean).join(" ");
  return { ...branches, ...(note === "" ? {} : { note }) };
}

/**
 * The next build would silently go on from a `harness/f/<feature>` branch of the build the records have just forgotten.
 * Such a branch moves to `harness/kept/<time>/<feature>`; a folder that has it open follows the new name.
 */
async function keepUnknownFeatureBranches(dbPath: string, workspaceDir: string, stamp: string): Promise<KeptBranches> {
  const keptBranches: { from: string; to: string }[] = [];
  const notKept: { branch: string; why: string }[] = [];
  // Without its own `.git`, git would answer for a repository around the folder.
  if (!fs.existsSync(path.join(workspaceDir, ".git"))) return { keptBranches, notKept };
  const git = (...args: string[]) => execGit(["-C", workspaceDir, ...args]);
  const listed = await git("for-each-ref", "--format=%(refname:short)", "refs/heads/harness/f/");
  if (listed.status !== 0) return { keptBranches, notKept };
  const known = featuresWithWork(dbPath);
  for (const branch of listed.stdout.split(/\r?\n/).filter(Boolean)) {
    const feature = branch.slice("harness/f/".length);
    if (known.has(feature)) continue;
    if ((await git("merge-base", "--is-ancestor", `refs/heads/${branch}`, "refs/heads/harness/integration")).status === 0) continue;
    const to = `harness/kept/${stamp}/${feature}`;
    const moved = await git("branch", "-m", branch, to);
    if (moved.status === 0) keptBranches.push({ from: branch, to });
    else notKept.push({ branch, why: moved.stderr.trim() });
  }
  if (notKept.length === 0) return { keptBranches, notKept };
  const names = notKept.map((item) => item.branch).join(", ");
  return { keptBranches, notKept, note: `These branches of the earlier build could not be renamed, so the next build would go on from them: ${names}.` };
}

/** The folders of the plan files that hold only what EF writes, one file per part of the plan. */
const WRITTEN_PER_PART = ["tasks", "features", "diagrams"];

/**
 * The plan files become the copy's: a file written for a part the copy does not have would still say it is planned.
 * The present files were saved just before, so nothing is lost. The saved planning steps go back with them.
 */
function putPlanBack(copy: string, planDir: string, dataDir: string): void {
  for (const folder of WRITTEN_PER_PART) {
    const current = path.join(planDir, folder);
    if (!fs.existsSync(current) || !fs.existsSync(path.join(copy, folder))) continue;
    // Files only: EF writes no folder in there, so one is the person's and stays.
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (!entry.isDirectory() && !fs.existsSync(path.join(copy, folder, entry.name))) fs.rmSync(path.join(current, entry.name), { force: true });
    }
  }
  const steps = path.join(copy, CHECKPOINTS_IN_COPY);
  fs.cpSync(copy, planDir, { recursive: true, force: true, filter: (source) => path.basename(source) !== CHECKPOINTS_IN_COPY });
  if (!fs.existsSync(steps)) return;
  dropHeldCheckpoints(dataDir);
  deleteOwnedFolder(checkpointFolder(dataDir), dataDir);
  fs.cpSync(steps, checkpointFolder(dataDir), { recursive: true });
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
}): Promise<{ readonly restored: string; readonly planFiles: boolean } & KeptBranches> {
  const backupsDir = path.join(path.dirname(input.dbPath), "backups");
  if (!NAME.test(input.id) || !fs.existsSync(path.join(backupsDir, input.id))) throw new Error("That earlier version does not exist.");
  const source = path.join(backupsDir, input.id);
  assertDatabaseFileHealthy(source, "state");
  const aside = `${source}.restoring`;
  const asidePlans = `${aside}.plans`;
  fs.copyFileSync(source, aside);
  const hadPlans = fs.existsSync(planCopyOf(source));
  if (hadPlans) fs.cpSync(planCopyOf(source), asidePlans, { recursive: true });
  const recorded = readCode(source);
  const planDir = path.join(input.workspaceDir, ".ef-harness", "plans");
  try {
    backupWithCode({ dbPath: input.dbPath, backupsDir, step: "restore", planDir, workspaceDir: input.workspaceDir });
    await input.close();
    await restoreVacuumBackup(input.dbPath, aside);
    if (hadPlans) putPlanBack(asidePlans, planDir, path.dirname(input.dbPath));
    return { restored: input.id, planFiles: hadPlans, ...(await fitCode(input.dbPath, input.workspaceDir, recorded)) };
  } catch (error) {
    // Saving the current state may have pushed the chosen copy out; a restore that failed must be able to run again.
    if (!fs.existsSync(source)) {
      if (recorded) fs.writeFileSync(codeFileOf(source), JSON.stringify(recorded), "utf8");
      if (hadPlans) fs.cpSync(asidePlans, planCopyOf(source), { recursive: true });
      fs.copyFileSync(aside, source);
    }
    throw error;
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
}): Promise<{ readonly restored: string; readonly planFiles: boolean; readonly keptIn: string } & KeptBranches> {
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
  if (hadPlans) putPlanBack(planCopyOf(source), planDir, path.dirname(input.dbPath));
  return { restored: input.id, planFiles: hadPlans, keptIn, ...(await fitCode(input.dbPath, input.workspaceDir, readCode(source))) };
}
