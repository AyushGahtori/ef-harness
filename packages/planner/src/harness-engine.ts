import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { HarnessRunEngine, createHostSandboxSelector, type IsolationResolver, type SandboxTierSelector } from "@ef-harness/sandbox";

export interface OpenHarnessRunEngineOptions {
  readonly telemetryDbPath?: string;
  readonly artifactRoot?: string;
  /** Already probed selector, or the isolation a build chose. Isolation is always attached. */
  readonly isolation?: SandboxTierSelector | IsolationResolver;
  /** Only for a build the person started: see `HarnessRunEngineDeps.unguardedFallback`. */
  readonly unguardedFallback?: boolean;
}

/** A sandboxed command engine with a private telemetry file so parallel tests do not share one database. */
export function openHarnessRunEngine(options: OpenHarnessRunEngineOptions = {}): HarnessRunEngine {
  const needsTemp = !options.telemetryDbPath || !options.artifactRoot;
  const root = needsTemp ? mkdtempSync(path.join(tmpdir(), "ef-run-")) : null;
  const engine = new HarnessRunEngine({
    telemetryDbPath: options.telemetryDbPath ?? path.join(root!, "telemetry.db"),
    artifactRoot: options.artifactRoot ?? path.join(root!, "artifacts"),
    isolation:
      options.isolation ??
      createHostSandboxSelector(),
    unguardedFallback: options.unguardedFallback === true,
  });
  if (root) {
    const originalClose = engine.close.bind(engine);
    engine.close = () => {
      try {
        originalClose();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    };
  }
  return engine;
}
