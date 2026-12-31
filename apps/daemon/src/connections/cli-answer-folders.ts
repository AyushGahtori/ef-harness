/**
 * The empty folders EF asks `agy` in. EF removes its own when it exits; a run that crashed could not, so the next start
 * does. The process id in the name says whose a folder is, so one a live process still uses is left alone.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { assertOwnedFolder, removeSync } from "@ef-harness/db";

const PREFIX = "ef-agy-answer-";
/** The prefix, the maker's process id, and the six characters `mkdtemp` adds: nothing else is EF's to remove. */
const OWN_NAME = /^ef-agy-answer-(\d+)-[A-Za-z0-9]{6}$/;

let folder: string | undefined;
let removesOnExit = false;

const remove = (dir: string): void => {
  try {
    assertOwnedFolder(dir, path.dirname(dir));
    // No waiting: this also runs while EF exits.
    removeSync(dir, 0);
  } catch {
    // Windows holds it while a process works in it: the next start takes it.
  }
};

/** One per EF process, private to this user, so a conversation is resumed where it began. */
export function answerFolder(): string {
  if (!folder || !fs.existsSync(folder)) folder = fs.mkdtempSync(path.join(os.tmpdir(), `${PREFIX}${String(process.pid)}-`));
  if (!removesOnExit) {
    removesOnExit = true;
    process.once("exit", () => {
      if (folder) remove(folder);
    });
  }
  return folder;
}

/** A process of another user answers "not permitted", and still runs. */
function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

export async function removeLeftoverAnswerFolders(tempDir: string = os.tmpdir()): Promise<void> {
  const names = await fs.promises.readdir(tempDir).catch(() => []);
  for (const name of names) {
    const owner = OWN_NAME.exec(name)?.[1];
    if (owner === undefined || running(Number(owner))) continue;
    const dir = path.join(tempDir, name);
    // A real folder only: a link of that name could point anywhere.
    const found = await fs.promises.lstat(dir).catch(() => null);
    if (found?.isDirectory()) remove(dir);
  }
}

let swept = false;
/** Once per process, without holding up the start. */
export function sweepAnswerFoldersOnce(): void {
  if (swept) return;
  swept = true;
  void removeLeftoverAnswerFolders();
}
