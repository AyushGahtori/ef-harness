import path from "node:path";
import { fileURLToPath } from "node:url";

export const CANONICAL_ASSETS = {
  stateSql: "schema/state.sql",
  globalSql: "schema/global.sql",
  telemetrySql: "schema/telemetry.sql",
  codeIndexSql: "schema/code-index.sql",
  queriesSql: "schema/queries.sql",
  inferOrAskSkill: "skills/infer-or-ask/SKILL.md",
  resumeChangerBenchmark: "resume-changer-benchmark.json",
  mergeDiagramsScript: "tools/merge-diagrams.js",
  mermaidLargeConfig: "tools/mermaid-large.json",
} as const;

export type CanonicalAssetKey = keyof typeof CANONICAL_ASSETS;

export function repositoryRoot(moduleUrl: string = import.meta.url): string {
  return path.resolve(path.dirname(fileURLToPath(moduleUrl)), "..", "..", "..");
}

export function canonicalAssetRelative(key: CanonicalAssetKey): string {
  return CANONICAL_ASSETS[key];
}

export function canonicalAssetAbsolute(
  key: CanonicalAssetKey,
  moduleUrl: string = import.meta.url,
): string {
  return path.join(repositoryRoot(moduleUrl), CANONICAL_ASSETS[key]);
}
