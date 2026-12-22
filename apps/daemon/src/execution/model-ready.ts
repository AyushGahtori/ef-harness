import type { ActiveProjectRuntime } from "../project/project-runtime.js";
import type { BuildCoordinator } from "./build-coordinator.js";
import { resolveCodingConnection } from "./coding-connection.js";

/**
 * The plain reason no model can do the build, or null (N10). It asks the same question each coding attempt asks, and
 * sends no request to a paid provider. Whether the app has models is read from the coordinator's own bridge.
 */
export async function noModelReason(build: BuildCoordinator, runtime: ActiveProjectRuntime, _appHasModels?: boolean): Promise<string | null> {
  const target = await resolveCodingConnection(build, runtime);
  return target.kind === "none" ? target.reason : null;
}
