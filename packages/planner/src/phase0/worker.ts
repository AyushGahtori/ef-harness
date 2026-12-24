import fs from "node:fs";
import path from "node:path";
import { filesForTask } from "./foundation-files.js";
import type { Phase0TaskWorker, TaskExecution, TaskExecutionContext } from "./ports.js";

const PLANNED_TABLE = /^CREATE TABLE IF NOT EXISTS (\w+) \($/gm;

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
    "db/migrations/0001_down.sql": `PRAGMA foreign_keys = OFF;\n${down.map((name) => `DROP TABLE IF EXISTS ${name};\n`).join("")}`,
  };
}

export class DefaultPhase0Worker implements Phase0TaskWorker {
  constructor(private readonly stackOverview?: string) {}

  async execute(context: TaskExecutionContext): Promise<TaskExecution> {
    return {
      files: {
        ...filesForTask(context.task.id, context.projectKind, this.stackOverview),
        ...(context.task.id === "P0.2" ? plannedDatabaseFiles(context.repoPath) : null),
      },
      dependencyIntents: context.task.dependencyIntents ?? [],
      attemptedCommands: [],
    };
  }
}
