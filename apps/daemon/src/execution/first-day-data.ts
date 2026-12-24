/**
 * An app being tried saves things: a list one feature filled is no longer empty for the next. This remembers the files
 * of a checkout before the app first runs, and puts them back between two tries.
 */
import fs from "node:fs";
import path from "node:path";

/** Packages and build output are not data, and making them again is slow. */
const LEFT_ALONE = new Set(["node_modules", ".git", "dist", "build", "out", ".next", ".vite", ".turbo", ".cache", "coverage"]);
const MAX_KEPT_BYTES = 8 * 1024 * 1024;

export interface FirstDayData {
  /** Only while the app is stopped: an open database cannot be replaced. */
  restore(): void;
  /** What is new right after the app was built is build output, whatever its folder is called: it stays. */
  adopt(): void;
}

function filesIn(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (LEFT_ALONE.has(entry.name)) continue;
      const file = path.join(dir, entry.name);
      // A link is never followed: what it points to is not the checkout's.
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile()) found.push(file);
    }
  };
  walk(root);
  return found;
}

export function firstDayData(checkoutPath: string): FirstDayData {
  const before = new Map<string, Buffer | null>();
  const adopt = (): void => {
    for (const file of filesIn(checkoutPath)) if (!before.has(file)) keep(file);
  };
  const keep = (file: string): void => void before.set(file, fs.statSync(file).size <= MAX_KEPT_BYTES ? fs.readFileSync(file) : null);
  adopt();
  return {
    adopt,
    restore() {
      for (const file of filesIn(checkoutPath)) if (!before.has(file)) fs.rmSync(file, { force: true, maxRetries: 10, retryDelay: 100 });
      for (const [file, content] of before) {
        if (content === null || (fs.existsSync(file) && fs.readFileSync(file).equals(content))) continue;
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, content);
      }
    },
  };
}
