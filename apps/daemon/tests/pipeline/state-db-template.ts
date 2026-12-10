import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll } from "vitest";
import {
  closeOpenProjectStateDbs,
  openProjectStateDb,
  resolveProjectPaths,
  type ProjectStateDb,
} from "@ef-harness/db";

/** Migrate schema once per test file; each open() copies the template DB to a fresh projectId. */
export function installMigratedStateDbTemplate(templateKey: string) {
  const templateProjectId = `${templateKey}-migrated-template`;
  let rootDir = "";
  let projectSeq = 0;
  const openClosers: Array<() => void> = [];

  beforeAll(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), `ef-${templateKey}-state-`));
    openProjectStateDb({ projectId: templateProjectId, rootDir }).close();
  });

  afterAll(() => {
    for (const close of openClosers.splice(0)) close();
    closeOpenProjectStateDbs();
    if (rootDir) {
      fs.rmSync(rootDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
    }
  });

  function open(): { stateDb: ProjectStateDb; projectId: string; rootDir: string } {
    const projectId = `${templateKey}-${String(++projectSeq)}`;
    const from = resolveProjectPaths(templateProjectId, rootDir);
    const to = resolveProjectPaths(projectId, rootDir);
    fs.mkdirSync(to.projectDir, { recursive: true });
    fs.copyFileSync(from.databasePath, to.databasePath);
    const stateDb = openProjectStateDb({ projectId, rootDir });
    openClosers.push(() => {
      if (!stateDb.isClosed()) stateDb.close();
    });
    return { stateDb, projectId, rootDir };
  }

  function profileDir(projectId: string): string {
    const dir = path.join(rootDir, "profiles", projectId);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  return { open, profileDir, templateProjectId };
}