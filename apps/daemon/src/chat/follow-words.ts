/**
 * The words on a screen changed ("Add task" is now "Save"), and the plan's checks still look for the old ones. They
 * follow, or the next build would call the app broken for doing what the person asked.
 */
import crypto from "node:crypto";
import type { ProjectStateDb } from "@ef-harness/db";
import { sqlAll, sqlRun } from "../execution/build-coordinator-support.js";

const WORDS = /"([^"\n]*)"|'([^'\n]*)'|`([^`\n]*)`|>([^<>{}\n]+)</g;

function wordsIn(line: string): string[] {
  return [...line.matchAll(WORDS)].map((found) => (found[1] ?? found[2] ?? found[3] ?? found[4] ?? "").trim());
}

/** `[old, new]` for every line of a diff in which only written words changed. */
export function changedWords(diff: string): [string, string][] {
  const pairs = new Map<string, string>();
  let removed: string[] = [];
  let added: string[] = [];
  const settle = (): void => {
    if (removed.length === added.length) {
      removed.forEach((line, at) => {
        const before = wordsIn(line);
        const after = wordsIn(added[at]!);
        if (before.length !== after.length) return;
        before.forEach((old, index) => {
          const now = after[index]!;
          // A class name, a path or a colour is not something a person reads.
          if (old !== now && /\p{L}/u.test(old) && now !== "" && !/^[./#@]|[/{}=;]/.test(old)) pairs.set(old, now);
        });
      });
    }
    removed = [];
    added = [];
  };
  for (const line of diff.split(/\r?\n/)) {
    if (/^(?:---|\+\+\+) /.test(line)) continue;
    if (line.startsWith("-")) {
      if (added.length > 0) settle();
      removed.push(line.slice(1));
    } else if (line.startsWith("+")) added.push(line.slice(1));
    else settle();
  }
  settle();
  return [...pairs];
}

function rewritten(value: unknown, old: string, now: string): unknown {
  if (typeof value === "string") {
    if (value === old) return now;
    let text = value.replaceAll(`=${old}]`, `=${now}]`);
    for (const mark of ['"', "'", "`"]) if (!now.includes(mark)) text = text.replaceAll(`${mark}${old}${mark}`, `${mark}${now}${mark}`);
    return /^(?:label|text)=/.test(text) && text.slice(text.indexOf("=") + 1) === old ? `${text.slice(0, text.indexOf("=") + 1)}${now}` : text;
  }
  if (Array.isArray(value)) return value.map((item) => rewritten(item, old, now));
  if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, rewritten(item, old, now)]));
  return value;
}

/** Puts the new words in the visible checks. `stillThere` keeps words that are also written somewhere else in the app. */
export function followWords(db: ProjectStateDb, diff: string, stillThere: (words: string) => boolean): number {
  const pairs = changedWords(diff).filter(([old]) => !stillThere(old));
  if (pairs.length === 0) return 0;
  let changed = 0;
  for (const row of sqlAll(db, "SELECT id, title, text, fields FROM nodes WHERE kind = 'check' AND status = 'active'")) {
    const before = typeof row.fields === "string" ? row.fields : JSON.stringify(row.fields ?? {});
    let fields: Record<string, unknown>;
    try {
      fields = JSON.parse(before) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (fields.sealed === true || fields.visibility === "held_back") continue;
    for (const [old, now] of pairs) fields = rewritten(fields, old, now) as Record<string, unknown>;
    const after = JSON.stringify(fields);
    if (after === JSON.stringify(JSON.parse(before))) continue;
    const id = String(row.id);
    const hash = crypto.createHash("sha256").update(`${id}\0${String(row.title ?? id)}\0${String(row.text ?? "")}\0${after}`).digest("hex");
    sqlRun(db, "UPDATE nodes SET fields = ?, content_hash = ?, version = version + 1, updated_rev = updated_rev + 1 WHERE id = ?", [after, hash, id]);
    changed += 1;
  }
  return changed;
}
