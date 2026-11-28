import { canonicalSha256 } from "@ef-harness/shared-contracts";
import { MetaLabBenchmarkRegistry, PromptContaminationScanner } from "../benchmarks/index.js";
import {
  DeterministicFakeModelAdapter,
  ExactInputModelResponseCache,
  ScriptedRegressionSimDev,
} from "../sim-dev/index.js";
import type { FakeModelAdapter, SimDevDriver } from "../sim-dev/index.js";
import { runRedTeamGate as runRedTeamSecurityGate } from "../red-team/index.js";
import { SkillManifestRegistry, StaticSkillSecurityVetter, defaultRepoRoot } from "../skill-vetting/index.js";

export interface RedTeamGateHook {
  runRedTeamGate(candidateId: string): Promise<{ readonly failures: number }>;
}

export interface IntegratedEvalDependencies {
  readonly registry: MetaLabBenchmarkRegistry;
  readonly contamination: PromptContaminationScanner;
  readonly cache: ExactInputModelResponseCache;
  readonly simDev: SimDevDriver;
  readonly model: FakeModelAdapter;
  readonly skills: SkillManifestRegistry;
  readonly vetter: StaticSkillSecurityVetter;
  readonly redTeamGate?: RedTeamGateHook;
}

export function metaLabSuiteDigest(registry: MetaLabBenchmarkRegistry): string {
  return canonicalSha256(
    registry.manifestLedger().map((row) => ({
      manifestDigest: row.manifestDigest,
      suiteId: row.suiteId,
      suiteVersion: row.suiteVersion,
    })),
  );
}

export function createIntegratedEvalDependencies(
  repoRoot: string = defaultRepoRoot(),
): IntegratedEvalDependencies {
  return {
    registry: new MetaLabBenchmarkRegistry(),
    contamination: new PromptContaminationScanner(),
    cache: new ExactInputModelResponseCache(),
    simDev: new ScriptedRegressionSimDev({
      id: "meta-lab-eval",
      safeFallbackReply: "continue",
      rules: [],
    }),
    model: new DeterministicFakeModelAdapter(),
    skills: new SkillManifestRegistry(repoRoot),
    vetter: new StaticSkillSecurityVetter(),
    redTeamGate: {
      async runRedTeamGate(candidateId: string) {
        const decision = await runRedTeamSecurityGate(candidateId, 0);
        return { failures: decision.verdict === "REJECTED_SECURITY_VETO" ? 1 : 0 };
      },
    },
  };
}
