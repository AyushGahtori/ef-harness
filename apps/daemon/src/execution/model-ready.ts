import type { ActiveProjectRuntime } from "../project/project-runtime.js";
import type { BuildCoordinator } from "./build-coordinator.js";

const LOCAL_MODEL_URLS = ["http://127.0.0.1:11434/api/tags", "http://127.0.0.1:1234/v1/models"];

/**
 * The plain reason no model can do the build, or null (N10). It looks for a saved key, a model of the app, a signed-in
 * coding tool and a local model. It sends no request to a paid provider.
 */
export async function noModelReason(build: BuildCoordinator, runtime: ActiveProjectRuntime, appHasModels: boolean): Promise<string | null> {
  if (appHasModels) return null;
  if (await build.readVaultKeyInMemory(runtime)) return null;
  const tools = Object.values(build.lastProbe?.foreignRuntimes ?? {});
  if (tools.some((tool) => tool.runtime !== "opencode" && tool.enabled && tool.status === "ready")) return null;
  for (const url of LOCAL_MODEL_URLS) {
    try {
      if ((await fetch(url, { signal: AbortSignal.timeout(1000) })).ok) return null;
    } catch {
      // Not running.
    }
  }
  return "No model is connected, so no code can be written. Open Connections and add a key, sign in to a coding tool or start a local model.";
}
