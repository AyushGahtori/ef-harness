// Job managers for the provider tests. On Windows the native job path needs a writer-backed registry, so each call
// gets its own sqlite state file in a temp folder. closeJobStores() releases them after each test.
import { openProjectStateDb, type ProjectStateDb } from "@ef-harness/db";
import { tempDir } from "@ef-harness/test-kit";
import { SqliteEnvProcessStore, TrackingWindowsJobManager } from "../../src/index.js";

const opened: ProjectStateDb[] = [];

export function registryBackedJobs(label: string): TrackingWindowsJobManager {
  const stateDb = openProjectStateDb({ projectId: label, rootDir: tempDir(`jobs-${label}`), appVersion: "0.0.0" });
  opened.push(stateDb);
  return new TrackingWindowsJobManager({ registry: new SqliteEnvProcessStore(stateDb) });
}

export function closeJobStores(): void {
  for (const stateDb of opened.splice(0)) stateDb.close();
}
