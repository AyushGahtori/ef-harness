import fs from "node:fs";
import path from "node:path";
import { repoProfile } from "@ef-harness/brownfield";
import type { ProjectStateDb } from "@ef-harness/db";

/** For plan writing: the test command of an existing repository (null: it has none), and nothing for a new project. */
export function ownTestCommand(stateDb: ProjectStateDb, workspaceDir: string): { readonly testCommand?: string | null } {
  if (!repoProfile.isExistingRepo(repoProfile.readRepoProfile(stateDb))) return {};
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(workspaceDir, "package.json"), "utf8")) as { packageManager?: string; scripts?: Record<string, string> };
    const manager = fs.existsSync(path.join(workspaceDir, "yarn.lock"))
      ? "yarn"
      : fs.existsSync(path.join(workspaceDir, "package-lock.json")) || pkg.packageManager?.startsWith("npm")
        ? "npm"
        : "pnpm";
    // What `npm init` writes is no test.
    const script = pkg.scripts?.["test"];
    return { testCommand: script && !script.includes("no test specified") ? `${manager} run test` : null };
  } catch {
    return { testCommand: null };
  }
}
