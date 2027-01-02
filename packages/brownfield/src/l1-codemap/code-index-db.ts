import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import type { ExtractedRef, ExtractedSymbol, FileRankRow } from "./types.js";

function schemaSql(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const schemaPath = path.resolve(here, "../../../../schema/code-index.sql");
  return fs.readFileSync(schemaPath, "utf8");
}

function hasTable(db: DatabaseSync, name: string): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;
}

export interface StoredFileRow {
  readonly path: string;
  readonly fileHash: string;
}

export class CodeIndexDatabase {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    let bootstrap = !fs.existsSync(dbPath);
    if (fs.existsSync(dbPath)) {
      let corrupt = false;
      try {
        const probe = new DatabaseSync(dbPath);
        try {
          // Without its last table the file is the rest of a run that was killed while it made them.
          corrupt = !this.quickCheck(probe) || !hasTable(probe, "file_rank");
        } finally {
          probe.close();
        }
      } catch {
        corrupt = true;
      }
      if (corrupt) {
        try {
          fs.rmSync(dbPath, { force: true });
        } catch {
          // Fall through: SQLite may still open/truncate a bad file on Windows.
        }
        bootstrap = !fs.existsSync(dbPath);
      }
    }
    try {
      this.db = new DatabaseSync(dbPath);
    } catch {
      try {
        fs.rmSync(dbPath, { force: true });
      } catch {
        // ignore
      }
      this.db = new DatabaseSync(dbPath);
      bootstrap = true;
    }
    if (bootstrap) {
      this.db.exec(`BEGIN IMMEDIATE;\n${schemaSql()}\nCOMMIT;`);
    }
  }

  close(): void {
    this.db.close();
  }

  quickCheck(db: DatabaseSync = this.db): boolean {
    const row = db.prepare("PRAGMA quick_check").get() as { quick_check?: string } | undefined;
    return row?.quick_check === "ok";
  }

  wipeAndRebuild(): void {
    const tables = ["file_rank", "refs", "symbols", "commit_files", "indexed_commits"];
    for (const table of tables) {
      this.db.exec(`DELETE FROM ${table}`);
    }
  }

  beginCommit(commitSha: string): void {
    this.db
      .prepare(
        `INSERT INTO indexed_commits (commit_sha, built_at, files)
         VALUES (?, ?, 0)
         ON CONFLICT(commit_sha) DO UPDATE SET built_at = excluded.built_at`,
      )
      .run(commitSha, Date.now());
  }

  finishCommit(commitSha: string, files: number): void {
    this.db
      .prepare(`UPDATE indexed_commits SET files = ? WHERE commit_sha = ?`)
      .run(files, commitSha);
  }

  getStoredHash(commitSha: string, filePath: string): string | null {
    const row = this.db
      .prepare(`SELECT file_hash FROM commit_files WHERE commit_sha = ? AND path = ?`)
      .get(commitSha, filePath) as { file_hash?: string } | undefined;
    return row?.file_hash ?? null;
  }

  upsertFile(
    commitSha: string,
    filePath: string,
    fileHash: string,
    symbols: readonly ExtractedSymbol[],
    refs: readonly ExtractedRef[],
  ): void {
    this.db
      .prepare(
        `INSERT INTO commit_files (commit_sha, path, file_hash)
         VALUES (?, ?, ?)
         ON CONFLICT(commit_sha, path) DO UPDATE SET file_hash = excluded.file_hash`,
      )
      .run(commitSha, filePath, fileHash);

    this.db.prepare(`DELETE FROM symbols WHERE file_hash = ?`).run(fileHash);
    this.db.prepare(`DELETE FROM refs WHERE file_hash = ?`).run(fileHash);

    const insertSymbol = this.db.prepare(
      `INSERT INTO symbols (file_hash, name, kind, line, signature, exported)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const symbol of symbols) {
      insertSymbol.run(
        fileHash,
        symbol.name,
        symbol.kind,
        symbol.line,
        symbol.signature ?? null,
        symbol.exported ? 1 : 0,
      );
    }

    const insertRef = this.db.prepare(
      `INSERT INTO refs (file_hash, name, line) VALUES (?, ?, ?)`,
    );
    for (const ref of refs) {
      insertRef.run(fileHash, ref.name, ref.line);
    }
  }

  listIndexedPaths(commitSha: string): string[] {
    return (
      this.db
        .prepare(`SELECT path FROM commit_files WHERE commit_sha = ?`)
        .all(commitSha) as Array<{ path: string }>
    ).map((r) => r.path);
  }

  listCommitFiles(commitSha: string): StoredFileRow[] {
    return (
      this.db
        .prepare(`SELECT path, file_hash FROM commit_files WHERE commit_sha = ?`)
        .all(commitSha) as unknown as Array<{ path: string; file_hash: string }>
    ).map((row) => ({ path: row.path, fileHash: row.file_hash }));
  }

  replaceFileRanks(commitSha: string, ranks: readonly FileRankRow[]): void {
    this.db.prepare(`DELETE FROM file_rank WHERE commit_sha = ?`).run(commitSha);
    const insert = this.db.prepare(
      `INSERT INTO file_rank (commit_sha, path, score) VALUES (?, ?, ?)`,
    );
    for (const rank of ranks) {
      insert.run(commitSha, rank.path, rank.score);
    }
  }

  readFileRanks(commitSha: string): FileRankRow[] {
    return (
      this.db
        .prepare(`SELECT path, score FROM file_rank WHERE commit_sha = ? ORDER BY score DESC`)
        .all(commitSha) as unknown as Array<{ path: string; score: number }>
    ).map((row) => ({ path: row.path, score: row.score }));
  }

  symbolsForFile(fileHash: string): ExtractedSymbol[] {
    return (
      this.db
        .prepare(
          `SELECT name, kind, line, signature, exported FROM symbols WHERE file_hash = ? ORDER BY line`,
        )
        .all(fileHash) as Array<{
        name: string;
        kind: string;
        line: number;
        signature: string | null;
        exported: number;
      }>
    ).map((row) => {
      const base = {
        name: row.name,
        kind: row.kind as ExtractedSymbol["kind"],
        line: row.line,
        exported: row.exported === 1,
      };
      return row.signature ? { ...base, signature: row.signature } : base;
    });
  }

  findRefsByName(name: string): Array<{ fileHash: string; line: number }> {
    return this.db
      .prepare(`SELECT file_hash AS fileHash, line FROM refs WHERE name = ?`)
      .all(name) as Array<{ fileHash: string; line: number }>;
  }

  listReferenceEdges(commitSha: string): Array<{ from: string; to: string; weight: number }> {
    const files = this.listCommitFiles(commitSha);
    const owners = new Map<string, string>();
    for (const file of files) {
      for (const symbol of this.symbolsForFile(file.fileHash)) {
        if (!owners.has(symbol.name)) owners.set(symbol.name, file.path);
      }
    }
    const edges: Array<{ from: string; to: string; weight: number }> = [];
    for (const file of files) {
      for (const ref of this.refsForFile(file.fileHash)) {
        if (ref.name.startsWith("import:")) {
          edges.push({ from: file.path, to: ref.name.slice("import:".length), weight: 1 });
          continue;
        }
        const owner = owners.get(ref.name);
        if (owner && owner !== file.path) edges.push({ from: file.path, to: owner, weight: 1 });
      }
    }
    return edges;
  }

  /** Files indexed for one commit, in path order. */
  listPathsForCommit(commitSha: string): string[] {
    return (
      this.db
        .prepare(`SELECT path FROM commit_files WHERE commit_sha = ? ORDER BY path`)
        .all(commitSha) as Array<{ path: string }>
    ).map((row) => row.path);
  }

  fileRankFor(commitSha: string, filePath: string): number | null {
    const row = this.db
      .prepare(`SELECT score FROM file_rank WHERE commit_sha = ? AND path = ?`)
      .get(commitSha, filePath) as { score?: number } | undefined;
    return row?.score ?? null;
  }

  /**
   * Starts an incremental build: the new key begins as a copy of the previous one (files and ranks),
   * so a rescan only has to re-index what changed. The copy is a no-op when `to` already exists.
   */
  cloneCommit(from: string, to: string): void {
    if (this.hasCommit(to)) return;
    this.beginCommit(to);
    this.db
      .prepare(`INSERT INTO commit_files (commit_sha, path, file_hash) SELECT ?, path, file_hash FROM commit_files WHERE commit_sha = ?`)
      .run(to, from);
    this.db
      .prepare(`INSERT INTO file_rank (commit_sha, path, score) SELECT ?, path, score FROM file_rank WHERE commit_sha = ?`)
      .run(to, from);
    const count = this.db.prepare(`SELECT count(*) AS c FROM commit_files WHERE commit_sha = ?`).get(to) as { c: number };
    this.finishCommit(to, count.c);
  }

  /** Forgets one file at one commit (it was deleted). Symbols stay: they are keyed by content hash. */
  removeCommitFile(commitSha: string, filePath: string): void {
    this.db.prepare(`DELETE FROM commit_files WHERE commit_sha = ? AND path = ?`).run(commitSha, filePath);
    this.db.prepare(`DELETE FROM file_rank WHERE commit_sha = ? AND path = ?`).run(commitSha, filePath);
  }

  /** Drops every commit other than the ones to keep, so repeated rescans do not grow the index. */
  pruneCommitsExcept(keep: readonly string[]): void {
    const rows = this.db.prepare(`SELECT commit_sha AS sha FROM indexed_commits`).all() as Array<{ sha: string }>;
    for (const row of rows) {
      if (keep.includes(row.sha)) continue;
      this.db.prepare(`DELETE FROM file_rank WHERE commit_sha = ?`).run(row.sha);
      this.db.prepare(`DELETE FROM commit_files WHERE commit_sha = ?`).run(row.sha);
      this.db.prepare(`DELETE FROM indexed_commits WHERE commit_sha = ?`).run(row.sha);
    }
    this.db.exec(
      `DELETE FROM symbols WHERE file_hash NOT IN (SELECT file_hash FROM commit_files);
       DELETE FROM refs WHERE file_hash NOT IN (SELECT file_hash FROM commit_files);`,
    );
  }

  /** The most recently built commit, or null when nothing was indexed. */
  latestCommit(): string | null {
    const row = this.db
      .prepare(`SELECT commit_sha AS sha FROM indexed_commits ORDER BY built_at DESC LIMIT 1`)
      .get() as { sha?: string } | undefined;
    return row?.sha ?? null;
  }

  hasCommit(commitSha: string): boolean {
    return (
      this.db.prepare(`SELECT 1 AS present FROM indexed_commits WHERE commit_sha = ?`).get(commitSha) !== undefined
    );
  }

  /** Symbols of one file at one commit. Used to match a request to the files that define a name. */
  symbolsAtPath(commitSha: string, filePath: string): Array<{ fileHash: string; name: string; kind: string; line: number; exported: boolean }> {
    return (
      this.db
        .prepare(
          `SELECT s.file_hash AS fileHash, s.name AS name, s.kind AS kind, s.line AS line, s.exported AS exported
           FROM symbols s JOIN commit_files cf ON cf.file_hash = s.file_hash
           WHERE cf.commit_sha = ? AND cf.path = ? ORDER BY s.line`,
        )
        .all(commitSha, filePath) as Array<{ fileHash: string; name: string; kind: string; line: number; exported: number }>
    ).map((row) => ({ ...row, exported: row.exported === 1 }));
  }

  /** Files at one commit that define a symbol whose name contains one of the lower-case terms. */
  searchSymbolNames(commitSha: string, terms: readonly string[], limit = 200): Array<{ path: string; name: string }> {
    const out: Array<{ path: string; name: string }> = [];
    const statement = this.db.prepare(
      `SELECT cf.path AS path, s.name AS name
       FROM symbols s JOIN commit_files cf ON cf.file_hash = s.file_hash
       WHERE cf.commit_sha = ? AND lower(s.name) LIKE ? ESCAPE '\\'
       LIMIT ?`,
    );
    for (const term of terms) {
      const escaped = term.toLowerCase().replace(/[\\%_]/g, (ch) => `\\${ch}`);
      out.push(...(statement.all(commitSha, `%${escaped}%`, limit) as Array<{ path: string; name: string }>));
    }
    return out;
  }

  refsForFile(fileHash: string): Array<{ name: string; line: number }> {
    return this.db
      .prepare(`SELECT name, line FROM refs WHERE file_hash = ?`)
      .all(fileHash) as Array<{ name: string; line: number }>;
  }
}