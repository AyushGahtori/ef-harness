// covers: AREA-EXEC — a plan that changes before anything is built brings its own tables; later the saved data is safe
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit/temp.js";
import { EARLIER_API_ENTRY } from "../../../../packages/planner/src/phase0/foundation-files.js";
import { execGit } from "../../src/execution/git-exec.js";
import { featureWorkLanded, renewJourneys, renewPlanDocuments, renewPlannedTables, renewStarter } from "../../src/execution/project-setup.js";

const table = (name: string, column: string): string =>
  `PRAGMA foreign_keys = ON;\n\nCREATE TABLE IF NOT EXISTS ${name} (\n  id TEXT PRIMARY KEY NOT NULL,\n  ${column} INTEGER NOT NULL\n);\n`;
const OLD = table("orders", "total_minor");
const NEW = table("products", "price_cents");
let repo = "";

async function git(...args: string[]): Promise<string> {
  const out = await execGit(["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args]);
  if (out.status !== 0) throw new Error(out.stderr);
  return out.stdout.trim();
}
const write = (file: string, text: string): void => {
  fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  fs.writeFileSync(path.join(repo, file), text);
};
const branchFile = (file: string): Promise<string> => git("show", `harness/integration:${file}`);
async function commit(message: string): Promise<void> {
  await git("add", "-A");
  await git("commit", "--allow-empty", "-m", message);
}

/** The branch as the first setup leaves it for the old plan; the person's own folder then holds the new plan. */
beforeEach(async () => {
  repo = tempDir("ef-renew-tables");
  await git("init", "-b", "main");
  await commit("chore: baseline");
  await git("checkout", "-b", "harness/integration");
  write("db/schema.sql", OLD);
  write("db/migrations/0001_up.sql", OLD);
  write("db/migrations/0001_down.sql", "DROP TABLE IF EXISTS orders;\n");
  write("src/db/database.ts", "// opens the database\n");
  await commit("phase0: P0.2 Database schema");
});
/** As an app that an earlier version of EF set up: without the file that opens the database. */
async function earlierApp(): Promise<void> {
  await git("rm", "-q", "src/db/database.ts");
  await commit("an earlier setup");
}
async function newPlan(sql = NEW): Promise<void> {
  await git("checkout", "main");
  write(".ef-harness/plans/schema.sql", sql);
}

describe("the tables of a changed plan", () => {
  it("replace the old ones while no feature has landed, and leave the person's folder alone", async () => {
    await newPlan();
    expect(await renewPlannedTables(repo)).toBe(true);
    expect(await branchFile("db/schema.sql")).toBe(NEW.trim());
    expect(await branchFile("db/migrations/0001_up.sql")).toBe(NEW.trim());
    expect(await branchFile("db/migrations/0001_down.sql")).toContain("DROP TABLE IF EXISTS products;");
    expect(fs.existsSync(path.join(repo, "db"))).toBe(false);
    expect(await renewPlannedTables(repo)).toBe(false);
  });

  it("still get the file that opens the database after a feature landed, and nothing else", async () => {
    await earlierApp();
    await commit("Integrate F-Ordering");
    await newPlan();
    expect(await renewPlannedTables(repo)).toBe(true);
    expect(await branchFile("src/db/database.ts")).toContain("getDatabase");
    expect(await branchFile("db/schema.sql")).toBe(OLD.trim());
    expect(await renewPlannedTables(repo)).toBe(false);
  });

  it.each([false, true])("come to an app that was set up with no database at all (a feature landed: %s)", async (landed) => {
    await git("rm", "-q", "-r", "db", "src/db");
    await commit("set up without any table");
    if (landed) await commit("Integrate F-Ordering");
    await newPlan();
    expect(await renewPlannedTables(repo)).toBe(true);
    expect(await branchFile("db/schema.sql")).toBe(NEW.trim());
    expect(await branchFile("src/db/database.ts")).toContain("getDatabase");
    expect(await renewPlannedTables(repo)).toBe(false);
  });

  it("wait for a task once a feature has landed", async () => {
    await commit("Integrate F-Ordering");
    await newPlan();
    expect(await featureWorkLanded(repo)).toBe(true);
    expect(await renewPlannedTables(repo)).toBe(false);
    expect(await branchFile("db/schema.sql")).toBe(OLD.trim());
  });

  it("never replace a schema somebody changed by hand", async () => {
    write("db/schema.sql", `${OLD}-- mine\n`);
    await commit("my own change");
    await newPlan();
    expect(await featureWorkLanded(repo)).toBe(false);
    expect(await renewPlannedTables(repo)).toBe(false);
  });

  it("bring the file that opens the database to an app set up without it, once", async () => {
    await earlierApp();
    await newPlan(OLD);
    expect(await renewPlannedTables(repo)).toBe(true);
    expect(await branchFile("src/db/database.ts")).toContain("export function getDatabase()");
    expect(await renewPlannedTables(repo)).toBe(false);
  });
});

describe("the router of an app set up without one", () => {
  it("comes to an untouched starter, once", async () => {
    write("src/server.ts", EARLIER_API_ENTRY);
    await commit("phase0: P0.1 Scaffold");
    expect(await renewStarter(repo)).toBe(true);
    expect(await branchFile("src/server.ts")).toContain("export const routes");
    expect(await branchFile("src/http/router.ts")).toContain("export async function serve");
    expect(await renewStarter(repo)).toBe(false);
  });

  it("is not put over a changed server, or once a feature has landed", async () => {
    write("src/server.ts", `${EARLIER_API_ENTRY}// mine\n`);
    await commit("my own change");
    expect(await renewStarter(repo)).toBe(false);
    write("src/server.ts", EARLIER_API_ENTRY);
    await commit("Integrate F-Ordering");
    expect(await renewStarter(repo)).toBe(false);
  });
});

describe("the journeys of a changed plan", () => {
  const journey = (id: string): string => `features/${id}/journey.test.mjs`;

  it("come into the branch, and those of dropped features go, also after a feature landed", async () => {
    write(journey("F-Auth"), "// old\n");
    write(journey("F-Catalog"), "// old catalog\n");
    write("features/F-Auth/notes.md", "mine\n");
    await commit("phase0: journeys");
    await commit("Integrate F-OwnerAccess");
    await git("checkout", "main");
    write(journey("F-Catalog"), "// new catalog\n");
    write(journey("F-OwnerAccess"), "// new owner\n");
    expect(await renewJourneys(repo, ["F-Catalog", "F-OwnerAccess", "FI-APP"])).toBe(true);
    expect((await git("ls-tree", "-r", "--name-only", "harness/integration", "features")).split("\n")).toEqual([
      "features/F-Auth/notes.md",
      journey("F-Catalog"),
      journey("F-OwnerAccess"),
    ]);
    expect(await branchFile(journey("F-Catalog"))).toBe("// new catalog");
    expect(await renewJourneys(repo, ["F-Catalog", "F-OwnerAccess", "FI-APP"])).toBe(false);
  });

  it("stay as they are when no plan is known", async () => {
    write(journey("F-Auth"), "// old\n");
    await commit("phase0: journeys");
    expect(await renewJourneys(repo, [])).toBe(false);
  });
});

describe("the plan documents of a changed plan", () => {
  it("replace the branch's: changed ones updated and dropped ones gone", async () => {
    write(".ef-harness/plans/master-plan.md", "old\n");
    write(".ef-harness/plans/features/F-Beta.json", "{}\n");
    await commit("phase0: the plan");
    await git("checkout", "main");
    write(".ef-harness/plans/master-plan.md", "new\n");
    expect(await renewPlanDocuments(repo)).toBe(true);
    expect(await branchFile(".ef-harness/plans/master-plan.md")).toBe("new");
    expect(await git("ls-tree", "-r", "--name-only", "harness/integration", ".ef-harness")).not.toContain("F-Beta");
    expect(await renewPlanDocuments(repo)).toBe(false);
  });
});
