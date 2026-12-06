import type { CodeIndexSymbol } from "../l2-cards/types.js";
import type { CodeMapQueryPort } from "../l2-cards/ports.js";
import { CodeIndexDatabase } from "./code-index-db.js";

const STOP_WORDS = new Set(["the", "and", "for", "with", "from", "into", "that", "this", "fix", "add", "update", "make"]);

/** Splits a free-text request into the lower-case words worth matching against symbol names. */
export function requestTerms(request: string): string[] {
  const words = request
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/g)
    .filter((word) => word.length >= 3 && !STOP_WORDS.has(word));
  return [...new Set(words)];
}

/**
 * Reads the per-project `code-index.db` for one commit through the query port the L2 focus selector
 * uses, so focus selection runs against the real L1 index rather than a hand-built map. Each call
 * opens and closes its own handle, so a long-lived service never holds the database open.
 */
export class CodeIndexCodeMap implements CodeMapQueryPort {
  constructor(private readonly dbPath: string) {}

  private with<T>(run: (db: CodeIndexDatabase) => T): T {
    const db = new CodeIndexDatabase(this.dbPath);
    try {
      return run(db);
    } finally {
      db.close();
    }
  }

  listFiles(commitSha: string): readonly string[] {
    return this.with((db) => db.listPathsForCommit(commitSha));
  }

  fileRank(commitSha: string, filePath: string): number | null {
    return this.with((db) => db.fileRankFor(commitSha, filePath));
  }

  searchSymbols(query: string): readonly { readonly path: string; readonly name: string }[] {
    const terms = requestTerms(query);
    if (terms.length === 0) return [];
    // The query port has no commit parameter: search every indexed commit's latest build.
    return this.with((db) => {
      const commit = db.latestCommit();
      return commit === null ? [] : db.searchSymbolNames(commit, terms);
    });
  }

  symbolsForPath(commitSha: string, filePath: string): readonly CodeIndexSymbol[] {
    return this.with((db) => db.symbolsAtPath(commitSha, filePath));
  }

  fileHash(commitSha: string, filePath: string): string | null {
    return this.with((db) => db.getStoredHash(commitSha, filePath));
  }
}
