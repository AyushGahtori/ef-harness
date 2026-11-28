export const packageName = "@ef-harness/portability" as const;
export const layer = 4 as const;

export function packageIdentity(): {
  readonly name: typeof packageName;
  readonly layer: typeof layer;
} {
  return { name: packageName, layer };
}

export const portabilityModules = ["exporter", "rehydration", "broker"] as const;

export { portabilityDependencySeams } from "./seams.js";
export * as exporter from "./exporter/index.js";
export * as rehydration from "./rehydration/index.js";
export * as broker from "./broker/index.js";
