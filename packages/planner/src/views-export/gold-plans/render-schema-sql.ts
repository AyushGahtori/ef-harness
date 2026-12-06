import type { GoldEntity } from "./types.js";

export function sqlType(raw: string): string {
  const value = raw.toLowerCase();
  if (value.includes("int") || value === "number" || value === "bool" || value === "boolean") return "INTEGER";
  if (value.includes("real") || value.includes("float") || value.includes("double") || value.includes("numeric")) return "REAL";
  if (value.includes("blob")) return "BLOB";
  return "TEXT";
}

export function renderSchemaSql(entities: readonly GoldEntity[]): string {
  const tables = new Map(entities.map((entity) => [entity.table, entity]));
  const ordered = topo(entities);
  const lines = ["PRAGMA foreign_keys = ON;", ""];
  for (const entity of ordered) {
    lines.push(`-- ${entity.id} owned by ${entity.owner}`);
    const cols = entity.columns.map((column) => {
      const nullSql = column.nullable ? "" : " NOT NULL";
      const pk = column.name === "id" ? " PRIMARY KEY" : "";
      const parent = column.name.endsWith("_id") ? column.name.slice(0, -3) : "";
      const ref = parent.length > 0 && tables.has(parent) && column.name !== "id" ? ` REFERENCES ${parent}(id)` : "";
      return `  ${column.name} ${sqlType(column.type)}${pk}${nullSql}${ref}`;
    });
    if (!entity.columns.some((column) => column.name === "id")) cols.unshift("  id TEXT PRIMARY KEY");
    lines.push(`CREATE TABLE IF NOT EXISTS ${entity.table} (`, cols.join(",\n"), ");", "");
    for (const column of entity.columns) {
      if (column.name === "user_id" || column.name === "deleted_at" || column.name.endsWith("_id")) {
        lines.push(`CREATE INDEX IF NOT EXISTS idx_${entity.table}_${column.name} ON ${entity.table}(${column.name});`);
      }
    }
    lines.push("");
  }
  return lines.join("\n");
}

function topo(entities: readonly GoldEntity[]): GoldEntity[] {
  const byTable = new Map(entities.map((entity) => [entity.table, entity]));
  const seen = new Set<string>();
  const ordered: GoldEntity[] = [];
  const visit = (entity: GoldEntity): void => {
    if (seen.has(entity.table)) return;
    seen.add(entity.table);
    for (const column of entity.columns) {
      if (!column.name.endsWith("_id")) continue;
      const parent = byTable.get(column.name.slice(0, -3));
      if (parent) visit(parent);
    }
    ordered.push(entity);
  };
  for (const entity of entities) visit(entity);
  return ordered;
}
