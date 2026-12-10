import fs from "node:fs";
import path from "node:path";

/** The folders harnessd writes a project's plan and feature files into. */
const EF_FOLDERS = [".ef-harness/plans", "features"];
const MAX_FILES = 200;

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
