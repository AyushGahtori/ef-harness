// Patch engine for the EF Harness OpenCode v2.4.5 fork kit.
//
// Every edit is an exact-anchor replacement against the real upstream file. An anchor that is missing or
// ambiguous throws a PatchError that names the patch id and the file, so an upstream line that moved fails
// loudly instead of being skipped. An edit whose markers are all present is already applied and is left alone,
// which makes re-applying over a patched tree a no-op.

import fs from "node:fs";
import path from "node:path";

export class PatchError extends Error {
  /**
   * @param {string} patchId
   * @param {string} file  path relative to the fork root
   * @param {string} message
   */
  constructor(patchId, file, message) {
    super(`[${patchId}] ${file}: ${message}`);
    this.name = "PatchError";
    this.patchId = patchId;
    this.file = file;
  }
}

/** Counts non-overlapping occurrences of `needle` in `haystack`. */
export function countOccurrences(haystack, needle) {
  if (needle.length === 0) return 0;
  let count = 0;
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(needle, from);
    if (at === -1) return count;
    count += 1;
    from = at + needle.length;
  }
}

/**
 * Applies ordered steps. Each step is [anchor, replacement] or [anchor, replacement, { all: true }].
 * Without `all`, the anchor must occur exactly once.
 */
export function applySteps(content, steps, ctx) {
  let next = content;
  for (const [anchor, replacement, options = {}] of steps) {
    const occurrences = countOccurrences(next, anchor);
    if (occurrences === 0) {
      throw new PatchError(
        ctx.patchId,
        ctx.file,
        `anchor not found (upstream text moved or changed): ${JSON.stringify(anchor.slice(0, 160))}`,
      );
    }
    if (occurrences > 1 && !options.all) {
      throw new PatchError(
        ctx.patchId,
        ctx.file,
        `anchor matches ${occurrences} times, expected exactly 1: ${JSON.stringify(anchor.slice(0, 160))}`,
      );
    }
    next = options.all ? next.split(anchor).join(replacement) : next.replace(anchor, () => replacement);
  }
  return next;
}

/** True when every required marker is present and no forbidden marker remains. */
export function hasMarkers(content, edit) {
  return (
    edit.requiredMarkers.every((marker) => content.includes(marker)) &&
    edit.forbiddenMarkers.every((marker) => !content.includes(marker))
  );
}

/** Lists the markers that a file is missing or still contains. Empty when the edit is fully applied. */
export function markerIssues(content, edit) {
  const issues = [];
  for (const marker of edit.requiredMarkers) {
    if (!content.includes(marker)) issues.push(`missing marker ${JSON.stringify(marker)}`);
  }
  for (const marker of edit.forbiddenMarkers) {
    if (content.includes(marker)) issues.push(`forbidden marker ${JSON.stringify(marker)} still present`);
  }
  return issues;
}

/**
 * A file store over a fork root. Reads prefer an in-memory overlay, so a first pass can validate every edit
 * (chained edits to the same file included) without touching disk. Writes go to the overlay when it is given.
 */
export function createStore(targetRoot, { overlay = null } = {}) {
  return {
    root: targetRoot,
    exists(file) {
      return (overlay !== null && overlay.has(file)) || fs.existsSync(path.join(targetRoot, file));
    },
    read(file) {
      if (overlay !== null && overlay.has(file)) return overlay.get(file);
      return fs.readFileSync(path.join(targetRoot, file), "utf8");
    },
    write(file, content) {
      if (overlay !== null) {
        overlay.set(file, content);
        return;
      }
      const abs = path.join(targetRoot, file);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content, "utf8");
    },
  };
}

/**
 * Applies one edit through a store. Returns { file, status, changed, next } where status is
 * "already-applied" | "patched" | "created". Nothing is written when `write` is false.
 */
export function applyEdit(patch, edit, store, { write = true } = {}) {
  const ctx = { patchId: patch.id, file: edit.file };

  if (edit.create) {
    if (store.exists(edit.file)) {
      const current = store.read(edit.file);
      if (hasMarkers(toLf(current), edit)) return { file: edit.file, status: "already-applied", changed: false, next: current };
      throw new PatchError(patch.id, edit.file, "file already exists without this patch’s markers; refusing to overwrite it");
    }
    const next = edit.create(store.root ?? null, ctx);
    const issues = markerIssues(next, edit);
    if (issues.length) throw new PatchError(patch.id, edit.file, `generated content is invalid: ${issues.join("; ")}`);
    if (write) store.write(edit.file, next);
    return { file: edit.file, status: "created", changed: true, next };
  }

  if (!store.exists(edit.file)) {
    throw new PatchError(patch.id, edit.file, "upstream file not found; the checkout is not OpenCode v2.4.5 or the path moved");
  }
  const current = store.read(edit.file);
  // Anchors and markers are written with LF. Upstream checkouts on Windows use CRLF, so everything is matched on LF
  // and the file's own line ending is restored on the way out; that keeps the diff to the edited lines.
  const crlf = current.includes("\r\n");
  const lf = toLf(current);
  if (hasMarkers(lf, edit)) return { file: edit.file, status: "already-applied", changed: false, next: current };

  const nextLf = applySteps(lf, edit.steps ?? [], ctx);
  const issues = markerIssues(nextLf, edit);
  if (issues.length) {
    throw new PatchError(patch.id, edit.file, `after applying steps the file is still wrong: ${issues.join("; ")}`);
  }
  const next = crlf ? nextLf.replace(/\n/g, "\r\n") : nextLf;
  if (write) store.write(edit.file, next);
  return { file: edit.file, status: "patched", changed: true, next };
}

/** Normalizes CRLF to LF so anchors and markers written with LF match Windows checkouts. */
export function toLf(text) {
  return text.replace(/\r\n/g, "\n");
}

/** Checks one edit against a patched tree. Returns human-readable issues, prefixed with the patch id. */
export function verifyEdit(patch, edit, targetRoot) {
  const abs = path.join(targetRoot, edit.file);
  if (!fs.existsSync(abs)) return [`[${patch.id}] missing patched file: ${edit.file}`];
  const content = toLf(fs.readFileSync(abs, "utf8"));
  return markerIssues(content, edit).map((issue) => `[${patch.id}] ${edit.file}: ${issue}`);
}
