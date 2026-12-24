import fs from "node:fs";
import path from "node:path";
import { openProjectStateDb, resolveProjectPaths } from "@ef-harness/db";
import { openHarnessDatabases } from "./databases.js";
import { startupTrace } from "./startup-trace.js";

/**
 * Opens and closes the databases the daemon is about to use, so their migrations and repairs run on the caller's thread
 * (a worker at startup) and not on the daemon's event loop. A failure here is left to the real open, which reports it.
 */
export async function prepareDatabases(globalPath: string, statePath: string, appVersion: string): Promise<null> {
  const profile = path.dirname(globalPath);
  try {
    const opened = openHarnessDatabases(globalPath, statePath, appVersion);
    try {
      // The project that startup recovery reopens. Only an existing database is opened; none is created.
      const workspaceDir = opened.broker.getSetting("active_workspace_dir");
      const record =
        typeof workspaceDir === "string" && workspaceDir.length > 0
          ? opened.broker.listProjects().find((project) => samePath(project.path, workspaceDir))
          : undefined;
      if (record && fs.existsSync(resolveProjectPaths(record.id, profile).databasePath)) {
        startupTrace(profile, "prepare: project database");
        openProjectStateDb({ projectId: record.id, rootDir: profile, appVersion }).close();
      }
    } finally {
      startupTrace(profile, "prepare: close");
      await opened.queue.drainAndClose();
      opened.readers.closeAll();
      opened.broker.close();
      opened.project.close();
      opened.telemetry.close();
    }
  } catch {
    // The daemon's own open meets the same failure and says what it is.
  }
  return null;
}

function samePath(left: string, right: string): boolean {
  const normal = (value: string): string => (process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value));
  return normal(left) === normal(right);
}
