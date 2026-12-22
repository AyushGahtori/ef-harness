/**
 * `project.openFolder {projectId}`: shows a project's folder in the file manager. The path comes from EF's own project
 * list, never from the caller, so a page cannot ask for any other folder to be opened.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";

export interface FolderRecord {
  readonly id: string;
  readonly path: string;
}

export function openInFileManager(folder: string): void {
  const command = process.platform === "win32" ? "explorer.exe" : process.platform === "darwin" ? "open" : "xdg-open";
  const child = spawn(command, [folder], { detached: true, stdio: "ignore" });
  child.on("error", () => undefined);
  child.unref();
}

export function openProjectFolder(
  records: readonly FolderRecord[],
  params: Record<string, unknown>,
  open: (folder: string) => void = openInFileManager,
): { opened: boolean; path?: string; reason?: string } {
  const record = records.find((entry) => entry.id === params.projectId);
  if (!record) return { opened: false, reason: "EF does not know that project." };
  if (!fs.existsSync(record.path) || !fs.statSync(record.path).isDirectory()) {
    return { opened: false, reason: `The folder ${record.path} is not there any more.` };
  }
  open(record.path);
  return { opened: true, path: record.path };
}
