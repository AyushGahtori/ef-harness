/**
 * Which code goes with a saved copy of the records: the commit of `harness/integration` and of each feature branch at
 * that moment, noted beside the copy so a restore can bring the code back with the records.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { codeFileOf, planCopyOf, runBackupBefore } from "@ef-harness/db";
import { checkpointFolder, flushCheckpointWrites } from "../resume/checkpoint-store.js";

export interface CodeRecord {
  /** Null when there was no build yet. */
  readonly integration: string | null;
  readonly features: Readonly<Record<string, string>>;
  /** Where the folder itself was; absent in copies saved before this was noted. */
  readonly head?: string | null;
}

/** Undefined when git could not be asked, so that no copy claims to know what it does not. */
export function codeNow(workspaceDir: string): CodeRecord | undefined {
  // Without its own `.git`, git would answer for a repository around the folder.
  if (!fs.existsSync(path.join(workspaceDir, ".git"))) return { integration: null, features: {}, head: null };
  const listed = spawnSync("git", ["-C", workspaceDir, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads/harness/integration", "refs/heads/harness/f/"], { encoding: "utf8", windowsHide: true, timeout: 20_000 });
  if (listed.status !== 0) return undefined;
  const features: Record<string, string> = {};
  let integration: string | null = null;
  for (const line of listed.stdout.split(/\r?\n/).filter(Boolean)) {
    const [ref = "", sha = ""] = line.split(" ");
    if (ref === "refs/heads/harness/integration") integration = sha;
    else features[ref.slice("refs/heads/harness/f/".length)] = sha;
  }
  const head = spawnSync("git", ["-C", workspaceDir, "rev-parse", "--verify", "-q", "HEAD"], { encoding: "utf8", windowsHide: true, timeout: 20_000 });
  return { integration, features, head: head.stdout?.trim() || null };
}

export function noteCode(backupFile: string, workspaceDir: string): void {
  const code = codeNow(workspaceDir);
  if (code !== undefined) fs.writeFileSync(codeFileOf(backupFile), JSON.stringify(code), "utf8");
}

export function readCode(backupFile: string): CodeRecord | undefined {
  try {
    return JSON.parse(fs.readFileSync(codeFileOf(backupFile), "utf8")) as CodeRecord;
  } catch {
    return undefined;
  }
}

/** Inside a copy of the plan files: the saved planning steps that belong to that plan. */
export const CHECKPOINTS_IN_COPY = ".checkpoints";

/** `runBackupBefore`, noting the code of the folder and keeping the saved planning steps too. */
export function backupWithCode(options: Parameters<typeof runBackupBefore>[0] & { readonly workspaceDir?: string }): string {
  const code = options.workspaceDir === undefined ? undefined : codeNow(options.workspaceDir);
  const copy = runBackupBefore({ ...options, ...(code ? { code: JSON.stringify(code) } : {}) });
  flushCheckpointWrites();
  const steps = checkpointFolder(path.dirname(options.dbPath));
  if (fs.existsSync(planCopyOf(copy)) && fs.existsSync(steps)) fs.cpSync(steps, path.join(planCopyOf(copy), CHECKPOINTS_IN_COPY), { recursive: true });
  return copy;
}
