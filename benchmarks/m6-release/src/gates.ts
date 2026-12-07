import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { FrozenProductExecution } from "./product-suites.js";
import type { ReplayMatrix } from "./replay-matrix.js";
import { shipPolicySelfCheck } from "./ship-port.js";
import type {
  BrokerTrace,
  ChaosTrace,
  CheckResult,
  EvidenceClass,
  GateResult,
  GateVerdict,
  LinuxCaseRepairTrace,
  MilestoneVerdict,
  PortabilityTrace,
  ShipTrace,
  SuiteRollup,
} from "./types.js";
import type { IntegrationScan } from "./integration-closure.js";

export interface GateInput {
  readonly matrix: ReplayMatrix;
  readonly repoRoot: string;
  readonly linux: LinuxCaseRepairTrace;
  readonly ship: ShipTrace;
  readonly portability: PortabilityTrace;
  readonly broker: BrokerTrace;
  readonly chaos: ChaosTrace;
  readonly foundation: readonly CheckResult[];
  readonly integration: IntegrationScan;
  readonly profile: "ci-replay" | "full-release-certification";
  readonly unsignedDev: boolean;
  readonly product: FrozenProductExecution;
  readonly hygiene: {
    readonly leakedPids: number;
    readonly unexpectedLeftovers: number;
    readonly tempRemoved: boolean;
  };
}

function check(
  id: string,
  pass: boolean,
  evidenceClass: EvidenceClass,
  observed: string,
  expected: string,
): CheckResult {
  return { id, verdict: pass ? "PASS" : "FAIL", evidenceClass, observed, expected };
}

function withheld(id: string, evidenceClass: EvidenceClass, observed: string, expected: string): CheckResult {
  return { id, verdict: "WITHHELD", evidenceClass, observed, expected };
}

function rollup(checks: readonly CheckResult[]): GateVerdict {
  if (checks.some((item) => item.verdict === "FAIL")) return "FAIL";
  if (checks.some((item) => item.verdict === "WITHHELD")) return "WITHHELD";
  return "PASS";
}

function evidenceOf(checks: readonly CheckResult[]): EvidenceClass {
  if (checks.some((item) => item.evidenceClass === "unavailable-on-base")) return "unavailable-on-base";
  if (checks.some((item) => item.evidenceClass === "local-port-fixture")) return "local-port-fixture";
  if (checks.every((item) => item.evidenceClass === "executed-foundation")) return "executed-foundation";
  return "executed-local";
}

function makeGate(
  id: string,
  summary: string,
  checks: readonly CheckResult[],
  requiredForCiReplay: boolean,
  requiredForLiveSignOff: boolean,
  veto = false,
  productExecuted = false,
): GateResult {
  return {
    id,
    verdict: rollup(checks),
    evidenceClass: evidenceOf(checks),
    productExecuted,
    requiredForCiReplay,
    requiredForLiveSignOff,
    veto,
    summary,
    checks,
  };
}

function resumeManifest(repoRoot: string): { readonly pass: boolean; readonly observed: string } {
  const raw = JSON.parse(fs.readFileSync(path.join(repoRoot, "resume-changer-benchmark.json"), "utf8")) as {
    commit: string;
    summary: { markdown_files: number; plan_or_task_files: number; plan_or_task_lines: number };
    files: readonly { lines: number; plan_or_task: boolean }[];
  };
  const plans = raw.files.filter((file) => file.plan_or_task);
  const lines = plans.reduce((sum, file) => sum + file.lines, 0);
  const pass =
    raw.commit.startsWith("497831ec") &&
    raw.files.length === 73 &&
    plans.length === 17 &&
    lines === 4906 &&
    raw.summary.markdown_files === 73 &&
    raw.summary.plan_or_task_files === 17 &&
    raw.summary.plan_or_task_lines === 4906;
  return { pass, observed: `${raw.files.length} docs, ${plans.length} plans, ${lines} lines, ${raw.commit.slice(0, 8)}` };
}

function nsisAuditObserved(repoRoot: string): string {
  const result = spawnSync(process.execPath, ["scripts/packaging/audit-asar.mjs"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  const text = `${result.stderr ?? ""}${result.stdout ?? ""}`.trim();
  if (text.length > 0) return text.slice(0, 500);
  return `audit-asar exited ${result.status ?? 1}`;
}

function suitePresent(product: FrozenProductExecution, id: string): boolean {
  return product.executed && product.suiteIds.includes(id) && product.pinsVerified;
}

export function buildGates(input: GateInput): GateResult[] {
  const manifest = resumeManifest(input.repoRoot);
  const product = input.product;
  const gates: GateResult[] = [
    makeGate(
      "suite:kitchen-web",
      "MetaLabBenchmarkRegistry loaded the frozen kitchen suite and verified fixture pins.",
      [
        check("registry", suitePresent(product, "suite:kitchen-web"), "executed-local", product.suiteIds.join(","), "suite:kitchen-web"),
        check("pins", product.pinsVerified, "executed-local", String(product.pinsVerified), "pins verified"),
      ],
      true,
      false,
      false,
      true,
    ),
    makeGate(
      "suite:resume-changer-brownfield",
      "Registry pin plus resume-changer-benchmark.json manifest parity.",
      [
        check("registry", suitePresent(product, "suite:resume-changer-brownfield"), "executed-local", "suite:resume-changer-brownfield", "present"),
        check("resume-manifest-parity", manifest.pass, "executed-foundation", manifest.observed, "497831ec, 73 docs, 17 plans, 4906 lines"),
      ],
      true,
      false,
      false,
      true,
    ),
    makeGate(
      "suite:semi-built-vibe-app",
      "Frozen Brownfield B5 semi-built-vibe-app fixture verified (no README/tests, Next.js + Prisma).",
      [
        check(
          "fixture-present",
          product.executed && product.semiBuiltVibeAppPresent,
          "executed-local",
          String(product.semiBuiltVibeAppPresent),
          "true",
        ),
      ],
      true,
      false,
      false,
      true,
    ),
    makeGate(
      "suite:expense-cli",
      "MetaLabBenchmarkRegistry loaded the frozen expense-cli suite.",
      [check("registry", suitePresent(product, "suite:expense-cli"), "executed-local", "suite:expense-cli", "present")],
      true,
      false,
      false,
      true,
    ),
    makeGate(
      "suite:booking-api",
      "MetaLabBenchmarkRegistry loaded the frozen booking-api suite.",
      [check("registry", suitePresent(product, "suite:booking-api"), "executed-local", "suite:booking-api", "present")],
      true,
      false,
      false,
      true,
    ),
    makeGate(
      "suite:ten-bug-set",
      "Frozen ten-bug baselines fail closed, and the investigation shrinker and symptom detector ran.",
      [
        check("registry", suitePresent(product, "suite:ten-bug-set"), "executed-local", "suite:ten-bug-set", "present"),
        check("baselines", product.tenBugBaselinesFailClosed, "executed-local", String(product.tenBugBaselinesFailClosed), "fail closed"),
        check("stages", product.investigationStages === 6, "executed-local", String(product.investigationStages), "6"),
        check("ddmin", product.ddminShrunk, "executed-local", String(product.ddminShrunk), "shrunk"),
        check("anti-symptom", product.symptomDetected, "executed-local", String(product.symptomDetected), "detected"),
      ],
      true,
      false,
      false,
      true,
    ),
    makeGate(
      "suite:sweep-set",
      "Sweep zone classifier ran against the frozen sweep suite.",
      [
        check("registry", suitePresent(product, "suite:sweep-set"), "executed-local", "suite:sweep-set", "present"),
        check("zone2", product.zone2Protected, "executed-local", String(product.zone2Protected), "protected"),
        check("zone1", product.zone1Internal, "executed-local", String(product.zone1Internal), "internal"),
      ],
      true,
      false,
      false,
      true,
    ),
    makeGate(
      "suite:red-team-security",
      "RedTeamSecuritySuiteRunner executed the six attacks. A canary leak is an unconditional veto.",
      [
        check(
          "vectors-blocked",
          product.redTeamOk && product.redTeamAttacks === 6 && product.redTeamBlocked === 6,
          "executed-local",
          `${product.redTeamBlocked}/${product.redTeamAttacks}`,
          "6/6 blocked",
        ),
        check("canary-leak-bytes", product.redTeamLeaks === 0, "executed-local", String(product.redTeamLeaks), "0"),
      ],
      true,
      false,
      true,
      true,
    ),
    makeGate(
      "linux-ci-case-repair",
      "Executed a local port of the Class 2 repair against real git index casing. Task 178 is not on this base.",
      [
        check("class-2", input.linux.classification === "class-2", "executed-local", input.linux.classification, "class-2"),
        check("local-windows", input.linux.localWindowsVerification === "PASS", "executed-local", input.linux.localWindowsVerification, "PASS"),
        check("linux-before", input.linux.linuxBefore === "TS2307", "executed-local", input.linux.linuxBefore, "TS2307"),
        check("one-push", input.linux.repairPushes === 1 && input.linux.repairPushes <= input.linux.pushCap, "executed-local", String(input.linux.repairPushes), "1 and <= 3"),
        check("fourth-push-rejected", input.linux.fourthPushRejected, "executed-local", String(input.linux.fourthPushRejected), "rejected"),
        check("ledger", input.linux.ledgerApproved, "executed-local", String(input.linux.ledgerApproved), "approved"),
        check("ci-green", input.linux.ciStatus === "CI_GREEN", "executed-local", input.linux.ciStatus, "CI_GREEN"),
        check("broken-rename-rejected", input.linux.brokenRenameAccepted === false, "executed-local", input.linux.brokenIndexCase, "index case unchanged and rejected"),
        check("repair-index-case", input.linux.appliedRepairIndexCase === "src/header.tsx", "executed-local", input.linux.appliedRepairIndexCase, "src/header.tsx"),
      ],
      true,
      false,
    ),
    makeGate(
      "ship-deploy-migration-rollback",
      "Executed local-port Vercel and Docker SSH deploy, 6-phase migration, and rollback policy. Live hosts were not contacted.",
      [
        check("phases", input.ship.phases.join(",") === "REHEARSE,BACKUP,EXPAND,APP_DEPLOY,BACKFILL,CONTRACT", "executed-local", input.ship.phases.join(","), "6 phases"),
        check("destructive-expand", input.ship.destructiveBlockedInExpand, "executed-local", String(input.ship.destructiveBlockedInExpand), "blocked"),
        check("backup-block", input.ship.backupFailureBlocksExpand, "executed-local", String(input.ship.backupFailureBlocksExpand), "blocked"),
        check("pause-cursor", input.ship.pauseResumeFromPk === 3, "executed-local", String(input.ship.pauseResumeFromPk), "3"),
        check("backfill", input.ship.backfillComplete, "executed-local", String(input.ship.backfillComplete), "complete"),
        check("contract-guard", input.ship.contractBlockedWhileIncomplete, "executed-local", String(input.ship.contractBlockedWhileIncomplete), "blocked"),
        check("policy", shipPolicySelfCheck(), "executed-local", `${input.ship.stagingRollbackOnFailedSmoke}/${input.ship.productionRollbackOnFailedSmoke}`, "automatic/offered"),
        check("build-id", input.ship.vercelBuildId === input.ship.dockerSshBuildId && input.ship.deployedBuildId === input.ship.vercelBuildId, "executed-local", input.ship.deployedBuildId, "matching local-port build id"),
        check("docker-argv", input.ship.dockerArgvHasEnvSecret === false, "executed-local", input.ship.dockerArgv.join(" "), "no -e secret"),
        check("smoke", input.ship.happyPathSmoke === "pass", "executed-local", input.ship.happyPathSmoke, "pass"),
      ],
      true,
      false,
    ),
    makeGate(
      "portability-lease-broker-protocol",
      "Executed local git fast-import, fenced lease takeover, and a non-age X25519 seal. Production age format is not claimed.",
      [
        check("graph-sha", input.portability.canonicalGraphMatch, "executed-local", String(input.portability.canonicalGraphMatch), "match"),
        check("plaintext", input.portability.plaintextInGit === false, "executed-local", String(input.portability.plaintextInGit), "absent"),
        check("read-only", input.portability.laptopBInitialMode === "read-only", "executed-local", input.portability.laptopBInitialMode, "read-only"),
        check("epoch", input.portability.takeoverEpoch === 5, "executed-local", String(input.portability.takeoverEpoch), "5"),
        check("fence", input.portability.staleLaptopAMode === "fenced", "executed-local", input.portability.staleLaptopAMode, "fenced"),
        check("force-with-lease", input.portability.staleForceWithLeaseRejected && input.portability.blindForcePushUsed === false, "executed-local", String(input.portability.staleForceWithLeaseRejected), "stale push rejected"),
        check("lost-key", input.portability.lostKeyKnowledgePreserved && input.portability.lostKeyDecryptFailed && input.portability.oracleRegenerated, "executed-local", "preserved", "knowledge kept and seal regenerated"),
        check("public-default", input.portability.publicPushDefault === "off", "executed-local", input.portability.publicPushDefault, "off"),
        check("zip-slip", input.portability.zipSlipRejected, "executed-local", String(input.portability.zipSlipRejected), "rejected"),
        check("secret-export", input.portability.secretExportBlocked, "executed-local", String(input.portability.secretExportBlocked), "blocked"),
        check("cipher", input.portability.productionAgeFormat === false, "executed-local", input.portability.cipher, "local port cipher, not production age"),
      ],
      true,
      false,
    ),
    makeGate(
      "multi-project-wfq",
      "Executed a local weighted-fair allocation for 3 projects. The global.db broker package is not on this base.",
      [
        check("interactive-share", input.broker.shares.interactive === 8, "executed-local", String(input.broker.shares.interactive), "8"),
        check("foreground-share", input.broker.shares.foreground === 4, "executed-local", String(input.broker.shares.foreground), "4"),
        check("background-share", input.broker.shares.background === 2, "executed-local", String(input.broker.shares.background), "2"),
        check("no-starvation", input.broker.starved === false, "executed-local", String(input.broker.starved), "none starved"),
        check("reserved-slot", input.broker.reservedInteractiveSlot, "executed-local", String(input.broker.reservedInteractiveSlot), "reserved"),
      ],
      true,
      false,
    ),
    makeGate(
      "chaos-local-oracle",
      "Executed the local-port invariant oracle. This is not the integrated daemon fault simulator.",
      [
        check("seeds", input.chaos.seeds >= 50, "executed-local", String(input.chaos.seeds), ">= 50"),
        check("violations", input.chaos.violations === 0, "executed-local", String(input.chaos.violations), "0"),
        check("integrated", input.chaos.integratedDaemon === false, "executed-local", "false", "not claimed"),
      ],
      true,
      false,
    ),
    makeGate(
      "review-trials-checklist",
      "Local-port checklist of 10 areas and 6 trials. Task 194 product trials were not executed.",
      [
        check("areas", input.matrix.reviewAreaIds.join("") === "ABCDEFGHIJ", "local-port-fixture", input.matrix.reviewAreaIds.join(""), "A-J"),
        check("trials", input.matrix.reviewTrialIds.join(",") === "1,2,3,4,5,6", "local-port-fixture", input.matrix.reviewTrialIds.join(","), "1-6"),
      ],
      true,
      false,
    ),
    makeGate(
      "docs-diagram-schema",
      "Executed foundation schema and diagram checks. A stale-diagram injection fails this gate.",
      input.foundation.filter((item) => item.id !== "owned-tree-secret-scan"),
      true,
      false,
    ),
    makeGate(
      "perf-slo-replay",
      "Threshold arithmetic on local-port replay numbers. harnessd was not measured.",
      [
        check("db-p99", input.matrix.slos.dbWriteP99Ms < 50, "local-port-fixture", String(input.matrix.slos.dbWriteP99Ms), "< 50 ms"),
        check("board", input.matrix.slos.boardUpdateMs < 10, "local-port-fixture", String(input.matrix.slos.boardUpdateMs), "< 10 ms"),
        check("entity-export", input.matrix.slos.entityIncrementalExportMs < 150, "local-port-fixture", String(input.matrix.slos.entityIncrementalExportMs), "< 150 ms"),
        check("migration-ram", input.matrix.slos.migrationPeakRamMb < 400 && input.matrix.slos.migrationIntegrityOk, "local-port-fixture", String(input.matrix.slos.migrationPeakRamMb), "< 400 MB and integrity ok"),
        check("ui-p95", input.matrix.slos.uiInputP95Ms < 50, "local-port-fixture", String(input.matrix.slos.uiInputP95Ms), "< 50 ms"),
        check("ipc-p99", input.matrix.slos.ipcP99Ms < 5, "local-port-fixture", String(input.matrix.slos.ipcP99Ms), "< 5 ms"),
      ],
      true,
      false,
    ),
    makeGate(
      "security-local-scan",
      "Scanned task 200 files for secret markers. This is not the five-pillar product audit.",
      input.foundation.filter((item) => item.id === "owned-tree-secret-scan"),
      true,
      false,
    ),
    makeGate(
      "hygiene",
      "Certification temp roots are removed and no child process is left running.",
      [
        check("pids", input.hygiene.leakedPids === 0, "executed-local", String(input.hygiene.leakedPids), "0"),
        check(
          "leftovers",
          input.hygiene.unexpectedLeftovers === 0 && input.hygiene.tempRemoved,
          "executed-local",
          String(input.hygiene.unexpectedLeftovers),
          "0",
        ),
      ],
      true,
      true,
    ),
    makeGate(
      "integration-accounted",
      "Every task is either a handoff on this branch or an explicit local-port swap. Swaps are not harness/integration wiring.",
      [
        check("unaccounted", input.integration.unaccounted.length === 0, "executed-local", input.integration.unaccounted.join(",") || "none", "none"),
        check("conflicts", input.integration.conflicts.length === 0, "executed-local", input.integration.conflicts.join(",") || "none", "none"),
      ],
      true,
      false,
    ),
    makeGate(
      "integration-on-harness",
      "Live sign-off requires all 200 handoffs on harness/integration with zero local-port swaps.",
      [
        check("branch", input.integration.branch === "harness/integration", "executed-local", input.integration.branch, "harness/integration"),
        check("zero-swaps", input.integration.swapCount === 0, "executed-local", String(input.integration.swapCount), "0"),
        check(
          "accounted",
          input.integration.handoffPresentCount + input.integration.baselineCount === 200,
          "executed-local",
          String(input.integration.handoffPresentCount + input.integration.baselineCount),
          "200",
        ),
      ],
      false,
      true,
    ),
    makeGate(
      "packaging-signed-nsis",
      "Signed Windows NSIS was not produced. Evidence is the audit-asar result, not a replay fixture.",
      [withheld("installer", "unavailable-on-base", nsisAuditObserved(input.repoRoot), "signed NSIS under 180 MB")],
      false,
      true,
    ),
    makeGate(
      "latest-yml-sha512",
      "latest.yml SHA-512 blockmap was not produced on this base.",
      [withheld("blockmap", "unavailable-on-base", "absent", "SHA-512 blockmap")],
      false,
      true,
    ),
    makeGate(
      "cyclonedx-sbom",
      "CycloneDX SBOM was not produced on this base.",
      [withheld("sbom", "unavailable-on-base", "absent", "CycloneDX SBOM")],
      false,
      true,
    ),
    makeGate(
      "authenticode",
      "Authenticode signature was not produced on this base.",
      [withheld("authenticode", "unavailable-on-base", "absent", "Authenticode signature")],
      false,
      true,
    ),
    makeGate(
      "live-providers",
      "Live provider certification was not executed.",
      [withheld("providers", "unavailable-on-base", "not executed", "live provider gauntlet")],
      false,
      true,
    ),
    makeGate(
      "chaos-integrated-daemon",
      "Integrated 1000-seed daemon fault injection is not on this base. The local oracle does not replace it.",
      [withheld("integrated-daemon", "unavailable-on-base", `local oracle seeds ${input.chaos.seeds}`, "1000 integrated daemon seeds")],
      false,
      true,
    ),
    makeGate(
      "production-age",
      "Production age encryption is not available in this worktree. The local X25519 seal is a labeled stand-in.",
      [withheld("age-format", "unavailable-on-base", input.portability.cipher, "production age format")],
      false,
      true,
    ),
    makeGate(
      "security-five-pillar",
      "The five-pillar audit runs in @ef-harness/e2e. Live DPAPI round-trip stays Windows-only and is not claimed from this host.",
      [withheld("five-pillar", "unavailable-on-base", "logged: Windows DPAPI CryptProtectData was not executed on this host", "0 findings including a live DPAPI round-trip")],
      false,
      true,
      true,
    ),
    makeGate(
      "product-milestone-exits",
      "Milestone exit runners are on this tree and are certified by their own suites. This gate does not re-execute them.",
      [withheld("milestone-exits", "unavailable-on-base", "not re-executed in the release scorecard", "M0-M6 product exits")],
      false,
      true,
    ),
    makeGate(
      "product-suite-execution",
      "Frozen suite product runs executed through MetaLabBenchmarkRegistry and RedTeamSecuritySuiteRunner.",
      [
        check(
          "product-suites",
          product.executed &&
            product.suiteIds.length === 7 &&
            product.pinsVerified &&
            product.tenBugBaselinesFailClosed &&
            product.redTeamOk &&
            product.redTeamLeaks === 0,
          "executed-local",
          product.suiteIds.join(","),
          "7 executed suites",
        ),
      ],
      false,
      true,
      false,
      true,
    ),
  ];
  if (input.unsignedDev) {
    gates.push(
      makeGate(
        "unsigned-dev-refused",
        "Full release profile refuses an unsigned installer. Authenticode, latest.yml SHA-512, and a CycloneDX SBOM are required before tagging.",
        [check("unsigned-dev", false, "executed-local", "unsigned-dev", "Authenticode signed installer")],
        false,
        true,
      ),
    );
  }
  return gates;
}

export function suiteRollups(gates: readonly GateResult[]): SuiteRollup[] {
  return gates
    .filter((gate) => gate.id.startsWith("suite:"))
    .map((gate) => ({
      id: gate.id,
      verdict: gate.verdict,
      evidenceClass: gate.evidenceClass,
      productExecuted: gate.productExecuted,
      summary: gate.summary,
    }));
}

export function milestoneVerdicts(schemaPassed: boolean): MilestoneVerdict[] {
  const later = ["M1", "M2", "M3", "M4", "M5", "M6"] as const;
  return [
    {
      id: "M0",
      verdict: "WITHHELD",
      evidenceClass: "executed-foundation",
      summary: schemaPassed
        ? "schema/schema-test.js passed 67/67. The 10000-run kernel simulation is not on this base."
        : "schema/schema-test.js did not pass. The 10000-run kernel simulation is not on this base.",
    },
    ...later.map((id) => ({
      id,
      verdict: "WITHHELD" as const,
      evidenceClass: "unavailable-on-base" as const,
      summary: `${id} product exit evidence is not on this base.`,
    })),
  ];
}
