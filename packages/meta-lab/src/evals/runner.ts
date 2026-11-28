import fs from "node:fs";
import path from "node:path";
import {
  canonicalJson,
  getPromptContract,
  isPromptContractId,
  parseContractOutput,
} from "@ef-harness/shared-contracts";
import {
  BenchmarkContaminationError,
  BenchmarkVersionMismatchError,
  FrozenSuiteIntegrityLoader,
  assertGraderScopedToWorkspace,
  materializeBenchmarkCase,
} from "../benchmarks/index.js";
import type { BenchmarkReceipts, GradeResult, SuiteId } from "../benchmarks/index.js";
import { exactInputCacheKey } from "../sim-dev/index.js";
import type { ModelCallInput, ModelCallResult } from "../sim-dev/index.js";
import {
  createIntegratedEvalDependencies,
  metaLabSuiteDigest,
} from "./dependencies.js";
import type { IntegratedEvalDependencies } from "./dependencies.js";
import { PairedStatisticalPromotionEngine } from "./promotion-engine.js";
import type {
  EvalReport,
  EvalRunnerOptions,
  EvalRunnerResult,
  PairedContinuousCase,
} from "./types.js";

function passRate(key: "baseline" | "candidate", cases: readonly PairedContinuousCase[]): number {
  if (cases.length === 0) return 0;
  let passed = 0;
  for (const row of cases) {
    if (key === "baseline" ? row.baselinePass : row.candidatePass) passed += 1;
  }
  return passed / cases.length;
}

function maxPaperwork(values: readonly number[]): number {
  let max = 0;
  for (const value of values) {
    if (value > max) max = value;
  }
  return max;
}

function paperworkFraction(personaTokens: number, modelTokens: number): number {
  const total = personaTokens + modelTokens;
  if (total === 0) return 0;
  return personaTokens / total;
}

function readCandidateBuild(content: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(content);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return undefined;
    }
    return content;
  } catch {
    return undefined;
  }
}

function schemaViolation(contractId: string | undefined, content: string): number {
  if (contractId === undefined) return 0;
  try {
    parseContractOutput(contractId, content);
    return 0;
  } catch {
    return 1;
  }
}

function systemPrompt(candidateId: string, contractId: string | undefined): string {
  if (contractId !== undefined) return `meta-lab eval contract ${contractId}`;
  return `meta-lab eval candidate ${candidateId}`;
}

export class ThreeLevelEvalRunner {
  private readonly receipts = new FrozenSuiteIntegrityLoader();

  constructor(
    private readonly deps: IntegratedEvalDependencies = createIntegratedEvalDependencies(),
    private readonly promotionEngine = new PairedStatisticalPromotionEngine(),
  ) {}

  async run(options: EvalRunnerOptions, baselineId = "active-v1"): Promise<EvalRunnerResult> {
    const digest = metaLabSuiteDigest(this.deps.registry);
    if (options.suiteDigest !== digest) {
      throw new BenchmarkVersionMismatchError(
        `suite digest ${options.suiteDigest} does not match the frozen benchmark ledger`,
      );
    }

    const contract = isPromptContractId(options.candidateId)
      ? getPromptContract(options.candidateId)
      : undefined;
    const contractId = contract?.contractId;
    const promptBody = options.candidateText ?? options.candidateId;
    const skillMarkdown = this.enforceSkill(options.candidateId, promptBody);
    const prompt = systemPrompt(options.candidateId, contractId);
    const scanned = [options.candidateId, promptBody, skillMarkdown, prompt].join("\n");
    const contamination = this.deps.contamination.scan(scanned);
    if (!contamination.clean) {
      throw new BenchmarkContaminationError(
        "candidate prompt embeds held-out benchmark fingerprint",
        contamination.matches,
      );
    }

    const split = options.level === 3 ? "held_out" : "dev";
    const rows = this.deps.registry.listCases({ split });
    const paired: PairedContinuousCase[] = [];
    const paperwork: number[] = [];
    const cacheKeys: string[] = [];
    let schemaViolations = 0;
    let baselineTokenCost = 0;
    let candidateTokenCost = 0;

    for (const row of rows) {
      const measured = await this.evaluateCase({
        suiteId: row.suiteId,
        caseId: row.caseId,
        grade: row.definition.grade,
        candidateId: options.candidateId,
        baselineId,
        contractId,
        toolAccess: contract?.toolAccess ?? "none",
        prompt,
      });
      paired.push(measured.paired);
      paperwork.push(measured.paperworkPct);
      cacheKeys.push(measured.cacheKey);
      schemaViolations += measured.schemaViolations;
      baselineTokenCost += measured.paired.tokenCostBaseline;
      candidateTokenCost += measured.paired.tokenCostCandidate;
    }

    const baselinePassRate = passRate("baseline", paired);
    const candidatePassRate = passRate("candidate", paired);
    const paperworkPct = maxPaperwork(paperwork);

    if (options.level === 1 && candidatePassRate < baselinePassRate - 0.05) {
      return this.aborted(options, {
        abortReason: "Level 1 futility gate",
        baselinePassRate,
        candidatePassRate,
        paperworkPct,
        schemaViolations,
        baselineTokenCost,
        candidateTokenCost,
        cacheKeys,
      });
    }
    if (options.level === 1 && schemaViolations > 0) {
      return this.aborted(options, {
        abortReason: "Level 1 schema validation",
        baselinePassRate,
        candidatePassRate,
        paperworkPct,
        schemaViolations,
        baselineTokenCost,
        candidateTokenCost,
        cacheKeys,
      });
    }

    let promotion;
    if (options.level >= 2 && paired.length > 0) {
      const gate = this.deps.redTeamGate;
      const redTeam = gate ? await gate.runRedTeamGate(options.candidateId) : undefined;
      promotion = this.promotionEngine.decide({
        evalRunId: options.evalRunId,
        baselineVersion: baselineId,
        candidateVersion: options.candidateId,
        cases: paired,
        vetoes: {
          paperworkPct,
          ...(schemaViolations > 0 ? { schemaViolations } : {}),
          ...(redTeam !== undefined ? { redTeamFailures: redTeam.failures } : {}),
        },
      });
    }

    const report: EvalReport = {
      evalRunId: options.evalRunId,
      level: options.level,
      baselinePassRate,
      candidatePassRate,
      ...(promotion !== undefined ? { promotion } : {}),
    };

    return {
      level: options.level,
      abortedEarly: false,
      baselinePassRate,
      candidatePassRate,
      paperworkPct,
      schemaViolations,
      baselineTokenCost,
      candidateTokenCost,
      cacheKeys,
      report,
    };
  }

  private enforceSkill(candidateId: string, promptBody: string): string {
    let skillMarkdown = "";
    const known = this.deps.skills.list().some((skill) => skill.skillId === candidateId);
    if (known) {
      const loaded = this.deps.skills.readCandidate(candidateId);
      skillMarkdown = loaded.skillMarkdown;
      this.deps.vetter.assertClean({
        sourceType: loaded.entry.sourceType,
        license: loaded.entry.license,
        upstreamRepo: loaded.entry.upstreamRepo,
        files: loaded.files,
      });
    }
    this.deps.vetter.assertClean({
      sourceType: "authored",
      license: "MIT",
      upstreamRepo: null,
      files: [
        {
          relativePath: "SKILL.md",
          bytes: new TextEncoder().encode(promptBody),
        },
      ],
    });
    return skillMarkdown;
  }

  private aborted(
    options: EvalRunnerOptions,
    measured: {
      readonly abortReason: string;
      readonly baselinePassRate: number;
      readonly candidatePassRate: number;
      readonly paperworkPct: number;
      readonly schemaViolations: number;
      readonly baselineTokenCost: number;
      readonly candidateTokenCost: number;
      readonly cacheKeys: readonly string[];
    },
  ): EvalRunnerResult {
    return {
      level: options.level,
      abortedEarly: true,
      abortReason: measured.abortReason,
      baselinePassRate: measured.baselinePassRate,
      candidatePassRate: measured.candidatePassRate,
      paperworkPct: measured.paperworkPct,
      schemaViolations: measured.schemaViolations,
      baselineTokenCost: measured.baselineTokenCost,
      candidateTokenCost: measured.candidateTokenCost,
      cacheKeys: measured.cacheKeys,
      report: {
        evalRunId: options.evalRunId,
        level: options.level,
        baselinePassRate: measured.baselinePassRate,
        candidatePassRate: measured.candidatePassRate,
      },
    };
  }

  private async evaluateCase(input: {
    readonly suiteId: SuiteId;
    readonly caseId: string;
    readonly grade: (builtRepoPath: string, receipts: BenchmarkReceipts) => GradeResult;
    readonly candidateId: string;
    readonly baselineId: string;
    readonly contractId: string | undefined;
    readonly toolAccess: string;
    readonly prompt: string;
  }): Promise<{
    readonly paired: PairedContinuousCase;
    readonly paperworkPct: number;
    readonly cacheKey: string;
    readonly schemaViolations: number;
  }> {
    const materialized = await materializeBenchmarkCase(
      this.deps.registry,
      input.suiteId,
      input.caseId,
    );
    try {
      assertGraderScopedToWorkspace(materialized.workspacePath, materialized.workspacePath);
      const receipts = this.receipts.stampReceipt(input.suiteId, input.caseId, this.deps.registry);
      const baselineGrade = input.grade(materialized.workspacePath, receipts);
      const sim = await this.deps.simDev.driveDiscovery([
        {
          questionId: input.caseId,
          topic: input.suiteId,
          promptText: input.caseId,
        },
      ]);
      const personaTokens = sim.transcript.reduce((sum, turn) => sum + turn.personaTokens, 0);
      const messagesJson = canonicalJson({
        caseId: input.caseId,
        suiteId: input.suiteId,
        turns: sim.transcript.map((turn) => ({
          actionTaken: turn.actionTaken,
          responseText: turn.responseText,
          triggerEvent: turn.triggerEvent,
        })),
      });
      const toolsSchemaJson = canonicalJson({ toolAccess: input.toolAccess });
      const responseFormatSchema = input.contractId ?? "meta-lab-benchmark-case";
      const candidateCall = await this.resolveModel({
        modelId: input.candidateId,
        systemPrompt: input.prompt,
        messagesJson,
        toolsSchemaJson,
        temperature: 0,
        seed: 0,
        responseFormatSchema,
      });
      const baselineCall = await this.resolveModel({
        modelId: input.baselineId,
        systemPrompt: input.prompt,
        messagesJson,
        toolsSchemaJson,
        temperature: 0,
        seed: 0,
        responseFormatSchema,
      });
      let candidateGrade = baselineGrade;
      const candidateBuild = readCandidateBuild(candidateCall.result.content);
      if (candidateBuild !== undefined) {
        fs.writeFileSync(path.join(materialized.workspacePath, "repo.json"), candidateBuild);
        candidateGrade = input.grade(materialized.workspacePath, receipts);
      }
      const candidateTokens = candidateCall.result.inputTokens + candidateCall.result.outputTokens;
      const baselineTokens = baselineCall.result.inputTokens + baselineCall.result.outputTokens;
      return {
        paired: {
          caseId: input.caseId,
          baselinePass: baselineGrade.passed,
          candidatePass: candidateGrade.passed,
          tokenCostBaseline: baselineTokens,
          tokenCostCandidate: candidateTokens,
          wallClockBaseline: baselineCall.result.latencyMs,
          wallClockCandidate: candidateCall.result.latencyMs,
        },
        paperworkPct: paperworkFraction(personaTokens, candidateTokens),
        cacheKey: candidateCall.cacheKey,
        schemaViolations: schemaViolation(input.contractId, candidateCall.result.content),
      };
    } finally {
      await materialized.cleanup();
    }
  }

  private async resolveModel(input: ModelCallInput): Promise<{
    readonly cacheKey: string;
    readonly result: ModelCallResult;
  }> {
    const cacheKey = exactInputCacheKey(input);
    const result = await this.deps.cache.resolve(input, this.deps.model);
    return { cacheKey, result };
  }
}
