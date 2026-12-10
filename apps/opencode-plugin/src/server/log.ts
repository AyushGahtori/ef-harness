import fs from "node:fs";
import path from "node:path";

/** Structured diagnostics. Writes JSONL to EF_PLUGIN_LOG when set (tests assert on it); never logs secrets. */
export type PluginLog = (kind: string, data?: Record<string, unknown>) => void;

export function createLog(file: string | undefined): PluginLog {
  return (kind, data = {}) => {
    if (!file) return;
    try {
      fs.appendFileSync(file, `${JSON.stringify({ t: Date.now(), kind, ...data })}\n`);
    } catch {
      // diagnostics must never break a turn
    }
  };
}

/** Where the plugin logs when EF_PLUGIN_LOG is not set: <profile>/logs/plugin.jsonl, so a stuck backend always leaves a trace. */
export function defaultLogFile(profileDir: string): string {
  return path.join(profileDir, "logs", "plugin.jsonl");
}

const MAX_LOG_BYTES = 2 * 1024 * 1024;

/** The log appender for one file: creates its folder, and keeps one rotated copy (<file>.1) once the file passes 2 MB. */
export function createFileLog(file: string): PluginLog {
  let ready = false;
  return (kind, data = {}) => {
    try {
      if (!ready) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        try {
          if (fs.statSync(file).size > MAX_LOG_BYTES) fs.renameSync(file, `${file}.1`);
        } catch {
          // no file yet
        }
        ready = true;
      }
      fs.appendFileSync(file, `${JSON.stringify({ t: Date.now(), kind, ...data })}
`);
    } catch {
      // diagnostics must never break a turn
    }
  };
}
