import { openDatabase, type SqliteConnection } from "@ef-harness/db";

export function pragmaText(value: unknown): string {
  if (typeof value === "string" || typeof value === "number" || typeof value === "bigint") {
    return String(value).toLowerCase();
  }
  if (value !== null && typeof value === "object") {
    const first = Object.values(value as Record<string, unknown>)[0];
    return pragmaText(first);
  }
  return String(value).toLowerCase();
}

export function openWalDatabase(file: string): SqliteConnection {
  const db = openDatabase({ location: file, role: "state" });
  const mode = pragmaText(db.pragma("journal_mode"));
  if (mode !== "wal") throw new Error(`state database journal_mode is ${mode}`);
  return db;
}

export function readCell(row: unknown, key: string): unknown {
  if (row === null || row === undefined || typeof row !== "object") return undefined;
  return Reflect.get(row, key);
}
