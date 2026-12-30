import fs from "node:fs";
import path from "node:path";

/**
 * V2 P2.2 — Pre-launch worktree reparse-point, symlink-escape, hardlink, and Windows path-syntax guard.
 *
 * Mitigates Windows sandbox escape vectors (junctions/symlinks pointing outside the worktree,
 * hardlinks with nlink > 1 outside read-only node_modules CAS, UNC loopback paths, and NTFS ADS).
 */

export interface LinkSafetyFinding {
  readonly kind: "symlink_escape" | "hardlink_outside_cas" | "unsafe_path_syntax";
  readonly path: string;
  readonly detail: string;
}

export interface LinkSafetyScanResult {
  readonly ok: boolean;
  readonly scannedEntries: number;
  readonly findings: readonly LinkSafetyFinding[];
}

export interface LinkSafetyScanOptions {
  /** Directory names skipped because they hold read-only CAS hardlinks/junctions (defaults to `node_modules` and `.git`). */
  readonly exemptDirs?: readonly string[];
  /** Maximum entries scanned so huge repos cannot stall launch. */
  readonly maxEntries?: number;
}

const UNSAFE_WINDOWS_PATH_RE = /(?:^\\\\\?\\|^\\\\(?:localhost|127\.0\.0\.1)\\|:[A-Za-z0-9_$-]+$)/i;

/** Checks a raw path string for Windows `\\?\`, UNC loopback (`\\localhost\c$`), or NTFS alternate data streams (`file.txt:stream`). */
export function hasUnsafeWindowsPathSyntax(rawPath: string): boolean {
  const withoutDrive = rawPath.replace(/^[A-Za-z]:/, "");
  return UNSAFE_WINDOWS_PATH_RE.test(rawPath) || withoutDrive.includes(":");
}

export function scanWorktreeLinkSafety(
  worktreePath: string,
  options: LinkSafetyScanOptions = {},
): LinkSafetyScanResult {
  const findings: LinkSafetyFinding[] = [];
  if (hasUnsafeWindowsPathSyntax(worktreePath)) {
    findings.push({
      kind: "unsafe_path_syntax",
      path: worktreePath,
      detail: "Worktree path uses disallowed Windows device/UNC/ADS syntax.",
    });
    return { ok: false, scannedEntries: 0, findings };
  }

  const root = fs.realpathSync(worktreePath);
  const rootPrefix = root.endsWith(path.sep) ? root.toLowerCase() : `${root}${path.sep}`.toLowerCase();
  const exempt = new Set((options.exemptDirs ?? ["node_modules", ".git"]).map((d) => d.toLowerCase()));
  const maxEntries = options.maxEntries ?? 20_000;
  let scanned = 0;

  const walk = (dir: string): void => {
    if (scanned >= maxEntries) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (scanned >= maxEntries) return;
      if (exempt.has(entry.name.toLowerCase())) continue;
      scanned += 1;
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full).replaceAll("\\", "/");
      if (hasUnsafeWindowsPathSyntax(entry.name)) {
        findings.push({
          kind: "unsafe_path_syntax",
          path: rel,
          detail: "Entry name contains NTFS alternate data stream or unsafe syntax.",
        });
        continue;
      }
      let lstat: fs.Stats;
      try {
        lstat = fs.lstatSync(full);
      } catch {
        continue;
      }
      if (lstat.isSymbolicLink()) {
        let target: string;
        try {
          target = fs.realpathSync(full);
        } catch {
          findings.push({
            kind: "symlink_escape",
            path: rel,
            detail: "Dangling symlink/junction inside worktree.",
          });
          continue;
        }
        const targetLower = target.toLowerCase();
        if (targetLower !== root.toLowerCase() && !targetLower.startsWith(rootPrefix)) {
          findings.push({
            kind: "symlink_escape",
            path: rel,
            detail: `Symlink/junction resolves outside worktree to ${target}.`,
          });
        }
        continue;
      }
      if (lstat.isFile() && lstat.nlink > 1) {
        findings.push({
          kind: "hardlink_outside_cas",
          path: rel,
          detail: `File has link count ${String(lstat.nlink)} > 1 outside read-only CAS.`,
        });
      } else if (lstat.isDirectory()) {
        walk(full);
      }
    }
  };

  walk(root);
  return { ok: findings.length === 0, scannedEntries: scanned, findings };
}
