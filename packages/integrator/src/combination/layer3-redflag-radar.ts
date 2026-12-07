import { createHash } from "node:crypto";
import type {
  BaselineDebtManifest,
  RadarHit,
  RadarRuleDefinition,
  RuntimeBoundaryKind,
} from "./types.js";

const PROHIBITED_OAUTH_PREFIX = ["sk-ant-", "oat[0-9a-zA-Z_-]*"].join("");
const NO_VERIFY_FLAG = ["--no-", "verify"].join("");

export const BUILTIN_RADAR_RULE_PACK: readonly RadarRuleDefinition[] = [
  {
    id: "R1_EMPTY_IDENTITY_BARREL",
    radarCategory: 1,
    severity: "HIGH",
    targetBoundaries: ["node_server", "browser_renderer", "electron_main"],
    includeGlobs: ["packages/*/src/index.ts", "src/index.ts"],
    pattern: "export\\s+const\\s+packageIdentity\\b",
    ignoreBaselineFingerprints: false,
    remediationHint:
      "Replace placeholder packageIdentity barrel with real module re-exports or regenerate via TaskExportSidecar.",
  },
  {
    id: "R2_SHADOW_INMEMORY_FACTORY_DEFAULT",
    radarCategory: 2,
    severity: "CRITICAL",
    targetBoundaries: ["node_server", "python_worker", "electron_main"],
    includeGlobs: ["packages/*/src/**/*.ts", "apps/*/src/**/*.ts", "src/**/*.py"],
    excludeGlobs: ["**/*.test.*", "**/tests/**", "**/spikes/**"],
    pattern: "new\\s+(InMemory|Local|Fake|Mock|Stub|Noop)[A-Z][A-Za-z0-9_]*\\s*\\(",
    ignoreBaselineFingerprints: true,
    remediationHint:
      "Inject real DB/IPC port from container/factory instead of silently instantiating InMemory*/Local* defaults in production paths.",
  },
  {
    id: "R3_ROGUE_SQLITE_DRIVER_OUTSIDE_DB",
    radarCategory: 3,
    severity: "CRITICAL",
    targetBoundaries: ["node_server", "python_worker", "electron_main"],
    includeGlobs: ["packages/*/src/**/*.ts", "apps/*/src/**/*.ts", "src/**/*.py"],
    excludeGlobs: ["packages/db/**", "**/migrations/**", "**/*.test.*", "**/tests/**"],
    pattern: "(new\\s+DatabaseSync|new\\s+sqlite3\\.Database|sqlite3\\.connect\\(|CREATE\\s+TABLE\\s+IF\\s+NOT\\s+EXISTS)",
    ignoreBaselineFingerprints: true,
    remediationHint: "Route all persistence through the designated single-writer DB package and migration runner.",
  },
  {
    id: "R4_NODE_BUILTIN_IN_BROWSER_RENDERER",
    radarCategory: 4,
    severity: "CRITICAL",
    targetBoundaries: ["browser_renderer", "electron_preload"],
    includeGlobs: ["apps/renderer/src/**", "apps/web/src/**", "src/client/**"],
    pattern: "from\\s+['\"]node:(sqlite|fs|path|crypto|url|child_process|net|os)['\"]",
    ignoreBaselineFingerprints: false,
    remediationHint:
      "Remove Node builtin imports from sandboxed browser/renderer code; proxy privileged operations via IPC/API.",
  },
  {
    id: "R5_UNHARVESTED_DIRTY_DELTA_MARKER",
    radarCategory: 5,
    severity: "HIGH",
    targetBoundaries: ["node_server", "browser_renderer", "electron_main", "test_suite"],
    includeGlobs: ["packages/**", "apps/**", "src/**"],
    pattern: "^(<{7}\\s|={7}$|>{7}\\s)",
    flags: "m",
    ignoreBaselineFingerprints: false,
    remediationHint: "Resolve conflict markers cleanly before landing or exporting handoff patches.",
  },
  {
    id: "R6_RAW_ASSET_WITHOUT_PACKAGING",
    radarCategory: 6,
    severity: "MEDIUM",
    targetBoundaries: ["node_server", "electron_main", "native_cli"],
    includeGlobs: ["packages/*/src/**/*.ts", "apps/*/src/**/*.ts"],
    excludeGlobs: ["**/*.test.*", "**/tests/**"],
    pattern: "readFileSync\\([^)]*\\.(wasm|tiktoken|tmj)\\b",
    ignoreBaselineFingerprints: true,
    remediationHint: "Ensure non-TS runtime assets (.wasm, .tiktoken, .tmj) are declared and copied by the build script.",
  },
  {
    id: "R7_SQL_CHECK_ENUM_CASE_DRIFT",
    radarCategory: 7,
    severity: "HIGH",
    targetBoundaries: ["sql_ddl", "node_server"],
    includeGlobs: ["schema/**/*.sql", "packages/*/src/**/*.ts"],
    excludeGlobs: ["**/*.test.*"],
    pattern: "CHECK\\s*\\([^)]+IN\\s*\\([^)]*['\"](GREEN|Green|HELD)['\"]",
    ignoreBaselineFingerprints: true,
    remediationHint: "Align closed vocabulary casing and allowed enum states with schema/*.sql and shared-contracts.",
  },
  {
    id: "R8_FAKE_RELATIVE_TS_E2E_IMPORT",
    radarCategory: 8,
    severity: "CRITICAL",
    targetBoundaries: ["e2e_gate"],
    includeGlobs: ["tests/e2e/**", "benchmarks/**", "e2e/**"],
    pattern: "from\\s+['\"]\\.\\.?/.*\\.ts['\"]",
    ignoreBaselineFingerprints: false,
    remediationHint:
      "E2E gates must import compiled workspace package entrypoints (@pkg/*) or real HTTP/CLI targets, never relative unmerged .ts files.",
  },
  {
    id: "R9_UNCONTROLLED_HOST_GIT_SPAWN",
    radarCategory: 9,
    severity: "HIGH",
    targetBoundaries: ["node_server", "electron_main", "native_cli"],
    includeGlobs: ["packages/*/src/**/*.ts", "apps/*/src/**/*.ts"],
    excludeGlobs: ["packages/git-engine/**", "packages/integrator/**", "packages/portability/**", "**/*.test.*"],
    pattern: "(spawnSync|execFileSync|spawn|execFile)\\s*\\(\\s*['\"]git['\"]",
    ignoreBaselineFingerprints: true,
    remediationHint: "Use the bundled resolved Git binary provided by the kernel git-engine instead of ambient PATH git.",
  },
  {
    id: "R9_PROHIBITED_TOKEN_OR_XOR_SECRET",
    radarCategory: 9,
    severity: "CRITICAL",
    targetBoundaries: ["node_server", "electron_main", "browser_renderer", "python_worker"],
    includeGlobs: ["packages/**", "apps/**", "src/**"],
    excludeGlobs: ["**/layer3-redflag-radar.ts", "**/tests/**"],
    pattern: `(${PROHIBITED_OAUTH_PREFIX}|\\^\\s*0x5a|127\\.0\\.0\\.1:9\\b|${NO_VERIFY_FLAG})`,
    ignoreBaselineFingerprints: false,
    remediationHint: "Reject prohibited OAuth client tokens, weak XOR obfuscation, dead localhost proxies, and hook-bypass flags.",
  },
  {
    id: "R10_TSCONFIG_EXCLUDE_E2E_HIDE",
    radarCategory: 10,
    severity: "MEDIUM",
    targetBoundaries: ["e2e_gate", "test_suite"],
    includeGlobs: ["**/tsconfig.json", "**/vitest.config.*"],
    pattern: "exclude[\"']?\\s*:\\s*\\[[^\\]]*tests/e2e",
    ignoreBaselineFingerprints: true,
    remediationHint: "Do not hide E2E or milestone gate files from TypeScript typechecking via tsconfig excludes.",
  },
  {
    id: "R11_RAW_TODO_FIXME_MARKER",
    radarCategory: 11,
    severity: "MEDIUM",
    targetBoundaries: ["node_server", "browser_renderer", "electron_main", "python_worker"],
    includeGlobs: ["packages/*/src/**", "apps/*/src/**", "src/**"],
    excludeGlobs: ["**/*.test.*", "**/tests/**"],
    pattern: "\\b(TO" + "DO|FIX" + "ME)\\b(?!\\(DEF-)",
    ignoreBaselineFingerprints: true,
    remediationHint: "Resolve unanchored placeholders or anchor them to a tracked DEF-xxx ticket.",
  },
  {
    id: "R12_DEAD_JSX_CONTROL_OR_SWALLOWED_CATCH",
    radarCategory: 12,
    severity: "HIGH",
    targetBoundaries: ["browser_renderer", "node_server"],
    includeGlobs: ["packages/*/src/**/*.{ts,tsx}", "apps/*/src/**/*.{ts,tsx}"],
    excludeGlobs: ["**/*.test.*", "**/tests/**"],
    pattern: "(onClick=\\{\\(\\)\\s*=>\\s*\\{\\s*\\}\\}|href=['\"]#['\"]|catch\\s*\\([^)]*\\)\\s*\\{\\s*\\})",
    ignoreBaselineFingerprints: true,
    remediationHint: "Wire real handlers or typed error propagation; never swallow catches silently or leave no-op buttons.",
  },
];

function globToRegExp(glob: string): RegExp {
  let out = "^";
  let i = 0;
  while (i < glob.length) {
    const ch = glob[i] ?? "";
    const next = glob[i + 1];
    if (ch === "*" && next === "*") {
      if (glob[i + 2] === "/") {
        out += "(?:.*/)?";
        i += 3;
      } else {
        out += ".*";
        i += 2;
      }
      continue;
    }
    if (ch === "*") {
      out += "[^/]*";
      i += 1;
      continue;
    }
    if (ch === "{") {
      const close = glob.indexOf("}", i);
      if (close > i) {
        const alts = glob.slice(i + 1, close).split(",").map((s) => s.replace(/[.+^$|()[\]\\]/g, "\\$&"));
        out += `(?:${alts.join("|")})`;
        i = close + 1;
        continue;
      }
    }
    if (".+^$|()[]\\".includes(ch)) {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
    i += 1;
  }
  out += "$";
  return new RegExp(out);
}

function matchesAnyGlob(relPath: string, globs: readonly string[]): boolean {
  const norm = relPath.replace(/\\/g, "/");
  return globs.some((g) => globToRegExp(g).test(norm));
}

export function inferBoundaryKind(relPath: string): RuntimeBoundaryKind {
  const norm = relPath.replace(/\\/g, "/").toLowerCase();
  if (norm.startsWith("apps/renderer/") || norm.startsWith("apps/web/") || norm.startsWith("src/client/")) {
    return "browser_renderer";
  }
  if (norm.includes("preload")) return "electron_preload";
  if (norm.startsWith("apps/desktop/")) return "electron_main";
  if (norm.startsWith("tests/e2e/") || norm.startsWith("e2e/") || norm.startsWith("benchmarks/")) {
    return "e2e_gate";
  }
  if (norm.includes("/tests/") || /\.test\.|\.spec\./.test(norm)) return "test_suite";
  if (norm.endsWith(".sql") || norm.endsWith(".prisma")) return "sql_ddl";
  if (norm.endsWith(".py")) return "python_worker";
  return "node_server";
}

export function computeRadarFingerprint(ruleId: string, relPath: string, snippet: string): string {
  const normalized = `${ruleId}::${relPath.replace(/\\/g, "/")}::${snippet.trim()}`;
  return createHash("sha256").update(normalized, "utf8").digest("hex");
}

export interface RadarScanFileInput {
  readonly relPath: string;
  readonly content: string;
  readonly boundary?: RuntimeBoundaryKind;
  readonly isActiveBranchFile?: boolean;
}

export class ConfigurableRedFlagRadar {
  private readonly rules: readonly RadarRuleDefinition[];

  constructor(rules: readonly RadarRuleDefinition[] = BUILTIN_RADAR_RULE_PACK) {
    this.rules = rules;
  }

  scanFiles(
    files: readonly RadarScanFileInput[],
    baselineDebt?: BaselineDebtManifest,
  ): readonly RadarHit[] {
    const hits: RadarHit[] = [];

    for (const file of files) {
      const boundary = file.boundary ?? inferBoundaryKind(file.relPath);
      const lines = file.content.split(/\r?\n/);

      for (const rule of this.rules) {
        if (!rule.targetBoundaries.includes(boundary)) continue;
        if (!matchesAnyGlob(file.relPath, rule.includeGlobs)) continue;
        if (rule.excludeGlobs && matchesAnyGlob(file.relPath, rule.excludeGlobs)) continue;

        const re = new RegExp(rule.pattern, rule.flags ?? "");
        for (let idx = 0; idx < lines.length; idx += 1) {
          const lineText = lines[idx] ?? "";
          if (!re.test(lineText)) continue;

          const snippet = lineText.trim().slice(0, 200);
          const fp = computeRadarFingerprint(rule.id, file.relPath, snippet);
          const isBaseline =
            rule.ignoreBaselineFingerprints &&
            !file.isActiveBranchFile &&
            (baselineDebt?.fingerprints.has(fp) ?? false);

          hits.push({
            ruleId: rule.id,
            radarCategory: rule.radarCategory,
            severity: rule.severity,
            boundary,
            file: file.relPath,
            line: idx + 1,
            snippet,
            fingerprint: fp,
            classification: isBaseline ? "baseline_debt" : "new_defect",
            remediationHint: rule.remediationHint,
          });
        }
      }
    }

    return hits;
  }
}
