// One rule for "which build is this daemon": the launcher (scripts/bin/ef.mjs), the plugin and the daemon all import it.
// The stamp is the newest modification time and the total size of every .js/.mjs file of the daemon build, so a change to ANY
// file changes it. (It used to be one file's mtime and size; tsc leaves unchanged files alone, so a rebuilt daemon kept
// the same stamp and an old daemon was reused as if it were current.)
import fs from "node:fs";
import path from "node:path";

const BUILD_FOLDERS = new Set(["dist", "dist-bundle"]);

function jsFilesUnder(folder, out) {
  let entries;
  try {
    entries = fs.readdirSync(folder, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) jsFilesUnder(full, out);
    else if (/\.(?:m?js)$/.test(entry.name)) out.push(full);
  }
}

/**
 * The stamp of the build that `entryFile` belongs to: `0.0.0+<newest mtime, base 36>.<total bytes, base 36>`.
 * `entryFile` lies in `dist/` (tsc output) or in `dist-bundle/` (the bundle, which has the stamp of the dist it was built from).
 * Outside both (a source run) the stamp falls back to that one file, as before. Returns "0.0.0" when nothing can be read.
 */
export function buildStampForEntry(entryFile) {
  try {
    const resolved = path.resolve(entryFile);
    let folder = path.dirname(resolved);
    let root = null;
    while (path.dirname(folder) !== folder) {
      if (BUILD_FOLDERS.has(path.basename(folder))) {
        root = folder;
        break;
      }
      folder = path.dirname(folder);
    }
    const files = [];
    if (root === null) files.push(resolved);
    // The bundle is built from dist and is only used when it is the newer of the two, so both name the same build.
    else jsFilesUnder(path.basename(root) === "dist-bundle" ? path.join(path.dirname(root), "dist") : root, files);
    let newest = 0;
    let bytes = 0;
    for (const file of files) {
      const stat = fs.statSync(file);
      newest = Math.max(newest, Math.round(stat.mtimeMs));
      bytes += stat.size;
    }
    return files.length === 0 ? "0.0.0" : `0.0.0+${newest.toString(36)}.${bytes.toString(36)}`;
  } catch {
    return "0.0.0";
  }
}
