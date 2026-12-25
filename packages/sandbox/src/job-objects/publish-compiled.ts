import fs from "node:fs";

/**
 * Builds `target` once, safely against other processes doing the same: `compile` writes a file only this process uses,
 * which is then moved into place. When another process got there first, its file is used.
 */
export function publishCompiled(target: string, compile: (out: string) => void): void {
  const out = target.replace(/(\.exe)?$/i, `.${String(process.pid)}.building.exe`);
  try {
    compile(out);
    fs.renameSync(out, target);
  } catch (error) {
    if (!fs.existsSync(target)) throw error;
  } finally {
    fs.rmSync(out, { force: true });
  }
}
