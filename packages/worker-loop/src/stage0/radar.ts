import { createHash } from "node:crypto";

/**
 * Stage 0, reform 4 (Layer 3): zero-token red-flag radar. The same rule pack runs inside a
 * worker's own completion gate (single-branch mode) and in the integrator's Tier-0 pre-step.
 * Rules are plain regular expressions over changed files; no model is involved.
 */
export type RadarSeverity = "CRITICAL" | "HIGH" | "MEDIUM";

/** The 12 defect classes of the post-task audit taxonomy, by number. */
export type RadarCategory = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12;

export interface RadarRule {
  readonly id: string;
  readonly radarCategory: RadarCategory;
  readonly severity: RadarSeverity;
  readonly includeGlobs: readonly string[];
  readonly excludeGlobs?: readonly string[];
  /** Source of a JavaScript regular expression, matched line by line. */
  readonly pattern: string;
  /** When true, a hit whose fingerprint is in the baseline is pre-existing debt and is skipped. */
  readonly ignoreBaselineFingerprints: boolean;
  readonly remediationHint: string;
}

export interface RadarFile {
  readonly path: string;
  readonly text: string;
}

export interface RadarHit {
  readonly ruleId: string;
  readonly radarCategory: RadarCategory;
  readonly severity: RadarSeverity;
  readonly path: string;
  readonly line: number;
  readonly excerpt: string;
  readonly fingerprint: string;
  readonly remediationHint: string;
}

export interface RadarScanOptions {
  readonly rules?: readonly RadarRule[];
  /** Fingerprints of hits that already existed before the task (pre-existing debt). */
  readonly baselineFingerprints?: ReadonlySet<string>;
}

const PROD_EXCLUDES = ["**/*.test.*", "**/*.spec.*", "**/tests/**", "**/test/**", "**/__tests__/**", "**/spikes/**", "**/fixtures/**"];

// Needles are assembled so this file never contains the literal strings it hunts for.
const OAT_TOKEN = ["sk-ant", "-oat"].join("");
const XOR_KEY = ["\\^\\s*0x", "5a"].join("");
const DEAD_PROXY = ["127\\.0\\.0\\.1", ":9\\b"].join("");
const HOOK_BYPASS = ["--no", "-verify"].join("");

export const BUILTIN_RADAR_RULE_PACK: readonly RadarRule[] = [
  {
    id: "R1_EMPTY_IDENTITY_BARREL",
    radarCategory: 1,
    severity: "HIGH",
    includeGlobs: ["packages/*/src/index.ts", "apps/*/src/index.ts", "src/index.ts"],
    pattern: "export\\s+(?:const|function)\\s+packageIdentity\\b",
    ignoreBaselineFingerprints: true,
    remediationHint: "Replace the placeholder packageIdentity barrel with real re-exports, or declare them in a .harness/exports sidecar.",
  },
  {
    id: "R2_SHADOW_INMEMORY_FACTORY_DEFAULT",
    radarCategory: 2,
    severity: "CRITICAL",
    includeGlobs: ["packages/*/src/**/*.{ts,tsx,js,mjs}", "apps/*/src/**/*.{ts,tsx,js,mjs}", "src/**/*.{ts,tsx,js,mjs,py}"],
    excludeGlobs: PROD_EXCLUDES,
    pattern: "new\\s+(?:InMemory|Local|Fake|Mock|Stub|Noop)[A-Z][A-Za-z0-9_]*\\s*\\(",
    ignoreBaselineFingerprints: true,
    remediationHint: "Inject the real port from the factory; never default production paths to InMemory*/Local*/Fake* stand-ins.",
  },
  {
    id: "R3_ROGUE_SQLITE_DRIVER_OUTSIDE_DB",
    radarCategory: 3,
    severity: "CRITICAL",
    includeGlobs: ["packages/*/src/**/*.{ts,js,mjs}", "apps/*/src/**/*.{ts,js,mjs}", "src/**/*.{ts,js,mjs,py}"],
    excludeGlobs: ["packages/db/**", "**/db/**", "**/migrations/**", ...PROD_EXCLUDES],
    pattern: "(?:new\\s+DatabaseSync\\s*\\(|new\\s+sqlite3\\.Database\\s*\\(|sqlite3\\.connect\\(|new\\s+Database\\s*\\(\\s*['\"][^'\"]*\\.(?:db|sqlite3?)['\"]|CREATE\\s+TABLE\\s+IF\\s+NOT\\s+EXISTS)",
    ignoreBaselineFingerprints: true,
    remediationHint: "Route persistence through the project's single database module and its migration runner.",
  },
  {
    id: "R4_NODE_BUILTIN_IN_BROWSER_RENDERER",
    radarCategory: 4,
    severity: "CRITICAL",
    includeGlobs: ["apps/renderer/src/**", "apps/web/src/**", "src/client/**", "src/renderer/**", "src/components/**", "src/pages/**", "src/app/**/*.tsx"],
    pattern: "(?:from\\s+['\"]|require\\(\\s*['\"]|import\\(\\s*['\"])node:(?:sqlite|fs|path|crypto|url|child_process|net|os|worker_threads)['\"]",
    ignoreBaselineFingerprints: false,
    remediationHint: "Remove Node built-ins from browser/renderer code; reach privileged work through IPC or an API.",
  },
  {
    id: "R8_FAKE_RELATIVE_TS_E2E_IMPORT",
    radarCategory: 8,
    severity: "CRITICAL",
    includeGlobs: ["tests/e2e/**", "e2e/**", "benchmarks/**"],
    pattern: "from\\s+['\"]\\.\\.?/[^'\"]*\\.tsx?['\"]",
    ignoreBaselineFingerprints: false,
    remediationHint: "End-to-end gates import built package entry points or real HTTP/CLI targets, never relative unmerged .ts files.",
  },
  {
    id: "R9_UNCONTROLLED_HOST_GIT_SPAWN",
    radarCategory: 9,
    severity: "HIGH",
    includeGlobs: ["packages/*/src/**/*.{ts,js,mjs}", "apps/*/src/**/*.{ts,js,mjs}"],
    excludeGlobs: ["packages/git-engine/**", ...PROD_EXCLUDES],
    pattern: "(?:spawnSync|execFileSync|execSync|spawn|execFile)\\s*\\(\\s*['\"]git['\"]",
    ignoreBaselineFingerprints: true,
    remediationHint: "Use the resolved git binary from the git engine instead of ambient PATH git.",
  },
  {
    id: "R9_PROHIBITED_TOKEN_OR_XOR_SECRET",
    radarCategory: 9,
    severity: "CRITICAL",
    includeGlobs: ["packages/**", "apps/**", "src/**", "lib/**", "server/**"],
    pattern: `(?:${OAT_TOKEN}[0-9a-zA-Z_-]*|${XOR_KEY}|${DEAD_PROXY}|${HOOK_BYPASS})`,
    ignoreBaselineFingerprints: false,
    remediationHint: "Reject prohibited OAuth client tokens, XOR obfuscation, dead localhost proxies and hook-bypass flags.",
  },
  {
    id: "R12_DEAD_JSX_CONTROL_OR_SWALLOWED_CATCH",
    radarCategory: 12,
    severity: "HIGH",
    includeGlobs: ["packages/*/src/**/*.{ts,tsx}", "apps/*/src/**/*.{ts,tsx}", "src/**/*.{ts,tsx,js,jsx}"],
    excludeGlobs: PROD_EXCLUDES,
    pattern: "(?:onClick=\\{\\(\\)\\s*=>\\s*\\{\\s*\\}\\}|href=['\"]#['\"]|catch\\s*(?:\\([^)]*\\))?\\s*\\{\\s*\\})",
    ignoreBaselineFingerprints: true,
    remediationHint: "Wire a real handler or propagate a typed error; never leave a no-op control or swallow an exception.",
  },
];

/** Scans the given files with the rule pack. Results are sorted by path, line and rule id. */
export function scanRedFlagRadar(files: readonly RadarFile[], options: RadarScanOptions = {}): RadarHit[] {
  const rules = options.rules ?? BUILTIN_RADAR_RULE_PACK;
  const compiled = rules.map((rule) => ({
    rule,
    regex: new RegExp(rule.pattern),
    include: rule.includeGlobs.map(stage0GlobToRegExp),
    exclude: (rule.excludeGlobs ?? []).map(stage0GlobToRegExp),
  }));
  const hits: RadarHit[] = [];
  for (const file of files) {
    const rel = file.path.replaceAll("\\", "/");
    const active = compiled.filter(
      (entry) => entry.include.some((glob) => glob.test(rel)) && !entry.exclude.some((glob) => glob.test(rel)),
    );
    if (active.length === 0) continue;
    const lines = file.text.split(/\r?\n/);
    for (const [index, line] of lines.entries()) {
      for (const entry of active) {
        if (!entry.regex.test(line)) continue;
        const excerpt = line.trim().slice(0, 200);
        const fingerprint = radarFingerprint(entry.rule.id, rel, excerpt);
        if (entry.rule.ignoreBaselineFingerprints && options.baselineFingerprints?.has(fingerprint)) continue;
        hits.push({
          ruleId: entry.rule.id,
          radarCategory: entry.rule.radarCategory,
          severity: entry.rule.severity,
          path: rel,
          line: index + 1,
          excerpt,
          fingerprint,
          remediationHint: entry.rule.remediationHint,
        });
      }
    }
  }
  return hits.sort(
    (left, right) => left.path.localeCompare(right.path) || left.line - right.line || left.ruleId.localeCompare(right.ruleId),
  );
}

/**
 * Line-number independent fingerprint, so moving pre-existing debt up or down a file does not
 * turn it into a new hit.
 */
export function radarFingerprint(ruleId: string, filePath: string, excerpt: string): string {
  return createHash("sha256").update(`${ruleId}\u0000${filePath}\u0000${excerpt.trim()}`).digest("hex").slice(0, 24);
}

/** `**` crosses directories, `*` stays inside one segment, `{a,b}` is alternation. */
export function stage0GlobToRegExp(glob: string): RegExp {
  let out = "";
  let index = 0;
  let depth = 0;
  while (index < glob.length) {
    const char = glob[index] ?? "";
    if (char === "*") {
      if (glob[index + 1] === "*") {
        const slash = glob[index + 2] === "/";
        out += slash ? "(?:.*/)?" : ".*";
        index += slash ? 3 : 2;
        continue;
      }
      out += "[^/]*";
    } else if (char === "?") {
      out += "[^/]";
    } else if (char === "{") {
      out += "(?:";
      depth += 1;
    } else if (char === "}" && depth > 0) {
      out += ")";
      depth -= 1;
    } else if (char === "," && depth > 0) {
      out += "|";
    } else {
      out += char.replace(/[.+^$()|[\]\\]/g, "\\$&");
    }
    index += 1;
  }
  return new RegExp(`^${out}$`);
}
