import { AttachedDatabaseForbiddenError, openDatabase, type DatabaseRole, type SqliteConnection } from "@ef-harness/db";

export { AttachedDatabaseForbiddenError };

type SqlValue = string | number | null | bigint;

/** Trial handle over `@ef-harness/db`. State role registers canonical `ef_search_text`. */
export class HarnessDatabase {
  private readonly db: SqliteConnection;
  private depth = 0;

  constructor(file: string, role: DatabaseRole = "state") {
    this.db = openDatabase({ location: file, role });
  }

  exec(sql: string): void {
    this.db.exec(sql);
  }

  run(sql: string, params: readonly SqlValue[] = []): void {
    if (params.length === 0) this.db.run(sql);
    else this.db.run(sql, [...params]);
  }

  get(sql: string, params: readonly SqlValue[] = []): Record<string, unknown> | undefined {
    const row = params.length === 0 ? this.db.get(sql) : this.db.get(sql, [...params]);
    if (row === undefined || row === null || typeof row !== "object") return undefined;
    return row as Record<string, unknown>;
  }

  all(sql: string, params: readonly SqlValue[] = []): Record<string, unknown>[] {
    const rows = params.length === 0 ? this.db.all(sql) : this.db.all(sql, [...params]);
    return rows as Record<string, unknown>[];
  }

  beginImmediate(): void {
    if (this.depth !== 0) throw new Error("nested BEGIN IMMEDIATE is forbidden");
    this.exec("BEGIN IMMEDIATE");
    this.depth = 1;
  }

  commit(): void {
    if (this.depth === 0) throw new Error("no transaction");
    this.exec("COMMIT");
    this.depth = 0;
  }

  rollback(): void {
    if (this.depth === 0) return;
    this.exec("ROLLBACK");
    this.depth = 0;
  }

  savepoint<T>(body: () => T): T {
    const name = `sp_${this.depth + 1}`;
    this.exec(`SAVEPOINT ${name}`);
    this.depth += 1;
    try {
      const value = body();
      this.exec(`RELEASE ${name}`);
      this.depth -= 1;
      return value;
    } catch (error) {
      this.exec(`ROLLBACK TO ${name}`);
      this.exec(`RELEASE ${name}`);
      this.depth -= 1;
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }
}

export function namedQuery(queriesSql: string, name: string): string {
  const parts = queriesSql.split(/^-- name: /m).slice(1);
  for (const part of parts) {
    const [title, ...rest] = part.split("\n");
    if (title?.trim() === name) {
      return rest
        .filter((line) => !line.trim().startsWith("--"))
        .join("\n")
        .trim()
        .replace(/;\s*$/, "");
    }
  }
  throw new Error(`missing named query ${name}`);
}
