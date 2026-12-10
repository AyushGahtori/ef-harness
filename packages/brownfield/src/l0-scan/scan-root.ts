import os from "node:os";
import path from "node:path";

/**
 * True for a folder that is not one project: a drive root, the user's home folder, or a folder that contains it.
 * The app opens the home folder when no folder was chosen, and scanning it reads the user's whole disk.
 */
export function isTooBroadToScan(root: string, home: string = os.homedir()): boolean {
  const resolved = path.resolve(root);
  if (resolved === path.parse(resolved).root) return true;
  const toHome = path.relative(resolved, path.resolve(home));
  return toHome === "" || (!path.isAbsolute(toHome) && toHome !== ".." && !toHome.startsWith(`..${path.sep}`));
}
