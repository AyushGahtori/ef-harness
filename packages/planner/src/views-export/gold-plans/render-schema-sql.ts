import type { GoldEntity } from "./types.js";

export function sqlType(raw: string): string {
  const value = raw.toLowerCase();
  if (value.includes("int") || value === "number" || value === "bool" || value === "boolean") return "INTEGER";
  if (value.includes("real") || value.includes("float") || value.includes("double") || value.includes("numeric")) return "REAL";
  if (value.includes("blob")) return "BLOB";
  return "TEXT";
}

interface ColumnExtras {
  readonly unique?: boolean;
  readonly default?: unknown;
  readonly enum?: readonly string[];
  readonly references?: { readonly table: string; readonly column?: string; readonly on_delete?: string };
}

/** Optional fields a richer architecture may carry; read through a guard so types.ts stays untouched. */
function extrasOf(column: unknown): ColumnExtras {
  if (typeof column !== "object" || column === null) return {};
  const record = column as Record<string, unknown>;
  const out: { -readonly [K in keyof ColumnExtras]: ColumnExtras[K] } = {};
  if (record.unique === true) out.unique = true;
  if (record.default !== undefined && record.default !== null) out.default = record.default;
  if (Array.isArray(record.enum) && record.enum.length > 0 && record.enum.every((v) => typeof v === "string")) {
    out.enum = record.enum as string[];
  }
  const ref = record.references;
  if (typeof ref === "object" && ref !== null) {
    const r = ref as Record<string, unknown>;
    if (typeof r.table === "string" && r.table.length > 0) {
      out.references = {
        table: r.table,
        ...(typeof r.column === "string" ? { column: r.column } : {}),
        ...(typeof r.on_delete === "string" ? { on_delete: r.on_delete } : {}),
      };
    }
  }
  return out;
}

function isBooleanType(raw: string): boolean {
  const value = raw.toLowerCase();
  return value === "bool" || value === "boolean";
}

function quoteSql(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function defaultSql(value: unknown): string {
  if (typeof value === "number" || typeof value === "bigint") return String(value);
  if (typeof value === "boolean") return value ? "1" : "0";
  return quoteSql(String(value));
}

/** x_id -> x, xs, xes, or (final y) ies; the first table that exists wins. */
export function resolveParentTable(
  columnName: string,
  ownTable: string,
  tables: ReadonlySet<string>,
): string | null {
  if (columnName === "id" || !columnName.endsWith("_id")) return null;
  const stem = columnName.slice(0, -3);
  if (stem.length === 0) return null;
  const candidates = [stem, `${stem}s`, `${stem}es`];
  if (stem.endsWith("y")) candidates.push(`${stem.slice(0, -1)}ies`);
  for (const candidate of candidates) {
    if (!tables.has(candidate)) continue;
    if (candidate === ownTable && columnName !== "parent_id") continue;
    return candidate;
  }
  return null;
}

export function renderSchemaSql(entities: readonly GoldEntity[]): string {
  const tableNames = new Set(entities.map((entity) => entity.table));
  const { ordered, cycle } = topo(entities, tableNames);
  const lines = [
    "PRAGMA foreign_keys = ON;",
    "",
    "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);",
    "",
  ];
  if (cycle) lines.push("-- cycle: foreign keys form a cycle, so tables follow input order.", "");
  for (const entity of ordered) {
    lines.push(`-- ${entity.id} owned by ${entity.owner}`);
    const cols = entity.columns.map((column) => {
      const extras = extrasOf(column);
      const nullSql = column.nullable ? "" : " NOT NULL";
      const pk = column.name === "id" ? " PRIMARY KEY" : "";
      const unique = extras.unique && column.name !== "id" ? " UNIQUE" : "";
      const def = extras.default !== undefined ? ` DEFAULT ${defaultSql(extras.default)}` : "";
      let ref = "";
      if (column.name !== "id") {
        if (extras.references && tableNames.has(extras.references.table)) {
          const target = extras.references.column ?? "id";
          const onDelete = extras.references.on_delete ? ` ON DELETE ${extras.references.on_delete.toUpperCase()}` : "";
          ref = ` REFERENCES ${extras.references.table}(${target})${onDelete}`;
        } else {
          const parent = resolveParentTable(column.name, entity.table, tableNames);
          if (parent !== null) ref = ` REFERENCES ${parent}(id)`;
        }
      }
      let check = "";
      if (extras.enum) check = ` CHECK (${column.name} IN (${extras.enum.map(quoteSql).join(", ")}))`;
      else if (isBooleanType(column.type)) check = ` CHECK (${column.name} IN (0,1))`;
      return `  ${column.name} ${sqlType(column.type)}${pk}${nullSql}${unique}${def}${ref}${check}`;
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

function topo(
  entities: readonly GoldEntity[],
  tableNames: ReadonlySet<string>,
): { ordered: GoldEntity[]; cycle: boolean } {
  const byTable = new Map(entities.map((entity) => [entity.table, entity]));
  const done = new Set<string>();
  const active = new Set<string>();
  const ordered: GoldEntity[] = [];
  let cycle = false;
  const parentsOf = (entity: GoldEntity): string[] => {
    const parents: string[] = [];
    for (const column of entity.columns) {
      const extras = extrasOf(column);
      const parent =
        extras.references && tableNames.has(extras.references.table)
          ? extras.references.table
          : resolveParentTable(column.name, entity.table, tableNames);
      if (parent !== null && parent !== entity.table) parents.push(parent);
    }
    return parents;
  };
  const visit = (entity: GoldEntity): void => {
    if (done.has(entity.table)) return;
    if (active.has(entity.table)) {
      cycle = true;
      return;
    }
    active.add(entity.table);
    for (const parent of parentsOf(entity)) {
      const parentEntity = byTable.get(parent);
      if (parentEntity) visit(parentEntity);
    }
    active.delete(entity.table);
    done.add(entity.table);
    ordered.push(entity);
  };
  for (const entity of entities) visit(entity);
  return cycle ? { ordered: [...entities], cycle: true } : { ordered, cycle: false };
}
