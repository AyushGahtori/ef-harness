import fs from "node:fs";
import path from "node:path";

/** The folders harnessd writes a project's plan and feature files into. */
const EF_FOLDERS = [".ef-harness/draft", ".ef-harness/plans", "features"];
const MAX_FILES = 400;

/** The files EF created in a project folder, as `/`-separated paths relative to it. Missing folders list nothing. */
export function listProjectFiles(directory: string): string[] {
  const found: string[] = [];
  const walk = (relative: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(path.join(directory, relative), { withFileTypes: true });
    } catch {
      return;
    }
    // A folder's own files first, so the main plan documents lead the list.
    for (const entry of entries.sort((a, b) => Number(a.isDirectory()) - Number(b.isDirectory()) || a.name.localeCompare(b.name))) {
      if (found.length >= MAX_FILES) return;
      const child = `${relative}/${entry.name}`;
      if (entry.isDirectory()) walk(child);
      else if (entry.isFile()) found.push(child);
    }
  };
  for (const folder of EF_FOLDERS) walk(folder);
  return found;
}

/** True when the folder, or a folder above it, is a git repository: OpenCode's Review tab has changes to show only then. */
export function insideGitRepo(directory: string): boolean {
  let dir = path.resolve(directory);
  for (;;) {
    if (fs.existsSync(path.join(dir, ".git"))) return true;
    const parent = path.dirname(dir);
    if (parent === dir) return false;
    dir = parent;
  }
}
