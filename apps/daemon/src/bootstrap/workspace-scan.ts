import { l0Scan } from "@ef-harness/brownfield";
import type { CanvasDaemonSession } from "../canvas/session.js";
import { sameFolder } from "../project/workspace-choice.js";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";
import { collectL0InWorker } from "./l0-scan-runner.js";
import { maybeRunBrownfieldOnOpen } from "./m5-wiring.js";

export interface WorkspaceScanResult {
  readonly path: string;
  readonly projectId: string;
  readonly scanned: boolean;
  /** Why nothing was scanned, when scanned is false. */
  readonly reason?: "too_broad" | "already_initialized_or_not_a_repo";
  readonly truncated?: boolean;
  readonly fileCount?: number;
  readonly frameworks?: readonly string[];
  readonly durationMs?: number;
  /** True only when the open project's own folder was scanned and recorded in its state. */
  readonly recorded?: boolean;
}

/**
 * The one brownfield entry point (`workspace.scan {path}`). It runs only when asked, never on open. The L0 read runs on a
 * worker thread and skips node_modules, .git, build output and nested repos; it stops at 20k files or 10 s and says so
 * (truncated). The open project's own folder is recorded in its state, as the first open used to do; any other folder
 * is summarised and nothing is written for it.
 */
export async function runWorkspaceScan(input: {
  readonly runtime: ActiveProjectRuntime;
  readonly canvasSession: CanvasDaemonSession;
  readonly emit: (type: string, payload: Record<string, unknown>) => void;
  readonly scanPath: string;
}): Promise<WorkspaceScanResult> {
  const { runtime, scanPath } = input;
  if (l0Scan.isTooBroadToScan(scanPath)) {
    return { path: scanPath, projectId: runtime.projectId, scanned: false, reason: "too_broad" };
  }
  if (sameFolder(scanPath, runtime.workspaceDir)) {
    const summary = await maybeRunBrownfieldOnOpen(runtime, input.canvasSession, input.emit);
    if (!summary) {
      return { path: scanPath, projectId: runtime.projectId, scanned: false, reason: "already_initialized_or_not_a_repo" };
    }
    return {
      path: scanPath,
      projectId: runtime.projectId,
      scanned: true,
      recorded: true,
      fileCount: summary.fileCount,
      frameworks: summary.frameworks,
    };
  }
  const collected = await collectL0InWorker(scanPath);
  return {
    path: scanPath,
    projectId: runtime.projectId,
    scanned: true,
    recorded: false,
    truncated: collected.truncated,
    fileCount: collected.result.files.length,
    frameworks: collected.result.stack.frameworks.frameworks,
    durationMs: Math.round(collected.result.durationMs),
  };
}
