import fs from "node:fs";
import path from "node:path";
import { EARLIER_API_ENTRY, filesForTask } from "./foundation-files.js";
import { ENVELOPE_MODULE, ENVELOPE_SOURCE, ROUTER_MODULE, ROUTER_SOURCE, SERVER_SOURCE } from "./handlers.js";
import { keepsPasswords, PASSWORD_FILES, PASSWORD_MODULE, PASSWORD_README, RESET_COMMAND } from "./password-files.js";
import type { Phase0TaskWorker, TaskExecution, TaskExecutionContext } from "./ports.js";

const PLANNED_TABLE = /^CREATE TABLE IF NOT EXISTS (\w+) \($/gm;

/** Where every app with planned tables opens its database. Tasks are told this path; keep the texts and this in step. */
export const DATABASE_MODULE = "src/db/database.ts";

/** The one place that opens the database: without it each route has to guess where the shared database comes from. */
const DATABASE_SOURCE = `import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

let shared: DatabaseSync | undefined;

/** Opens a database file and makes the tables that are missing. Tests open ":memory:" to get an empty one. */
export function openDatabase(file: string): DatabaseSync {
  if (file !== ":memory:") mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const database = new DatabaseSync(file);
  try {
    database.exec("PRAGMA busy_timeout = 5000");
    database.exec(readFileSync(path.resolve("db", "schema.sql"), "utf8"));
  } catch (error) {
    database.close();
    throw error;
  }
  return database;
}

/** The app's one open database: db/app.sqlite, or the file that DATABASE_FILE names. */
export function getDatabase(): DatabaseSync {
  shared ??= openDatabase(process.env["DATABASE_FILE"] || path.join("db", "app.sqlite"));
  return shared;
}
`;

/**
 * The plan's own tables as the app's schema and first migration. Feature tasks may not write them (they are told that
 * this phase does), so a placeholder here means an app whose tables nobody ever makes. Null when the plan has no tables.
 */
export function plannedDatabaseFiles(repoPath: string): Readonly<Record<string, string>> | null {
  const planned = path.join(repoPath, ".ef-harness", "plans", "schema.sql");
  if (!fs.existsSync(planned)) return null;
  const sql = fs.readFileSync(planned, "utf8").replaceAll("\r\n", "\n");
  const tables = [...sql.matchAll(PLANNED_TABLE)].map((found) => found[1]!);
  if (tables.length === 0) return null;
  // Tables come before the ones that point at them, so they go in the other order.
  const down = [...tables, "schema_migrations"].filter((name, at, all) => all.indexOf(name) === at).reverse();
  return {
    "db/schema.sql": sql,
    "db/migrations/0001_up.sql": sql,
    [DATABASE_MODULE]: DATABASE_SOURCE,
    ...(keepsPasswords(sql) ? PASSWORD_FILES : {}),
    "db/migrations/0001_down.sql": `PRAGMA foreign_keys = OFF;\n${down.map((name) => `DROP TABLE IF EXISTS ${name};\n`).join("")}`,
  };
}

/**
 * An app set up before the router came, whose server file nothing has changed since: the files that bring it up to
 * what its plan now says. Null otherwise.
 */
export function renewedStarterFiles(serverSource: string): Readonly<Record<string, string>> | null {
  if (serverSource.trimEnd() !== EARLIER_API_ENTRY.trimEnd()) return null;
  return { "src/server.ts": SERVER_SOURCE, [ROUTER_MODULE]: ROUTER_SOURCE, [ENVELOPE_MODULE]: ENVELOPE_SOURCE };
}

/** The command and the lines about it, in the first files of an app that keeps passwords. */
function passwordAdditions(repoPath: string, files: Readonly<Record<string, string>>): Record<string, string> {
  if (plannedDatabaseFiles(repoPath)?.[PASSWORD_MODULE] === undefined) return {};
  const out: Record<string, string> = {};
  const manifest = JSON.parse(files["package.json"]!) as { scripts: Record<string, string> };
  manifest.scripts["reset-password"] = RESET_COMMAND;
  out["package.json"] = `${JSON.stringify(manifest, null, 2)}\n`;
  if (files["README.md"] !== undefined) out["README.md"] = files["README.md"] + PASSWORD_README;
  return out;
}

export class DefaultPhase0Worker implements Phase0TaskWorker {
  constructor(private readonly stackOverview?: string) {}

  async execute(context: TaskExecutionContext): Promise<TaskExecution> {
    const files = { ...filesForTask(context.task.id, context.projectKind, this.stackOverview) };
    // A README somebody wrote stays; only EF's empty first one is replaced.
    const readme = path.join(context.repoPath, "README.md");
    if (fs.existsSync(readme) && !/^# (?:Project|harness integration)\s*$/.test(fs.readFileSync(readme, "utf8"))) delete files["README.md"];
    if (context.task.id === "P0.1") Object.assign(files, passwordAdditions(context.repoPath, files));
    return {
      files: {
        ...files,
        ...(context.task.id === "P0.2" ? plannedDatabaseFiles(context.repoPath) : null),
      },
      dependencyIntents: context.task.dependencyIntents ?? [],
      attemptedCommands: [],
    };
  }
}
