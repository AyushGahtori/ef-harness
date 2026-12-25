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
  readonly max_length?: number;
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
  if (Number.isInteger(record.max_length) && (record.max_length as number) > 0) out.max_length = record.max_length as number;
  const ref = record.references;
  if (typeof ref === "object" && ref !== null) {
    const r = ref as Record<string, unknown>;
    if (typeof r.table === "string" && r.table.length > 0) {
      out.references = {
        table: r.table,
        ...(typeof r.column === "string" ? { column: r.column } : {}),
        ...onDeleteOf(r.on_delete ?? r.onDelete),
      };
    }
  }
  return out;
}

/** Only the actions SQLite knows; anything else would make the whole file fail to load. */
function onDeleteOf(value: unknown): { on_delete?: string } {
  const action = typeof value === "string" ? value.trim().toLowerCase().replace(/_/g, " ") : "";
  return ["cascade", "restrict", "set null", "set default", "no action"].includes(action) ? { on_delete: action } : {};
}

/** Words that say how a value is made, not what it is. */
const MADE_BY_APP = /^(?:now|null|none|today|current|server|auto|generated?|random|uuid|ulid|nanoid|computed|calculated|derived|copied|same as|set (?:by|to|from|on|when)|time of|date of)(?![a-z])|\w\(.*\)$|\b(?:generated|computed) (?:by|from|on)\b/i;

/**
 * A default the database can fill in. An architect also writes notes there ("now", "server-generated: 6 letters"),
 * and as a literal such a note would be stored in real rows, so the app has to set those values itself.
 */
function literalDefault(type: string, extras: ColumnExtras): unknown {
  const value = extras.default;
  if (typeof value !== "string") return value;
  // Words are a value only when the architect quotes them; the quotes are not part of it.
  const quoted = /^(['"])([\s\S]*)\1$/.exec(value.trim())?.[2];
  const text = quoted ?? value.trim();
  if (extras.enum) return extras.enum.includes(text) ? text : undefined;
  if (isBooleanType(type)) return text === "true" || text === "1" ? 1 : text === "false" || text === "0" ? 0 : undefined;
  if (sqlType(type) !== "TEXT") return /^-?\d+(\.\d+)?$/.test(text) ? Number(text) : undefined;
  if (/date|time/i.test(type) && !/^\d[\d:.\-TZ+ ]*$/.test(text)) return undefined;
  return quoted !== undefined || !(MADE_BY_APP.test(text) || /\s/.test(text)) ? text : undefined;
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

export interface SchemaSqlReport {
  readonly sql: string;
  /** Indexes that were left out because they name a column the table does not have. */
  readonly skippedIndexes: readonly string[];
}

export function renderSchemaSql(entities: readonly GoldEntity[]): string {
  return renderSchemaSqlWithReport(entities).sql;
}

export function renderSchemaSqlWithReport(entities: readonly GoldEntity[]): SchemaSqlReport {
  const tableNames = new Set(entities.map((entity) => entity.table));
  const usedIndexNames = new Set<string>();
  const skippedIndexes: string[] = [];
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
      const fallback = literalDefault(column.type, extras);
      if (fallback === undefined && extras.default !== undefined) {
        lines.push(`-- the app sets ${entity.table}.${column.name}: ${String(extras.default).replace(/\s+/g, " ").trim()}`);
      }
      const nullSql = column.nullable ? "" : " NOT NULL";
      const pk = column.name === "id" ? " PRIMARY KEY" : "";
      const unique = extras.unique && column.name !== "id" ? " UNIQUE" : "";
      const def = fallback !== undefined ? ` DEFAULT ${defaultSql(fallback)}` : "";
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
      const states = stateCheckStates(entity, column.name, extras);
      if (extras.enum) check = ` CHECK (${column.name} IN (${extras.enum.map(quoteSql).join(", ")}))`;
      else if (states) check = ` CHECK (${column.name} IN (${states.map(quoteSql).join(", ")}))`;
      else if (isBooleanType(column.type)) check = ` CHECK (${column.name} IN (0,1))`;
      else if (extras.max_length && sqlType(column.type) === "TEXT") check = ` CHECK (length(${column.name}) <= ${String(extras.max_length)})`;
      return `  ${column.name} ${sqlType(column.type)}${pk}${nullSql}${unique}${def}${ref}${check}`;
    });
    if (!entity.columns.some((column) => column.name === "id")) cols.unshift("  id TEXT PRIMARY KEY");
    lines.push(`CREATE TABLE IF NOT EXISTS ${entity.table} (`, cols.join(",\n"), ");", "");
    const planned = plannedIndexes(entity);
    for (const note of planned.skipped) {
      skippedIndexes.push(note);
      lines.push(`-- skipped index: ${note}`);
    }
    for (const index of planned.indexes) {
      const name = indexName(entity.table, index.columns, index.unique, usedIndexNames);
      lines.push(`CREATE ${index.unique ? "UNIQUE " : ""}INDEX IF NOT EXISTS ${name} ON ${entity.table}(${index.columns.join(", ")});`);
    }
    lines.push("");
  }
  return { sql: lines.join("\n"), skippedIndexes };
}

/** The state names of the entity's state machine when it sits on this column and the column has no enum. */
function stateCheckStates(entity: GoldEntity, columnName: string, extras: ColumnExtras): readonly string[] | null {
  const machine = entity.stateMachine;
  if (extras.enum || !machine || machine.column !== columnName || machine.states.length === 0) return null;
  return machine.states;
}

interface PlannedIndex {
  readonly columns: readonly string[];
  readonly unique: boolean;
}

/**
 * One table's indexes: declared indexes, unique-together sets, then the automatic `_id`, `user_id`
 * and `deleted_at` indexes. Duplicates by column list collapse, and unique wins. An index that names
 * a missing column is skipped and reported.
 */
function plannedIndexes(entity: GoldEntity): { indexes: PlannedIndex[]; skipped: string[] } {
  const declared: PlannedIndex[] = [
    ...(entity.indexes ?? []).map((index) => ({ columns: index.columns, unique: index.unique === true })),
    ...(entity.uniqueTogether ?? []).map((columns) => ({ columns, unique: true })),
    ...entity.columns
      .filter((column) => column.name === "user_id" || column.name === "deleted_at" || column.name.endsWith("_id"))
      .map((column) => ({ columns: [column.name], unique: false })),
  ];
  // The renderer adds an id primary key to a table that declares no id column.
  const columnNames = new Set(entity.columns.map((column) => column.name));
  columnNames.add("id");
  // A single-column UNIQUE already written on the column is the same constraint, so no second index.
  const inlineUnique = new Set(entity.columns.filter((column) => extrasOf(column).unique === true).map((column) => column.name));
  const byColumns = new Map<string, { columns: readonly string[]; unique: boolean }>();
  const skipped: string[] = [];
  for (const index of declared) {
    if (index.columns.length === 0) continue;
    const missing = index.columns.find((name) => !columnNames.has(name));
    if (missing !== undefined) {
      skipped.push(`${entity.table}(${index.columns.join(", ")}): no column ${missing}`);
      continue;
    }
    const key = index.columns.join(",");
    const existing = byColumns.get(key);
    if (existing) existing.unique = existing.unique || index.unique;
    else byColumns.set(key, { columns: index.columns, unique: index.unique });
  }
  const indexes = [...byColumns.values()].filter(
    (index) => !(index.unique && index.columns.length === 1 && inlineUnique.has(index.columns[0] as string)),
  );
  return { indexes, skipped };
}

/** `ux_<table>_<cols>` or `idx_<table>_<cols>`, lowercase and [a-z0-9_], with a counter on a clash. */
function indexName(table: string, columns: readonly string[], unique: boolean, used: Set<string>): string {
  const slug = (value: string): string => value.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "") || "x";
  const base = `${unique ? "ux" : "idx"}_${slug(table)}_${slug(columns.join("_"))}`;
  let name = base;
  for (let counter = 2; used.has(name); counter += 1) name = `${base}_${counter}`;
  used.add(name);
  return name;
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
