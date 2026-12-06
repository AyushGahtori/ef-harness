import fs from "node:fs";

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
