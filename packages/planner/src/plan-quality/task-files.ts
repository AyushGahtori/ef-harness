import fs from "node:fs";
import path from "node:path";

/** `tasks/NNN-<slug>.md`, the one-file-per-task layout written by the gold plan renderer. */
const TASK_FILE = /^\d{3,}-[a-z0-9-]+\.md$/;

/**
 * The task text of a plan folder, as one string the task parser reads: every `tasks/NNN-<slug>.md` in
 * number order. A folder written before the one-file-per-task layout has no `tasks/`; then the older
 * `IMPLEMENTATION_TASKS.md` is returned unchanged.
 */
export function readTaskFiles(planDir: string): string {
  const dir = path.join(planDir, "tasks");
  if (!fs.existsSync(dir)) {
    const legacy = path.join(planDir, "IMPLEMENTATION_TASKS.md");
    return fs.existsSync(legacy) ? fs.readFileSync(legacy, "utf8") : "";
  }
  return fs
    .readdirSync(dir)
    .filter((name) => TASK_FILE.test(name))
    .sort((a, b) => a.localeCompare(b))
    .map((name) => fs.readFileSync(path.join(dir, name), "utf8"))
    .join("\n");
}
