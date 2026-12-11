// covers: AREA-CONTRACTS — vocabularies: closed sets, currency, runtime, scope predicates, SQL parity
import { describe, expect, it } from "vitest";
import { CHANGE_CLASSES, CRITERION_STATUSES, ClosedVocabularyError, CriterionStatusSchema, CurrencyCodeSchema, EDGE_TYPES, EFFECT_STATES, FEATURE_STATES, HOLD_REASONS, INBOX_KINDS, IntegerUnitError, MODEL_LEVELS, NAME_KINDS, NODE_KINDS, PERCENT_TO_PPM_FACTOR, PRIORITY_CLASSES, PROJECT_STAGES, PROJECT_STATES, RETENTION_CLASSES, RUNTIME_COST_CLASSES, RUNTIME_MODES, SANDBOX_TIERS, SETTLED_BASES, ScopePredicateSchema, SettledBasisSchema, TASK_STATES, TOUCHES_TAGS, TOUCHES_TAG_GROUPS, TaskStateSchema, TouchesTagSchema, USD_MICRO_SCALE, WINDOW_SHARE_PPM_SCALE, assertNever, evaluateTouchesScope, isChangeClass, isCriterionStatus, isCurrencyCode, isEdgeType, isEffectState, isFeatureState, isHoldReason, isInboxKind, isModelLevel, isNameKind, isNodeKind, isPriorityClass, isProjectStage, isProjectState, isRetentionClass, isRuntimeCostClass, isRuntimeMode, isSandboxTier, isSettledBasis, isTaskState, isTouchesTag, matchesScopePredicate, microUnitsToUsdDisplay, percentToPpm, ppmToPercentDisplay, type ScopePredicate, type TouchesTag, usdToMicroUnits, vocabularyCounts, vocabularyInvariantsSatisfied } from "../../src/vocabularies/index.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as fc from "fast-check";
import { CREW_PRESETS, CrewPresetSchema, DECISION_BASES, GOVERNOR_PRESSURES, GovernorPressureSchema, NODE_STATUSES, NodeStatusSchema, PRESSURE_LEVELS, PROJECT_KINDS, PacketSecurityRedactor, PressureLevelSchema, ProjectKindSchema, SecretRedactor, TASK_HOLD_REASONS, TaskHoldReasonSchema, UI_PROJECT_KINDS, WORKER_TIERS, WorkerTierSchema, canonicalAssetAbsolute, isCrewPreset, isDecisionBasis, isGovernorPressure, isNodeStatus, isPressureLevel, isProjectKind, isTaskHoldReason, isUiProjectKind, isWorkerTier, normalizeCrewPreset, normalizeGovernorPressure, normalizeProjectKind, normalizeWorkerTier } from "../../src/index.js";
import { ZodError } from "zod";

describe("basis-status", () => {
describe("basis and status vocabularies", () => {
  it("keeps bases and statuses disjoint at runtime", () => {
    for (const basis of SETTLED_BASES) {
      expect(isSettledBasis(basis)).toBe(true);
      expect(SettledBasisSchema.safeParse(basis).success).toBe(true);
      expect(isCriterionStatus(basis)).toBe(false);
      expect(CriterionStatusSchema.safeParse(basis).success).toBe(false);
    }
    for (const status of CRITERION_STATUSES) {
      expect(isCriterionStatus(status)).toBe(true);
      expect(CriterionStatusSchema.safeParse(status).success).toBe(true);
      expect(isSettledBasis(status)).toBe(false);
      expect(SettledBasisSchema.safeParse(status).success).toBe(false);
    }
    expect(
      SETTLED_BASES.filter((basis) => (CRITERION_STATUSES as readonly string[]).includes(basis)),
    ).toEqual([]);
  });

  it("rejects legacy basis wording and status strings used as bases", () => {
    for (const legacy of ["chosen under delegation", "asked", "open"]) {
      expect(isSettledBasis(legacy)).toBe(false);
      expect(SettledBasisSchema.safeParse(legacy).success).toBe(false);
    }
    expect(isSettledBasis("EXPLICIT")).toBe(false);
    expect(isCriterionStatus("ASKED")).toBe(false);
    expect(isCriterionStatus("asked")).toBe(true);
    expect(isCriterionStatus("open")).toBe(true);
    expect(isSettledBasis("delegated")).toBe(true);
  });

  it("does not model HELD as a task state", () => {
    expect(TASK_STATES.map((row) => row.state)).not.toContain("HELD");
    expect(isTaskState("HELD")).toBe(false);
    expect(isTaskState("held")).toBe(false);
    expect(TaskStateSchema.safeParse("HELD").success).toBe(false);
    expect(TaskStateSchema.safeParse("DRAFTED").success).toBe(true);
    expect(HOLD_REASONS).not.toContain("HELD");
    expect(isHoldReason("HELD")).toBe(false);
    expect(isHoldReason("user_pause")).toBe(true);
    expect(isTaskState("user_pause")).toBe(false);
  });
});
});

describe("closed-sets", () => {
const SOURCE_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../src/vocabularies",
);

function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...sourceFiles(full));
    else if (entry.isFile() && entry.name.endsWith(".ts")) files.push(full);
  }
  return files;
}

function invertCase(value: string): string {
  return value === value.toUpperCase() ? value.toLowerCase() : value.toUpperCase();
}

describe("closed lookup sets", () => {
  it("keeps the compile-time vocabulary counts", () => {
    expect(vocabularyInvariantsSatisfied).toBe(true);
    expect(vocabularyCounts).toEqual({
      nodeKinds: 17,
      edgeTypes: 14,
      taskStates: 15,
      featureStates: 13,
      projectStates: 10,
      changeClasses: 6,
      holdReasons: 5,
      inboxKinds: 6,
      effectStates: 6,
      retentionClasses: 4,
      priorityClasses: 4,
      settledBases: 6,
      criterionStatuses: 8,
      touchesTags: 28,
      touchesGroups: 7,
      nameKinds: 17,
      projectStages: 3,
      modelLevels: 4,
      sandboxTiers: 5,
      runtimeModes: 3,
      runtimeCostClasses: 2,
    });
  });

  it("uses exact casing for states, kinds, bases, and tags", () => {
    const upper = [
      ...TASK_STATES.map((row) => row.state),
      ...FEATURE_STATES.map((row) => row.state),
      ...PROJECT_STATES,
    ];
    const lower = [
      ...NODE_KINDS.map((row) => row.kind),
      ...EDGE_TYPES.map((row) => row.type),
      ...CHANGE_CLASSES,
      ...HOLD_REASONS,
      ...INBOX_KINDS,
      ...EFFECT_STATES,
      ...RETENTION_CLASSES,
      ...PRIORITY_CLASSES,
      ...SETTLED_BASES,
      ...TOUCHES_TAGS,
      ...NAME_KINDS,
      ...PROJECT_STAGES,
      ...RUNTIME_MODES,
      ...RUNTIME_COST_CLASSES,
    ];
    for (const value of upper) {
      expect(value).toMatch(/^[A-Z][A-Z0-9_]*$/u);
      expect(
        isTaskState(invertCase(value)) ||
          isFeatureState(invertCase(value)) ||
          isProjectState(invertCase(value)),
      ).toBe(false);
    }
    for (const value of lower) {
      expect(value).toMatch(/^[a-z][a-z0-9_]*$/u);
      const flipped = invertCase(value);
      expect(isNodeKind(flipped)).toBe(false);
      expect(isEdgeType(flipped)).toBe(false);
      expect(isChangeClass(flipped)).toBe(false);
      expect(isHoldReason(flipped)).toBe(false);
      expect(isInboxKind(flipped)).toBe(false);
      expect(isEffectState(flipped)).toBe(false);
      expect(isRetentionClass(flipped)).toBe(false);
      expect(isPriorityClass(flipped)).toBe(false);
      expect(isNameKind(flipped)).toBe(false);
      expect(isProjectStage(flipped)).toBe(false);
      expect(isRuntimeMode(flipped)).toBe(false);
      expect(isRuntimeCostClass(flipped)).toBe(false);
    }
    expect(isTaskState("Ready")).toBe(false);
    expect(isTaskState("READY")).toBe(true);
    expect(MODEL_LEVELS).toEqual(["Junior", "Mid", "Senior", "Manager"]);
    expect(isModelLevel("junior")).toBe(false);
    expect(isModelLevel("Junior")).toBe(true);
    expect(SANDBOX_TIERS).toEqual(["A", "B", "C", "D", "E"]);
    expect(isSandboxTier("a")).toBe(false);
    expect(isSandboxTier("A")).toBe(true);
    expect(NAME_KINDS).toEqual([
      "http_route",
      "page_route",
      "db_table",
      "db_column",
      "db_index",
      "db_constraint",
      "env_var",
      "storage_key",
      "cookie_name",
      "cache_prefix",
      "event",
      "queue",
      "job",
      "permission",
      "feature_flag",
      "i18n_namespace",
      "cli_command",
    ]);
    expect(isNameKind("http-route")).toBe(false);
    expect(PROJECT_STAGES).toEqual(["prototype", "mvp", "production"]);
    expect(RUNTIME_MODES).toEqual(["wrapped", "stripped", "own_loop"]);
    expect(RUNTIME_COST_CLASSES).toEqual(["light", "session_process"]);
  });

  it("throws from assertNever for a value that escaped the type system", () => {
    expect(() => assertNever("HELD" as never)).toThrow(/HELD/u);
  });

  it("imports neither db, kernel, nor apps", () => {
    const files = sourceFiles(SOURCE_DIR);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const text = fs.readFileSync(file, "utf8");
      for (const specifier of text.matchAll(/from\s+["']([^"']+)["']/g)) {
        const source = specifier[1] ?? "";
        expect(source).not.toMatch(/(?:^|\/)(?:db|kernel|apps)(?:\/|$)/u);
        expect(source).not.toMatch(/@ef-harness\/(?:db|kernel)/u);
        expect(source).not.toBe("node:sqlite");
      }
    }
  });
});
});

describe("currency", () => {
function rejection(run: () => void): IntegerUnitError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(IntegerUnitError);
    if (error instanceof IntegerUnitError) return error;
  }
  throw new Error("expected IntegerUnitError");
}

describe("integer currency and ppm converters", () => {
  it("uses one million units for micro-USD and a full window share", () => {
    expect(USD_MICRO_SCALE).toBe(1_000_000);
    expect(WINDOW_SHARE_PPM_SCALE).toBe(1_000_000);
    expect(100 * PERCENT_TO_PPM_FACTOR).toBe(WINDOW_SHARE_PPM_SCALE);
    expect(isCurrencyCode("usd")).toBe(true);
    expect(isCurrencyCode("slots:local")).toBe(true);
    expect(isCurrencyCode("allowance:chatgpt-personal")).toBe(true);
    expect(CurrencyCodeSchema.safeParse("allowance:openrouter-key-1").success).toBe(true);
    expect(isCurrencyCode("allowance:")).toBe(false);
    expect(isCurrencyCode("eur")).toBe(false);
  });

  it("parses the decimal edge cases without binary floating point", () => {
    expect(usdToMicroUnits("0.1")).toBe(100_000);
    expect(usdToMicroUnits("$10.00")).toBe(10_000_000);
    expect(usdToMicroUnits("0.10") + usdToMicroUnits("0.10") + usdToMicroUnits("0.10")).toBe(
      300_000,
    );
    expect(usdToMicroUnits("0.1") + usdToMicroUnits("0.2")).toBe(300_000);
    expect(usdToMicroUnits("0.3")).toBe(300_000);
    expect(usdToMicroUnits("1e-6")).toBe(1);
    expect(usdToMicroUnits("1e1")).toBe(10_000_000);
    expect(usdToMicroUnits("9007199254.740991")).toBe(Number.MAX_SAFE_INTEGER);

    const subMicro = rejection(() => usdToMicroUnits("0.0000009"));
    expect(subMicro.code).toBe("sub_unit");
    expect(subMicro.message).toContain("sub-micro precision overflow");

    const scientific = rejection(() => usdToMicroUnits("1e-7"));
    expect(scientific.code).toBe("sub_unit");
    expect(scientific.message).toContain("sub-micro precision overflow");

    const negative = rejection(() => usdToMicroUnits("-5"));
    expect(negative.code).toBe("negative");
    expect(rejection(() => usdToMicroUnits("-0")).code).toBe("negative");
    expect(rejection(() => usdToMicroUnits("-0.00")).code).toBe("negative");
    expect(rejection(() => usdToMicroUnits("9007199254.740992")).code).toBe("overflow");
    expect(rejection(() => usdToMicroUnits("1e20")).code).toBe("overflow");
    expect(rejection(() => usdToMicroUnits("not-a-number")).code).toBe("invalid_format");
    expect(rejection(() => usdToMicroUnits("1_000")).code).toBe("invalid_format");
  });

  it("converts percent strings to window-share ppm exactly", () => {
    expect(percentToPpm("100")).toBe(1_000_000);
    expect(percentToPpm("1")).toBe(10_000);
    expect(percentToPpm("0.0001")).toBe(1);
    expect(percentToPpm("0.1") + percentToPpm("0.2")).toBe(percentToPpm("0.3"));
    expect(percentToPpm("0.10") + percentToPpm("0.10") + percentToPpm("0.10")).toBe(3_000);
    expect(percentToPpm("1e-4")).toBe(1);
    expect(ppmToPercentDisplay(1)).toBe("0.0001");
    expect(ppmToPercentDisplay(10_000)).toBe("1");
    expect(ppmToPercentDisplay(1_000_000)).toBe("100");
    expect(rejection(() => percentToPpm("0.00001")).code).toBe("sub_unit");
    expect(rejection(() => percentToPpm("1e-5")).message).toContain("sub-ppm precision overflow");
    expect(rejection(() => percentToPpm("-5")).code).toBe("negative");
    expect(rejection(() => percentToPpm("$10")).code).toBe("invalid_format");
  });

  it("round-trips micro-USD and ppm through exact integer arithmetic", () => {
    expect(microUnitsToUsdDisplay(300_000)).toBe("0.3");
    expect(usdToMicroUnits(microUnitsToUsdDisplay(300_000))).toBe(300_000);
    expect(microUnitsToUsdDisplay(1)).toBe("0.000001");
    expect(microUnitsToUsdDisplay(0)).toBe("0");
    expect(rejection(() => microUnitsToUsdDisplay(1.5)).code).toBe("invalid_format");
    expect(rejection(() => microUnitsToUsdDisplay(-1)).code).toBe("negative");
    expect(rejection(() => ppmToPercentDisplay(Number.NaN)).code).toBe("invalid_format");

    for (let micro = 0; micro <= 2_000; micro += 1) {
      expect(usdToMicroUnits(microUnitsToUsdDisplay(micro))).toBe(micro);
    }

    fc.assert(
      fc.property(fc.integer({ min: 0, max: 1_000_000_000_000 }), (micro) => {
        expect(usdToMicroUnits(microUnitsToUsdDisplay(micro))).toBe(micro);
        expect(microUnitsToUsdDisplay(micro)).not.toMatch(/e/iu);
      }),
      { numRuns: 200 },
    );
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 100_000_000 }), (ppm) => {
        expect(percentToPpm(ppmToPercentDisplay(ppm))).toBe(ppm);
      }),
      { numRuns: 200 },
    );
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1_000_000 }),
        fc.integer({ min: 0, max: 999_999 }),
        (dollars, micros) => {
          const text = `${dollars}.${micros.toString().padStart(6, "0")}`;
          expect(usdToMicroUnits(text)).toBe(dollars * USD_MICRO_SCALE + micros);
        },
      ),
      { numRuns: 200 },
    );
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 5_000_000 }),
        fc.integer({ min: 0, max: 5_000_000 }),
        fc.integer({ min: 0, max: 5_000_000 }),
        (first, second, third) => {
          const sum =
            usdToMicroUnits(microUnitsToUsdDisplay(first)) +
            usdToMicroUnits(microUnitsToUsdDisplay(second)) +
            usdToMicroUnits(microUnitsToUsdDisplay(third));
          expect(sum).toBe(first + second + third);
        },
      ),
      { numRuns: 100 },
    );
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 999_999 }),
        fc.integer({ min: 1, max: 9 }),
        (micros, extra) => {
          const text = `0.${micros.toString().padStart(6, "0")}${extra}`;
          expect(rejection(() => usdToMicroUnits(text)).code).toBe("sub_unit");
        },
      ),
      { numRuns: 50 },
    );
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 1_000_000 }), (whole) => {
        expect(rejection(() => usdToMicroUnits(`-${whole}.01`)).code).toBe("negative");
        expect(rejection(() => percentToPpm(`-${whole}`)).code).toBe("negative");
      }),
      { numRuns: 50 },
    );
  });
});
});

describe("runtime", () => {
describe("frozen C04 closed vocabularies", () => {
  it("aliases DECISION_BASES to canonical SETTLED_BASES and matches node_statuses in state.sql", () => {
    expect(DECISION_BASES).toEqual(SETTLED_BASES);
    expect(isDecisionBasis("explicit")).toBe(true);
    expect(isDecisionBasis("confirmed")).toBe(false);
    expect(isDecisionBasis("inferred_highentropy")).toBe(false);

    const stateSql = fs.readFileSync(canonicalAssetAbsolute("stateSql"), "utf8");
    const match = /CREATE TABLE nodes[\s\S]*?status\s+TEXT NOT NULL DEFAULT 'active' CHECK \(status IN \(([^)]*)\)\)/.exec(
      stateSql,
    );
    const sqlStatuses = [...(match?.[1] ?? "").matchAll(/'([^']*)'/g)].map((hit) => hit[1]);
    expect(sqlStatuses).toEqual([...NODE_STATUSES]);
    expect(isNodeStatus("active")).toBe(true);
    expect(NodeStatusSchema.safeParse("retired").success).toBe(true);
  });

  it("extends HOLD_REASONS into TASK_HOLD_REASONS with editor_overlap only", () => {
    for (const reason of HOLD_REASONS) {
      expect(isTaskHoldReason(reason)).toBe(true);
    }
    expect(TASK_HOLD_REASONS).toEqual([
      "user_pause",
      "requirement_change",
      "budget",
      "ccr",
      "governor",
      "editor_overlap",
    ]);
    expect(isTaskHoldReason("editor_overlap")).toBe(true);
    expect(TaskHoldReasonSchema.safeParse("editor_overlap").success).toBe(true);
    for (const invalid of ["user_paused", "revision_in_flight", "waiting_on_human_step"]) {
      expect(isTaskHoldReason(invalid)).toBe(false);
      expect(TaskHoldReasonSchema.safeParse(invalid).success).toBe(false);
    }
  });

  it("freezes strict uppercase governor pressure levels", () => {
    expect(PRESSURE_LEVELS).toEqual(["GREEN", "YELLOW", "ORANGE", "RED"]);
    expect(GOVERNOR_PRESSURES).toEqual(PRESSURE_LEVELS);
    for (const level of PRESSURE_LEVELS) {
      expect(isPressureLevel(level)).toBe(true);
      expect(isGovernorPressure(level)).toBe(true);
      expect(PressureLevelSchema.safeParse(level).success).toBe(true);
      expect(GovernorPressureSchema.safeParse(level).success).toBe(true);
      expect(isPressureLevel(level.toLowerCase())).toBe(false);
      expect(isPressureLevel(`${level[0]}${level.slice(1).toLowerCase()}`)).toBe(false);
      expect(normalizeGovernorPressure(level)).toBe(level);
      expect(normalizeGovernorPressure(level.toLowerCase())).toBe(level);
      expect(normalizeGovernorPressure(`${level[0]}${level.slice(1).toLowerCase()}`)).toBe(level);
    }
    expect(normalizeGovernorPressure("crimson")).toBeUndefined();
  });

  it("freezes PROJECT_KINDS, UI classification, and legacy aliases", () => {
    expect(PROJECT_KINDS).toEqual([
      "web_saas",
      "web_static",
      "api_service",
      "cli_tool",
      "desktop_electron",
      "mobile_web",
    ]);
    for (const kind of PROJECT_KINDS) {
      expect(isProjectKind(kind)).toBe(true);
      expect(ProjectKindSchema.safeParse(kind).success).toBe(true);
      expect(isUiProjectKind(kind)).toBe((UI_PROJECT_KINDS as readonly string[]).includes(kind));
    }
    expect(isUiProjectKind("web_saas")).toBe(true);
    expect(isUiProjectKind("web_static")).toBe(true);
    expect(isUiProjectKind("desktop_electron")).toBe(true);
    expect(isUiProjectKind("mobile_web")).toBe(true);
    expect(isUiProjectKind("cli_tool")).toBe(false);
    expect(isUiProjectKind("api_service")).toBe(false);

    expect(normalizeProjectKind("web")).toBe("web_saas");
    expect(normalizeProjectKind("ui")).toBe("web_saas");
    expect(normalizeProjectKind("web_fullstack")).toBe("web_saas");
    expect(normalizeProjectKind("headless_cli")).toBe("cli_tool");
    expect(normalizeProjectKind("cli")).toBe("cli_tool");
    expect(normalizeProjectKind("api")).toBe("api_service");
    expect(normalizeProjectKind("backend_api")).toBe("api_service");
    expect(normalizeProjectKind("openapi")).toBe("api_service");
    expect(normalizeProjectKind("headless")).toBe("api_service");
    expect(normalizeProjectKind("unknown_kind")).toBeUndefined();
  });

  it("freezes WORKER_TIERS, CREW_PRESETS, TOUCHES_TAGS, and PacketSecurityRedactor", () => {
    expect(TOUCHES_TAGS).toHaveLength(28);
    expect(MODEL_LEVELS).toEqual(["Junior", "Mid", "Senior", "Manager"]);
    expect(WORKER_TIERS).toEqual(["Junior", "Mid", "Senior", "Principal"]);
    for (const tier of WORKER_TIERS) {
      expect(isWorkerTier(tier)).toBe(true);
      expect(WorkerTierSchema.safeParse(tier).success).toBe(true);
    }
    expect(normalizeWorkerTier("junior")).toBe("Junior");
    expect(normalizeWorkerTier("principal")).toBe("Principal");
    expect(normalizeWorkerTier("manager")).toBe("Principal");

    expect(CREW_PRESETS).toEqual(["Fastest", "Balanced", "Cheapest"]);
    for (const preset of CREW_PRESETS) {
      expect(isCrewPreset(preset)).toBe(true);
      expect(CrewPresetSchema.safeParse(preset).success).toBe(true);
    }
    expect(normalizeCrewPreset("fastest")).toBe("Fastest");
    expect(normalizeCrewPreset("balanced")).toBe("Balanced");
    expect(normalizeCrewPreset("cheapest")).toBe("Cheapest");
    expect(normalizeCrewPreset("budget")).toBe("Cheapest");
    expect(normalizeCrewPreset("thorough")).toBe("Fastest");

    expect(PacketSecurityRedactor).toBe(SecretRedactor);
  });
});
});

describe("scope", () => {
const CROSS_CUTTING_RULES: readonly {
  id: string;
  predicate: ScopePredicate;
}[] = [
  { id: "X-01", predicate: { all: ["route", "authz"] } },
  { id: "X-02", predicate: { any: ["form_input", "inbound_webhook", "external_api"] } },
  { id: "X-03", predicate: { any: ["scheduling", "time_display"] } },
  { id: "X-04", predicate: { any: ["money"] } },
  { id: "X-05", predicate: { any: ["credentials", "config_env", "logging"] } },
  { id: "X-06", predicate: { any: ["destructive_write"] } },
  { id: "X-07", predicate: { all: ["personal_data", "logging"] } },
  { id: "X-08", predicate: { any: ["file_upload"] } },
  { id: "X-09", predicate: { any: ["inbound_webhook"] } },
  { id: "X-10", predicate: { any: ["external_api", "outbound_message"] } },
  { id: "X-11", predicate: { any: ["route", "interactive_ui"] } },
  { id: "X-12", predicate: { any: ["background_job"] } },
  { id: "X-13", predicate: { any: ["interactive_ui"] } },
  { id: "X-14", predicate: { any: ["authn", "rate_limited"] } },
];

function accepts(predicate: ScopePredicate): TouchesTag[][] {
  if (predicate.all && predicate.any === undefined) {
    const all = [...predicate.all];
    return [all, [...all, "search"]];
  }
  if (predicate.any && predicate.all === undefined) {
    return predicate.any.map((tag) => [tag, "search"]);
  }
  return [];
}

function rejects(predicate: ScopePredicate): TouchesTag[][] {
  if (predicate.all && predicate.any === undefined) {
    const all = [...predicate.all];
    return [[], ...all.map((tag) => all.filter((item) => item !== tag))];
  }
  if (predicate.any && predicate.all === undefined) {
    return [[], ["search"]];
  }
  return [];
}

describe("closed touches tags and scope predicates", () => {
  it("lists the 28 corpus tags in the seven documented groups", () => {
    expect(TOUCHES_TAG_GROUPS.map((group) => group.group)).toEqual([
      "Data sensitivity",
      "Identity",
      "Time",
      "I/O",
      "Data operations",
      "UI",
      "Operations",
    ]);
    expect(TOUCHES_TAG_GROUPS.flatMap((group) => [...group.tags])).toEqual([...TOUCHES_TAGS]);
    expect(new Set(TOUCHES_TAGS).size).toBe(28);
    expect(TOUCHES_TAGS).toHaveLength(28);
    for (const tag of TOUCHES_TAGS) {
      expect(tag).toMatch(/^[a-z][a-z0-9_]*$/u);
      expect(isTouchesTag(tag)).toBe(true);
      expect(isTouchesTag(tag.toUpperCase())).toBe(false);
      expect(TouchesTagSchema.safeParse(tag.toUpperCase()).success).toBe(false);
    }
  });

  it("hard-rejects tags outside the closed registry", () => {
    expect(TouchesTagSchema.safeParse("payments_stripe").success).toBe(false);
    expect(ScopePredicateSchema.safeParse({ any: ["payments_stripe"] }).success).toBe(false);
    expect(ScopePredicateSchema.safeParse({ all: ["Route"] }).success).toBe(false);
    expect(() =>
      evaluateTouchesScope(["payments_stripe" as TouchesTag], { any: ["route"] }),
    ).toThrow(ClosedVocabularyError);
  });

  it("rejects empty predicates and arbitrary predicate strings", () => {
    expect(ScopePredicateSchema.safeParse({}).success).toBe(false);
    expect(ScopePredicateSchema.safeParse({ any: [] }).success).toBe(false);
    expect(ScopePredicateSchema.safeParse({ all: [] }).success).toBe(false);
    expect(ScopePredicateSchema.safeParse({ any: [], all: [] }).success).toBe(false);
    expect(ScopePredicateSchema.safeParse({ all: ["route"], any: [] }).success).toBe(false);
    expect(ScopePredicateSchema.safeParse({ any: ["route"], all: [] }).success).toBe(false);
    for (const bogus of [
      "task.tags.includes('route')",
      "SELECT 1",
      "touches ANY route",
      { where: "touches('payments_stripe')" },
      { not: ["route"] },
      { any: ["route"], sql: "1=1" },
      { any: ["route"], all: ["authz"], expr: "true" },
    ]) {
      expect(ScopePredicateSchema.safeParse(bogus).success).toBe(false);
    }
    expect(() => evaluateTouchesScope(["route"], {})).toThrow(ZodError);
    expect(() => matchesScopePredicate(["route"], { any: [] })).toThrow(ZodError);
  });

  it("matches X-01 only when both route and authz are present", () => {
    const predicate = { all: ["route", "authz"] } as const;
    expect(evaluateTouchesScope(["route", "authz"], predicate)).toBe(true);
    expect(matchesScopePredicate(["authz", "route", "logging"], predicate)).toBe(true);
    expect(evaluateTouchesScope(["route"], predicate)).toBe(false);
    expect(evaluateTouchesScope(["authz"], predicate)).toBe(false);
    expect(evaluateTouchesScope(["route", "authn"], predicate)).toBe(false);
    expect(evaluateTouchesScope([], predicate)).toBe(false);
  });

  it("matches X-07 only when both personal_data and logging are present", () => {
    const predicate = { all: ["personal_data", "logging"] } as const;
    expect(evaluateTouchesScope(["personal_data", "logging"], predicate)).toBe(true);
    expect(matchesScopePredicate(["logging", "personal_data", "money"], predicate)).toBe(true);
    expect(evaluateTouchesScope(["personal_data"], predicate)).toBe(false);
    expect(evaluateTouchesScope(["logging"], predicate)).toBe(false);
    expect(evaluateTouchesScope(["personal_data", "authz"], predicate)).toBe(false);
  });

  it("requires every all tag and at least one any tag when both are set", () => {
    const predicate = {
      all: ["route", "authz"],
      any: ["form_input", "inbound_webhook"],
    } as const;
    expect(ScopePredicateSchema.safeParse(predicate).success).toBe(true);
    expect(evaluateTouchesScope(["route", "authz", "form_input"], predicate)).toBe(true);
    expect(matchesScopePredicate(["inbound_webhook", "authz", "route"], predicate)).toBe(true);
    expect(evaluateTouchesScope(["route", "authz"], predicate)).toBe(false);
    expect(evaluateTouchesScope(["form_input"], predicate)).toBe(false);
    expect(evaluateTouchesScope(["route", "form_input"], predicate)).toBe(false);
  });

  it("validates X-01 through X-14 and matches the closed tag sets", () => {
    expect(CROSS_CUTTING_RULES.map((rule) => rule.id)).toEqual([
      "X-01",
      "X-02",
      "X-03",
      "X-04",
      "X-05",
      "X-06",
      "X-07",
      "X-08",
      "X-09",
      "X-10",
      "X-11",
      "X-12",
      "X-13",
      "X-14",
    ]);
    for (const rule of CROSS_CUTTING_RULES) {
      expect(ScopePredicateSchema.safeParse(rule.predicate).success).toBe(true);
      for (const tags of accepts(rule.predicate)) {
        expect(evaluateTouchesScope(tags, rule.predicate)).toBe(true);
        expect(matchesScopePredicate(tags, rule.predicate)).toBe(true);
      }
      for (const tags of rejects(rule.predicate)) {
        expect(evaluateTouchesScope(tags, rule.predicate)).toBe(false);
        expect(matchesScopePredicate(tags, rule.predicate)).toBe(false);
      }
    }
  });

  it("agrees on any/all semantics for arbitrary closed tag sets", () => {
    fc.assert(
      fc.property(
        fc.subarray([...TOUCHES_TAGS], { minLength: 0, maxLength: 8 }),
        fc.subarray([...TOUCHES_TAGS], { minLength: 1, maxLength: 3 }),
        fc.subarray([...TOUCHES_TAGS], { minLength: 1, maxLength: 3 }),
        fc.boolean(),
        fc.boolean(),
        (taskTags, anyTags, allTags, useAny, useAll) => {
          if (!useAny && !useAll) return;
          const predicate: ScopePredicate = {
            ...(useAny ? { any: anyTags } : {}),
            ...(useAll ? { all: allTags } : {}),
          };
          const present = new Set<string>(taskTags);
          const allOk = !useAll || allTags.every((tag) => present.has(tag));
          const anyOk = !useAny || anyTags.some((tag) => present.has(tag));
          const expected = allOk && anyOk;
          expect(evaluateTouchesScope(taskTags, predicate)).toBe(expected);
          expect(matchesScopePredicate(taskTags, predicate)).toBe(expected);
        },
      ),
      { numRuns: 200 },
    );
  });
});
});

describe("sql-parity", () => {
function quotedList(body: string): string[] {
  return [...body.matchAll(/'([^']*)'/g)].map((hit) => {
    const value = hit[1];
    if (value === undefined) throw new Error("missing quoted SQL token");
    return value;
  });
}

function checkList(sql: string, pattern: RegExp): string[] {
  const match = pattern.exec(sql);
  const body = match?.[1];
  if (body === undefined) throw new Error(`missing CHECK ${pattern}`);
  return quotedList(body);
}

function pipeComment(sql: string, marker: string): string[] {
  const line = sql.split(/\r?\n/).find((entry) => entry.includes(marker));
  if (line === undefined) throw new Error(`missing comment ${marker}`);
  const comment = line.split("--").slice(1).join("--").trim();
  return comment
    .split("|")
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && part !== "...");
}

function insertRows(sql: string, table: string): string[][] {
  const match = new RegExp(`INSERT INTO ${table} VALUES\\s*([\\s\\S]*?);`).exec(sql);
  const body = match?.[1];
  if (body === undefined) throw new Error(`INSERT INTO ${table} not found`);
  const rows: string[][] = [];
  for (const tuple of body.matchAll(/\(([^)]*)\)/g)) {
    const cells = tuple[1] ?? "";
    const parsed = [...cells.matchAll(/'([^']*)'|(-?\d+)/g)].map((cell) =>
      cell[1] !== undefined ? cell[1] : cell[2],
    );
    if (parsed.some((cell) => cell === undefined)) {
      throw new Error(`unparsed cell in ${table}`);
    }
    rows.push(parsed as string[]);
  }
  return rows;
}

function flag(value: string | undefined, table: string): boolean {
  if (value === "1") return true;
  if (value === "0") return false;
  throw new Error(`${table} flag must be 0 or 1, got ${value ?? "missing"}`);
}

describe("schema/state.sql vocabulary parity", () => {
  const stateSql = fs.readFileSync(canonicalAssetAbsolute("stateSql"), "utf8");
  const globalSql = fs.readFileSync(canonicalAssetAbsolute("globalSql"), "utf8");

  it("matches node_kinds, edge_types, task_states, feature_states, and project_states", () => {
    const nodeKinds = insertRows(stateSql, "node_kinds").map((row) => ({
      kind: row[0],
      isRequirement: flag(row[1], "node_kinds"),
    }));
    const edgeTypes = insertRows(stateSql, "edge_types").map((row) => ({
      type: row[0],
      invalidates: flag(row[1], "edge_types"),
    }));
    const taskStates = insertRows(stateSql, "task_states").map((row) => ({
      state: row[0],
      claimable: flag(row[1], "task_states"),
      done: flag(row[2], "task_states"),
      terminal: flag(row[3], "task_states"),
    }));
    const featureStates = insertRows(stateSql, "feature_states").map((row) => ({
      state: row[0],
      terminal: flag(row[1], "feature_states"),
    }));
    const projectStates = insertRows(stateSql, "project_states").map((row) => row[0]);

    expect(nodeKinds).toEqual(NODE_KINDS.map((row) => ({ ...row })));
    expect(edgeTypes).toEqual(EDGE_TYPES.map((row) => ({ ...row })));
    expect(taskStates).toEqual(TASK_STATES.map((row) => ({ ...row })));
    expect(featureStates).toEqual(FEATURE_STATES.map((row) => ({ ...row })));
    expect(projectStates).toEqual([...PROJECT_STATES]);
    expect(nodeKinds).toHaveLength(17);
    expect(edgeTypes).toHaveLength(14);
    expect(taskStates).toHaveLength(15);
    expect(featureStates).toHaveLength(13);
    expect(projectStates).toHaveLength(10);
    expect(taskStates.map((row) => row.state)).not.toContain("HELD");
  });

  it("matches the basis CHECK and the other closed lookup CHECK lists", () => {
    expect(checkList(stateSql, /CHECK \(basis IS NULL OR basis IN \(([^)]*)\)\)/)).toEqual([
      ...SETTLED_BASES,
    ]);
    expect(checkList(stateSql, /class\s+TEXT NOT NULL CHECK \(class IN \(([^)]*)\)\)/)).toEqual([
      ...CHANGE_CLASSES,
    ]);
    expect(
      checkList(
        stateSql,
        /CREATE TABLE effects[\s\S]*?state\s+TEXT NOT NULL CHECK \(state IN \(([^)]*)\)\)/,
      ),
    ).toEqual([...EFFECT_STATES]);
    expect(
      checkList(stateSql, /retention\s+TEXT NOT NULL CHECK \(retention IN \(([^)]*)\)\)/),
    ).toEqual([...RETENTION_CLASSES]);
    expect(
      checkList(globalSql, /priority_class TEXT NOT NULL CHECK \(priority_class IN \(([^)]*)\)\)/),
    ).toEqual([...PRIORITY_CLASSES]);
    expect(pipeComment(stateSql, "user_pause")).toEqual([...HOLD_REASONS]);
    expect(pipeComment(stateSql, "human_step")).toEqual([...INBOX_KINDS]);
  });

  it("keeps every explicitly named registry kind from the names comment", () => {
    const named = pipeComment(stateSql, "http_route");
    expect(named.length).toBeGreaterThan(0);
    for (const kind of named) {
      expect(NAME_KINDS).toContain(kind);
    }
  });
});
});
