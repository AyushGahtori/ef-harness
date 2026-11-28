import { computeNodeContentHash, type ProjectStateDb } from "@ef-harness/db";
import type { SweepSymbolMapEntry } from "./types.js";

const HEADER_MARK = "[RECENT SWEEP SYMBOL MAP]";

type ScopeRow = {
  readonly task: string;
  readonly state: string;
  readonly featureState: string;
  readonly pathPrefix: string;
};

export class SweepSymbolMapStore {
  constructor(
    private readonly db: ProjectStateDb,
    private readonly now: () => number,
  ) {}

  persist(entry: SweepSymbolMapEntry): void {
    const exclusions = JSON.stringify([...entry.persistedExclusions]);
    const recordedAt = this.now();
    const paths = Object.entries(entry.pathMappings);
    const symbols = Object.entries(entry.symbolMappings);
    const pathRows = paths.length > 0 ? paths : [["", ""]];
    const symbolRows = symbols.length > 0 ? symbols : [["", ""]];
    this.db.writer.transaction(() => {
      for (const pathRow of pathRows) {
        const oldPath = pathRow[0] ?? "";
        const newPath = pathRow[1] ?? "";
        for (const symbolRow of symbolRows) {
          const oldSymbol = symbolRow[0] ?? "";
          const newSymbol = symbolRow[1] ?? "";
          this.db.writer.run(
            `INSERT INTO sweep_symbol_maps(
               sweep_id, old_path, new_path, old_symbol, new_symbol, persisted_exclusions, recorded_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(sweep_id, old_path, old_symbol) DO UPDATE SET
               new_path = excluded.new_path,
               new_symbol = excluded.new_symbol,
               persisted_exclusions = excluded.persisted_exclusions,
               recorded_at = excluded.recorded_at`,
            [entry.sweepId, oldPath, newPath, oldSymbol, newSymbol, exclusions, recordedAt],
          );
        }
      }
    });
  }

  applyReadyAndBlocked(entry: SweepSymbolMapEntry, header: string): { readonly updated: number } {
    this.persist(entry);
    const scopes = this.readScopes();
    const byTask = new Map<string, { state: string; featureState: string; prefixes: string[] }>();
    for (const row of scopes) {
      const current = byTask.get(row.task) ?? { state: row.state, featureState: row.featureState, prefixes: [] };
      current.prefixes.push(row.pathPrefix);
      byTask.set(row.task, current);
    }
    let updated = 0;
    this.db.writer.transaction(() => {
      for (const [task, row] of byTask) {
        if (row.state !== "READY" && row.featureState !== "BLOCKED") continue;
        let scopeChanged = false;
        for (const prefix of row.prefixes) {
          const next = rewritePrefix(prefix, entry.pathMappings);
          if (next === prefix) continue;
          this.db.writer.run("DELETE FROM task_scopes WHERE task = ? AND path_prefix = ?", [task, prefix]);
          this.db.writer.run(
            "INSERT INTO task_scopes(task, path_prefix) VALUES (?, ?) ON CONFLICT(task, path_prefix) DO NOTHING",
            [task, next],
          );
          scopeChanged = true;
        }
        const briefChanged = this.prependHeader(task, header);
        if (scopeChanged || briefChanged) updated += 1;
      }
    });
    return { updated };
  }

  private readScopes(): ScopeRow[] {
    const rows = this.db.writer.all(
      `SELECT t.task AS task, t.state AS state, COALESCE(f.state, '') AS feature_state, ts.path_prefix AS path_prefix
         FROM task_runtime t
         JOIN task_scopes ts ON ts.task = t.task
         LEFT JOIN feature_runtime f ON f.feature = t.feature`,
    );
    const scopes: ScopeRow[] = [];
    for (const row of rows) {
      const record = asRecord(row);
      if (!record) continue;
      const task = asText(record.task);
      const pathPrefix = asText(record.path_prefix);
      if (task.length === 0) continue;
      scopes.push({
        task,
        state: asText(record.state),
        featureState: asText(record.feature_state),
        pathPrefix,
      });
    }
    return scopes;
  }

  private prependHeader(task: string, header: string): boolean {
    const row = asRecord(
      this.db.writer.get(
        `SELECT kind, version, title, text, fields
           FROM nodes WHERE id = ?`,
        [task],
      ),
    );
    if (!row) return false;
    const text = asText(row.text);
    if (text.includes(HEADER_MARK)) return false;
    const kind = asText(row.kind);
    const title = asText(row.title);
    const fieldsText = asText(row.fields);
    const version = asInteger(row.version);
    const nextText = text.length === 0 ? header : `${header}\n\n${text}`;
    let fields: unknown = {};
    try {
      fields = JSON.parse(fieldsText.length === 0 ? "{}" : fieldsText) as unknown;
    } catch {
      fields = {};
    }
    const contentHash = computeNodeContentHash({ kind, title, text: nextText, fields });
    const rev = this.nextRev();
    const changeSet = `CS-sweep-${task}-${rev}`;
    this.db.writer.run(
      `INSERT INTO change_sets(id, rev, origin, author, created_at, summary)
       VALUES (?, ?, 'sweep', 'sweep', ?, ?)`,
      [changeSet, rev, this.now(), `sweep symbol map ${task}`],
    );
    this.db.writer.run(
      `UPDATE nodes
          SET version = ?, content_hash = ?, text = ?, change_set = ?, updated_rev = ?
        WHERE id = ?`,
      [version + 1, contentHash, nextText, changeSet, rev, task],
    );
    return true;
  }

  private nextRev(): number {
    const row = asRecord(this.db.writer.get("SELECT COALESCE(MAX(rev), 0) AS rev FROM change_sets"));
    return asInteger(row?.rev) + 1;
  }
}

function rewritePrefix(prefix: string, pathMappings: Readonly<Record<string, string>>): string {
  for (const [oldPath, newPath] of Object.entries(pathMappings)) {
    if (prefix === oldPath || prefix.startsWith(`${oldPath}/`)) return prefix.replace(oldPath, newPath);
  }
  return prefix;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null) return null;
  return value as Record<string, unknown>;
}

function asText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "bigint") return String(value);
  return "";
}

function asInteger(value: unknown): number {
  if (typeof value === "number" && Number.isSafeInteger(value)) return value;
  if (typeof value === "bigint") return Number(value);
  return 0;
}
