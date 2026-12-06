export const APP_AREA_HEALTH_VALUES = ["healthy", "degraded", "broken", "unknown"] as const;
export type AppAreaHealth = (typeof APP_AREA_HEALTH_VALUES)[number];

export const APP_AREA_DISPOSITIONS = [
  "keep_verified",
  "keep_with_defects",
  "partial_complete",
  "replace_rebuild",
  "net_new",
  "undecided",
] as const;
export type AppAreaDisposition = (typeof APP_AREA_DISPOSITIONS)[number];

export type AppAreaAnomalyKind =
  | "baseline_debt"
  | "broken_test"
  | "no_tests"
  | "stub_or_empty"
  | "parse_error"
  | "orphan_module";

export type AppAreaAnomalySeverity = "low" | "medium" | "high";

export interface AppAreaAnomaly {
  readonly id: string;
  readonly kind: AppAreaAnomalyKind;
  readonly severity: AppAreaAnomalySeverity;
  readonly message: string;
  readonly path?: string;
  readonly ruleId?: string;
  readonly line?: number;
}

export interface XrayFileInput {
  readonly path: string;
  readonly symbolCount: number;
  readonly pageRank?: number;
  readonly isTest?: boolean;
  readonly hasParseError?: boolean;
}

export interface XrayDebtInput {
  readonly fingerprint: string;
  readonly path: string;
  readonly ruleId: string;
  readonly line: number;
  readonly status: "open" | "fixed" | "waived" | "superseded";
}

export interface XrayComponentNodeInput {
  readonly id: string;
  readonly title: string;
  readonly path?: string;
}

export interface XrayTestHealthInput {
  readonly status: "green" | "broken" | "skipped" | "unmeasured";
  readonly failingPaths?: readonly string[];
  readonly summary?: string;
}

export interface AppAreaCluster {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly paths: readonly string[];
  readonly fileCount: number;
  readonly symbolCount: number;
  readonly keyFiles: readonly string[];
  readonly componentNodeIds: readonly string[];
  readonly health: AppAreaHealth;
  readonly anomalies: readonly AppAreaAnomaly[];
  readonly disposition: AppAreaDisposition;
  readonly suggestedDisposition: Exclude<AppAreaDisposition, "undecided" | "net_new">;
}

export interface BrownfieldXraySummary {
  readonly totalAreas: number;
  readonly healthy: number;
  readonly degraded: number;
  readonly broken: number;
  readonly unknown: number;
  readonly totalAnomalies: number;
}

export interface BrownfieldXraySnapshot {
  readonly schema: "brownfield-xray@1";
  readonly generatedAtMs: number;
  readonly commitSha: string;
  readonly areas: readonly AppAreaCluster[];
  readonly summary: BrownfieldXraySummary;
}
