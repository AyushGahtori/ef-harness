import type {
  AppAreaAnomaly,
  AppAreaCluster,
  AppAreaDisposition,
  AppAreaHealth,
  BrownfieldXraySnapshot,
  BrownfieldXraySummary,
  XrayComponentNodeInput,
  XrayDebtInput,
  XrayFileInput,
  XrayTestHealthInput,
} from "./types.js";

const TEST_FILE_RE = /(?:^|\/)(?:__tests__|tests?)\/|(?:\.(?:test|spec)\.[cm]?[jt]sx?$)/i;
const SOURCE_EXT_RE = /\.[cm]?[jt]sx?$|\.(?:py|go|rs|java|kt|rb|php)$/i;
const HIGH_RISK_RULE_RE = /secret|exec|inject|eval|sql|xss|auth/i;

export interface ClusterAppAreasInput {
  readonly commitSha: string;
  readonly files: readonly XrayFileInput[];
  readonly debt?: readonly XrayDebtInput[];
  readonly components?: readonly XrayComponentNodeInput[];
  readonly testHealth?: XrayTestHealthInput | null;
  readonly existingDispositions?: ReadonlyMap<string, AppAreaDisposition>;
  readonly generatedAtMs?: number;
}

function normalizePath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
}

function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "root"
  );
}

interface AreaKey {
  readonly slug: string;
  readonly name: string;
  readonly prefix: string;
}

function areaKeyForPath(rawPath: string): AreaKey {
  const rel = normalizePath(rawPath);
  const parts = rel.split("/").filter(Boolean);
  if (parts.length <= 1) {
    return { slug: "root", name: "root", prefix: "" };
  }
  const [first, second] = parts;
  if ((first === "packages" || first === "apps") && second) {
    return {
      slug: slugify(`${first}-${second}`),
      name: `${first}/${second}`,
      prefix: `${first}/${second}`,
    };
  }
  if ((first === "src" || first === "app" || first === "lib") && second) {
    const isFileInRoot = parts.length === 2 && /\.[a-z0-9]+$/i.test(second);
    if (isFileInRoot) {
      return { slug: slugify(first), name: first, prefix: first };
    }
    return {
      slug: slugify(`${first}-${second}`),
      name: second,
      prefix: `${first}/${second}`,
    };
  }
  return {
    slug: slugify(first ?? "root"),
    name: first ?? "root",
    prefix: first ?? "",
  };
}

function isTestPath(rel: string, flag?: boolean): boolean {
  return flag === true || TEST_FILE_RE.test(rel);
}

function computeHealth(fileCount: number, anomalies: readonly AppAreaAnomaly[]): AppAreaHealth {
  if (fileCount === 0) return "unknown";
  const highCount = anomalies.filter((a) => a.severity === "high").length;
  const openDebtCount = anomalies.filter((a) => a.kind === "baseline_debt").length;
  if (highCount > 0 || openDebtCount >= 5) return "broken";
  if (anomalies.length > 0) return "degraded";
  return "healthy";
}

function suggestDisposition(
  health: AppAreaHealth,
  anomalies: readonly AppAreaAnomaly[],
): Exclude<AppAreaDisposition, "undecided" | "net_new"> {
  if (health === "healthy") return "keep_verified";
  if (health === "broken" || anomalies.some((a) => a.kind === "stub_or_empty")) {
    return "partial_complete";
  }
  return "keep_with_defects";
}

/**
 * Deterministically clusters repository files, symbols, baseline debt, and component nodes into
 * App Areas (`arch_node` with `fields.arch_role = "app_area"`).
 */
export function clusterAppAreas(input: ClusterAppAreasInput): BrownfieldXraySnapshot {
  const generatedAtMs = input.generatedAtMs ?? Date.now();
  const debtByPath = new Map<string, XrayDebtInput[]>();
  for (const row of input.debt ?? []) {
    if (row.status !== "open") continue;
    const norm = normalizePath(row.path);
    const list = debtByPath.get(norm) ?? [];
    list.push(row);
    debtByPath.set(norm, list);
  }

  const buckets = new Map<
    string,
    {
      key: AreaKey;
      files: Array<XrayFileInput & { readonly normPath: string }>;
      prefixes: Set<string>;
    }
  >();

  for (const file of input.files) {
    const normPath = normalizePath(file.path);
    if (!normPath) continue;
    const key = areaKeyForPath(normPath);
    const existing = buckets.get(key.slug);
    if (existing) {
      existing.files.push({ ...file, normPath });
      if (key.prefix) existing.prefixes.add(key.prefix);
    } else {
      buckets.set(key.slug, {
        key,
        files: [{ ...file, normPath }],
        prefixes: new Set(key.prefix ? [key.prefix] : []),
      });
    }
  }

  const failingTestPaths = new Set((input.testHealth?.failingPaths ?? []).map(normalizePath));
  const components = input.components ?? [];
  const areas: AppAreaCluster[] = [];

  for (const bucket of buckets.values()) {
    const id = `brownfield:app-area:${bucket.key.slug}`;
    const paths = bucket.files.map((f) => f.normPath).sort((a, b) => a.localeCompare(b));
    const pathSet = new Set(paths);
    const symbolCount = bucket.files.reduce((sum, f) => sum + f.symbolCount, 0);
    const keyFiles = [...bucket.files]
      .sort((a, b) => (b.pageRank ?? 0) - (a.pageRank ?? 0) || a.normPath.localeCompare(b.normPath))
      .slice(0, 5)
      .map((f) => f.normPath);

    const anomalies: AppAreaAnomaly[] = [];
    let testFileCount = 0;
    let sourceFileCount = 0;
    let emptySourceCount = 0;

    for (const file of bucket.files) {
      const test = isTestPath(file.normPath, file.isTest);
      if (test) {
        testFileCount += 1;
      } else if (SOURCE_EXT_RE.test(file.normPath)) {
        sourceFileCount += 1;
        if (file.symbolCount === 0 && !file.hasParseError) {
          emptySourceCount += 1;
        }
      }

      if (file.hasParseError) {
        anomalies.push({
          id: `${id}:parse:${file.normPath}`,
          kind: "parse_error",
          severity: "high",
          message: `Syntax/parse error in ${file.normPath}`,
          path: file.normPath,
        });
      }

      for (const debtRow of debtByPath.get(file.normPath) ?? []) {
        anomalies.push({
          id: `${id}:debt:${debtRow.fingerprint}`,
          kind: "baseline_debt",
          severity: HIGH_RISK_RULE_RE.test(debtRow.ruleId) ? "high" : "medium",
          message: `${debtRow.ruleId} at ${file.normPath}:${String(debtRow.line)}`,
          path: file.normPath,
          ruleId: debtRow.ruleId,
          line: debtRow.line,
        });
      }

      if (failingTestPaths.has(file.normPath)) {
        anomalies.push({
          id: `${id}:broken-test:${file.normPath}`,
          kind: "broken_test",
          severity: "high",
          message: `Failing test in ${file.normPath}`,
          path: file.normPath,
        });
      }
    }

    if (
      input.testHealth?.status === "broken" &&
      failingTestPaths.size === 0 &&
      testFileCount > 0
    ) {
      anomalies.push({
        id: `${id}:broken-test:suite`,
        kind: "broken_test",
        severity: "high",
        message: input.testHealth.summary ?? "Baseline test suite is broken",
      });
    }

    if (sourceFileCount >= 2 && testFileCount === 0) {
      anomalies.push({
        id: `${id}:no-tests`,
        kind: "no_tests",
        severity: "low",
        message: `No test files detected in ${bucket.key.name} (${String(sourceFileCount)} source files)`,
      });
    }

    if (emptySourceCount > 0 && sourceFileCount > 0) {
      anomalies.push({
        id: `${id}:stub-or-empty`,
        kind: "stub_or_empty",
        severity: emptySourceCount * 2 >= sourceFileCount ? "medium" : "low",
        message: `${String(emptySourceCount)}/${String(sourceFileCount)} source files have 0 extracted symbols`,
      });
    }

    anomalies.sort((a, b) => a.id.localeCompare(b.id));

    const componentNodeIds = components
      .filter((comp) => {
        const compPath = comp.path ? normalizePath(comp.path) : "";
        if (compPath) {
          if (pathSet.has(compPath)) return true;
          for (const prefix of bucket.prefixes) {
            if (compPath === prefix || compPath.startsWith(`${prefix}/`)) return true;
          }
        }
        return (
          comp.title.toLowerCase() === bucket.key.name.toLowerCase() ||
          slugify(comp.title) === bucket.key.slug ||
          (comp.id === "brownfield-root" && buckets.size === 1)
        );
      })
      .map((c) => c.id)
      .sort((a, b) => a.localeCompare(b));

    const health = computeHealth(paths.length, anomalies);
    const suggested = suggestDisposition(health, anomalies);
    const disposition = input.existingDispositions?.get(id) ?? "undecided";

    areas.push({
      id,
      name: bucket.key.name,
      slug: bucket.key.slug,
      paths,
      fileCount: paths.length,
      symbolCount,
      keyFiles,
      componentNodeIds,
      health,
      anomalies,
      disposition,
      suggestedDisposition: suggested,
    });
  }

  areas.sort((a, b) => b.fileCount - a.fileCount || a.name.localeCompare(b.name));

  const summary: BrownfieldXraySummary = {
    totalAreas: areas.length,
    healthy: areas.filter((a) => a.health === "healthy").length,
    degraded: areas.filter((a) => a.health === "degraded").length,
    broken: areas.filter((a) => a.health === "broken").length,
    unknown: areas.filter((a) => a.health === "unknown").length,
    totalAnomalies: areas.reduce((sum, a) => sum + a.anomalies.length, 0),
  };

  return {
    schema: "brownfield-xray@1",
    generatedAtMs,
    commitSha: input.commitSha,
    areas,
    summary,
  };
}
