import { exportSecretPatterns } from "../exporter/secret-patterns.js";

function re(source: string, flags = "g"): RegExp {
  return new RegExp(source, flags);
}

export function importSecretPatterns(): readonly RegExp[] {
  return [...exportSecretPatterns(), re("\\.env\\b")];
}
