import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  configurePlannerStateForTests,
  openPlannerState,
  plannerProjectId,
} from "../../src/state/project-db.js";

let templateRoot: string | null = null;
let templateFile: string | null = null;

/**
 * Bootstrap one state.db, then make later opens in this file a file copy plus `synchronous=OFF`.
 * Call from `beforeAll` so the schema cost stays out of the test timer. Production opens are unchanged
 * until this runs, and `discardPlannerStateTemplate` puts the default back.
 */
export function warmPlannerStateTemplate(): void {
  if (templateFile !== null) return;
  configurePlannerStateForTests({ seeder: null, relaxedSync: false });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-plan-template-"));
  const db = openPlannerState(root);
  const file = db.databasePath;
  db.close();
  templateRoot = root;
  templateFile = file;
  const source = file;
  configurePlannerStateForTests({
    relaxedSync: true,
    seeder(rootDir: string) {
      const dir = path.join(rootDir, "projects", plannerProjectId(rootDir));
      fs.mkdirSync(dir, { recursive: true });
      const dest = path.join(dir, "state.db");
      if (!fs.existsSync(dest)) fs.copyFileSync(source, dest);
    },
  });
}

export function discardPlannerStateTemplate(): void {
  configurePlannerStateForTests({ seeder: null, relaxedSync: false });
  const root = templateRoot;
  templateRoot = null;
  templateFile = null;
  if (root !== null) fs.rmSync(root, { recursive: true, force: true });
}
