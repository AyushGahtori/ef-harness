import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openProjectStateDb } from "@ef-harness/db";
import { peakRssMb } from "../stats.js";

function pragmaText(value: unknown): string {
  if (typeof value === "string" || typeof value === "number" || typeof value === "bigint") {
    return String(value).toLowerCase();
  }
  if (value !== null && typeof value === "object") {
    const first = Object.values(value as Record<string, unknown>)[0];
    return pragmaText(first);
  }
  return String(value).toLowerCase();
}

export const TARGET_DB_BYTES = 200 * 1024 * 1024;

export interface MigrationSloResult {
  migrationMs: number;
  peakRamMb: number;
  integrityOk: boolean;
  lostRows: number;
  pass: boolean;
  detail: string[];
}

export class MigrationAndRebuildEngine {
  migrate(
    projectId: string,
    rootDir: string,
    beforeRows: number,
  ): { migrationMs: number; peakRamMb: number; lostRows: number; integrityOk: boolean } {
    const rssBefore = peakRssMb();
    const started = performance.now();
    const state = openProjectStateDb({ projectId, rootDir });
    try {
      state.writer.pragma("cache_size = -2048");
      state.writer.pragma("mmap_size = 0");
      const integrityOk = pragmaText(state.writer.pragma("quick_check")) === "ok" && pragmaText(state.writer.pragma("integrity_check")) === "ok";
      const after = countRows(state.writer);
      return {
        migrationMs: performance.now() - started,
        peakRamMb: Math.max(rssBefore, peakRssMb()),
        lostRows: beforeRows - after,
        integrityOk,
      };
    } finally {
      state.close();
    }
  }
}

export function certifySlo4Migration(scratchDir?: string): MigrationSloResult {
  const dir = scratchDir ?? fs.mkdtempSync(path.join(os.tmpdir(), "ef-perf-200mb-"));
  const projectId = `c78-slo4-${path.basename(dir)}`;
  const detail: string[] = [];
  try {
    const seeded = seedPayload(dir, projectId);
    const sizeMb = Math.round(seeded.bytes / (1024 * 1024));
    if (sizeMb < 190) detail.push(`synthetic db only ${sizeMb} MB (< 200 MB target)`);
    const engine = new MigrationAndRebuildEngine();
    const { migrationMs, peakRamMb, lostRows, integrityOk } = engine.migrate(projectId, dir, seeded.rows);
    if (!(migrationMs < 15_000)) detail.push(`migration ${migrationMs} ms >= 15000`);
    if (!(peakRamMb < 400)) detail.push(`peak RSS ${peakRamMb} MB >= 400`);
    if (lostRows !== 0) detail.push(`lost rows ${lostRows}`);
    if (!integrityOk) detail.push("PRAGMA integrity_check !== ok");
    return { migrationMs, peakRamMb, integrityOk, lostRows, pass: detail.length === 0, detail };
  } finally {
    if (!scratchDir) fs.rmSync(dir, { recursive: true, force: true });
  }
}

function seedPayload(rootDir: string, projectId: string): { dbPath: string; bytes: number; rows: number } {
  const state = openProjectStateDb({ projectId, rootDir });
  try {
    state.writer.pragma("cache_size = -2048");
    state.writer.pragma("mmap_size = 0");
    state.writer.exec("CREATE TABLE IF NOT EXISTS perf_payload (id INTEGER PRIMARY KEY, blob BLOB NOT NULL)");
    const payload = "x".repeat(8 * 1024);
    const insert = state.writer.prepare("INSERT INTO perf_payload (blob) VALUES (:blob)");
    const rows = Math.ceil(TARGET_DB_BYTES / payload.length);
    const batch = 500;
    for (let offset = 0; offset < rows; offset += batch) {
      const end = Math.min(rows, offset + batch);
      state.writer.transaction(() => {
        for (let row = offset; row < end; row += 1) insert.run({ blob: payload });
      });
    }
    state.writer.pragma("wal_checkpoint(TRUNCATE)");
    const bytes = fs.statSync(state.databasePath).size;
    return { dbPath: state.databasePath, bytes, rows: countRows(state.writer) };
  } finally {
    state.close();
  }
}

function countRows(writer: { prepare(sql: string): { get(): unknown } }): number {
  const row = writer.prepare("SELECT COUNT(*) AS c FROM perf_payload").get();
  if (row === null || row === undefined || typeof row !== "object") return 0;
  return Number(Reflect.get(row, "c") ?? 0);
}
