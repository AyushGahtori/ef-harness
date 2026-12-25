import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/**
 * Whether tasks of this project may be given a test file: a new project, whose setup installs vitest, or one whose
 * package.json already lists it. A half-built project without it plans as before.
 */
export function projectRunsVitest(workspaceDir: string, built: boolean): boolean {
  const lists = (text: string): boolean => /"vitest"\s*:/.test(text);
  if (built) {
    const shown = spawnSync("git", ["-C", workspaceDir, "show", "harness/integration:package.json"], { encoding: "utf8", windowsHide: true, timeout: 20_000 });
    return shown.status === 0 && lists(shown.stdout);
  }
  const file = path.join(workspaceDir, "package.json");
  return !fs.existsSync(file) || lists(fs.readFileSync(file, "utf8"));
}
