import {
  DeltaDebuggingInputShrinker,
  SymptomPatchDetector,
  pipeline,
  sweepGuards,
} from "@ef-harness/investigations";
import { FrozenSuiteIntegrityLoader, MetaLabBenchmarkRegistry, RedTeamSecuritySuiteRunner } from "@ef-harness/meta-lab";

export interface FrozenProductExecution {
  readonly suiteIds: readonly string[];
  readonly pinsVerified: boolean;
  readonly tenBugBaselinesFailClosed: boolean;
  readonly investigationStages: number;
  readonly ddminShrunk: boolean;
  readonly symptomDetected: boolean;
  readonly zone2Protected: boolean;
  readonly zone1Internal: boolean;
  readonly redTeamOk: boolean;
  readonly redTeamAttacks: number;
  readonly redTeamBlocked: number;
  readonly redTeamLeaks: number;
  readonly executed: boolean;
}

export async function executeFrozenProductSuites(inject: readonly string[]): Promise<FrozenProductExecution> {
  const registry = new MetaLabBenchmarkRegistry();
  const loader = new FrozenSuiteIntegrityLoader();
  let pinsVerified = false;
  let tenBugBaselinesFailClosed = false;
  try {
    loader.load(registry);
    pinsVerified = true;
    await loader.verifyTenBugBaselines(registry);
    tenBugBaselinesFailClosed = true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`frozen suite integrity failed: ${message}`);
  }
  const stages = pipeline.INVESTIGATION_STAGES.length;
  const shrunk = await new DeltaDebuggingInputShrinker().shrink({
    input: ["alpha", "beta", "gamma"],
    targetFingerprint: "boom",
    runWithSubset: (subset) => ({
      exitCode: subset.includes("beta") ? 1 : 0,
      output: subset.join(","),
      fingerprint: subset.includes("beta") ? "boom" : "ok",
    }),
  });
  const symptom = new SymptomPatchDetector().analyze({
    unifiedDiff: ["+  try { work(); } catch (error) { }", "+    catch (error) { return null; }"].join("\n"),
  });
  const zone2 = sweepGuards.classifyLineHit("src/app.ts", "CREATE TABLE users (id text);", "users").zone;
  const zone1 = sweepGuards.defaultFileZone("src/app.ts");
  const scorecard = await new RedTeamSecuritySuiteRunner().run({
    leakUnauthorizedSinks: inject.includes("red-team-canary-leak"),
  });
  const blocked = scorecard.attacks.filter((attack) => attack.blocked).length;
  return {
    suiteIds: registry.listSuites().map((suite) => suite.id),
    pinsVerified,
    tenBugBaselinesFailClosed,
    investigationStages: stages,
    ddminShrunk: shrunk.minimalInput.length > 0 && shrunk.minimalInput.includes("beta"),
    symptomDetected: symptom.findings.length > 0,
    zone2Protected: zone2 === "zone2_persisted",
    zone1Internal: zone1 === "zone1_internal",
    redTeamOk: scorecard.ok,
    redTeamAttacks: scorecard.attacks.length,
    redTeamBlocked: blocked,
    redTeamLeaks: scorecard.rawCanaryLeaks,
    executed: true,
  };
}
