
import crypto from "node:crypto";
import { describeError } from "../diagnostics/describe-error.js";
import {
  bindKnowledgeGraph,
  type KnowledgeGraphRepo,
  type NodeRecord,
  type ProjectStateDb,
} from "@ef-harness/db";
import {
  ReadinessCalculator,
  parseDecisionFields,
  toDecisionNodeFields,
} from "@ef-harness/discovery";
import type { DiscoveryQuestionCard, DiscoveryReadiness } from "@ef-harness/shared-contracts";
import {
  LocalReadinessCalculator,
  MatrixGeneratorRegistry,
  OrderedCellFillerPipeline,
  ScopedRuleCollapser,
  SpecCellFiller,
  SpecMatrixGenerator,
  openFillerStateDb,
  type ArchitecturalConstraint,
  type CatalogRuleEntry,
  type CellOutcome,
  type FillBasis,
  type FillMetrics,
  type MaterializedRequirement,
  type MatrixId,
  type OpenCell,
  type ReadinessSnapshot,
  type ScheduleSolveResult,
  type SettledBasis,
  type SettledProjectGraph,
  type SpecExpanderModel,
  type TouchesTag,
  type UniversalRule,
} from "@ef-harness/spec-expansion";
import type { LiveActivityEvent } from "../diagnostics/live-activity.js";
import type { ModelGateway } from "../models/model-gateway.js";
import {
  asRecord,
  featureNodeId,
  hasValidDecisionBasis,
  parseConstraintsList,
  toRecordedSettledBasis,
  withReadinessShim,
} from "./spec-expansion-support.js";
import type { ProductPlan } from "@ef-harness/planner";
import { extractDomainOutline, readDeveloperTurnsText, type DomainExpansionOutline } from "./spec-expansion-domain-outline.js";
import {
  buildSettledProjectGraph,
  resolveProjectTitle,
  syncMaterializedSpecNodes,
} from "./spec-expansion-project-graph.js";
import { modelAnswerConflicts } from "./answer-model-check.js";
import { deriveCriterionId, runPreModelContradictions } from "./spec-expansion-contradictions.js";
import {
  buildExpandedReadinessCounts,
  buildFillerDecisions,
  buildOpenCells,
  collectMissingCells,
  persistExpandedCellOutcomes,
  preparePass3Model,
  summarizeMatrices,
  toCellSummaries,
} from "./spec-expansion-cells.js";
import { pruneUnreachableStatuses } from "./spec-expansion-reachable.js";
export { extractDomainOutline } from "./spec-expansion-domain-outline.js";
export {
  entitiesFromDecisions,
  inferFallbackEntities,
  inferTitleFromText,
  paymentsExcludedBySettledDecision,
} from "./spec-expansion-project-graph.js";
export { buildConcreteEarsForCell } from "./spec-expansion-cells.js";

const META_EXPANDED_SPEC = "spec_expansion_artifact";
const META_EXPANDED_MATRICES = "spec_expansion_matrices";
const META_EXPANDED_READINESS = "spec_expansion_readiness";
const META_EXPANDED_DEGRADED = "spec_expansion_degraded";
const META_EXPANSION_STATUS = "spec_expansion_status";
const META_EXPANSION_REOPEN_CRITERION = "spec_expansion_reopen_criterion";

export type ProjectProfile = SettledProjectGraph["profile"];
export type StateTransition = SettledProjectGraph["transitions"][number];

export interface SpecExpansionMatrixSummary {
  readonly matrixId: MatrixId;
  readonly title: string;
  readonly active: boolean;
  readonly skippedReason: string | null;
  readonly cellCount: number;
  readonly filledCount: number;
  readonly notApplicableCount: number;
  readonly openCount: number;
}

export interface SpecExpansionCellSummary {
  readonly cellId: string;
  readonly matrixId: string;
  readonly subject: string;
  readonly title: string;
  readonly basis: FillBasis | null;
  readonly pass: 1 | 2 | 3 | null;
  readonly disposition: CellOutcome["disposition"];
  readonly earsText: string | null;
  readonly oracleSketch: string | null;
  readonly requirementId: string | null;
  readonly sourceIds: readonly string[];
}

export interface ExpandedDecisionRecord {
  readonly id: string;
  readonly criterionId: string;
  readonly title: string;
  readonly value: string;
  readonly basis: SettledBasis;
  readonly specNodeId: string;
}

export interface SpecExpansionConflict {
  readonly id: string;
  readonly layer: number;
  readonly nodeIds: readonly string[];
  readonly criterionIds: readonly string[];
  readonly plainEnglishConflict: string;
  readonly concreteCounterexample: string;
  readonly resolutionOptions: readonly string[];
}

export interface MissingSpecCell {
  readonly cellId: string;
  readonly matrixId: string;
  readonly criterionId: string;
  readonly reason: string;
}

export interface ExpandedSpecArtifact {
  readonly workItemId: string;
  readonly projectId: string;
  readonly title: string;
  readonly profile: ProjectProfile;
  readonly touches: readonly TouchesTag[];
  readonly decisions: readonly ExpandedDecisionRecord[];
  readonly cells: readonly SpecExpansionCellSummary[];
  readonly rules: readonly UniversalRule[];
  readonly requirements: readonly MaterializedRequirement[];
  readonly fillMetrics: FillMetrics;
  readonly z3Backend: ScheduleSolveResult["backend"];
  readonly z3Status: ScheduleSolveResult["status"];
  /** Roles, records, screens and states the domain outline found, for the product plan. */
  readonly domainOutline?: Pick<DomainExpansionOutline, "projectTitle" | "productKind" | "roles" | "entities" | "screens" | "states">;
  /** Set by the orchestrator after spec expansion. With it, requirements come from the plan. */
  readonly productPlan?: ProductPlan;
}

export type SpecExpansionResult =
  | {
      readonly status: "reopen_discovery";
      readonly criterionId: string;
      readonly reason: string;
      readonly conflicts: readonly SpecExpansionConflict[];
      readonly missingCells: readonly MissingSpecCell[];
      readonly questionCard: DiscoveryQuestionCard;
    }
  | {
      readonly status: "complete";
      readonly expandedSpec: ExpandedSpecArtifact;
      readonly matrices: readonly SpecExpansionMatrixSummary[];
      readonly readiness: ReadinessSnapshot;
      /** Parts that fell back to a lower-quality default (for example `domain_outline`). Empty when nothing degraded. */
      readonly degraded: readonly string[];
    };

export interface SpecExpansionStageOptions {
  readonly disableZ3Wasm?: boolean;
  readonly z3TimeoutMs?: number;
  readonly model?: SpecExpanderModel;
  readonly modelGateway?: ModelGateway;
  readonly now?: () => number;
  readonly onActivity?: (event: LiveActivityEvent, opts?: { readonly ephemeral?: boolean }) => void;
  readonly onLog?: (level: "info" | "warn" | "error", msg: string, fields: Record<string, unknown>) => void;
}

export interface SpecExpansionRunInput {
  readonly stateDb: ProjectStateDb;
  readonly workItemId: string;
  readonly projectId?: string;
  readonly title?: string;
  readonly discoveryReadiness?: DiscoveryReadiness | null;
  readonly catalogRules?: readonly CatalogRuleEntry[];
  readonly constraints?: readonly ArchitecturalConstraint[];
  readonly extraOpenCells?: readonly OpenCell[];
  readonly model?: SpecExpanderModel;
  readonly modelGateway?: ModelGateway;
  readonly disableZ3Wasm?: boolean;
  readonly z3TimeoutMs?: number;
}

export interface ParsedDecisionInfo {
  readonly nodeId: string;
  readonly criterionId: string;
  readonly title: string;
  readonly text: string;
  readonly status: string;
  readonly value: string | null;
  readonly rawBasis: string | null;
  readonly groupId: string | null;
  readonly selectedOptionId: string | null;
  readonly workItemId: string | null;
  readonly constraints: readonly ArchitecturalConstraint[];
}

/**
 * Phase 5: Spec Expansion & Z3 Contradictions.
 * Expands settled discovery decisions into matrices, runs deterministic + Z3 WASM
 * contradiction checking before any model call, computes expanded readiness via
 * `LocalReadinessCalculator`, and either reopens discovery on an exact criterion
 * or persists the expanded spec into `state.db`.
 */
export class SpecExpansionStage {
  private readonly defaultDisableZ3Wasm: boolean;
  private readonly defaultZ3TimeoutMs: number | undefined;
  private readonly defaultModel: SpecExpanderModel | undefined;
  private readonly defaultModelGateway: ModelGateway | undefined;
  private readonly now: () => number;
  private readonly onActivity: SpecExpansionStageOptions["onActivity"];
  private readonly onLog: SpecExpansionStageOptions["onLog"];

  constructor(options: SpecExpansionStageOptions = {}) {
    this.defaultDisableZ3Wasm = options.disableZ3Wasm ?? false;
    this.defaultZ3TimeoutMs = options.z3TimeoutMs;
    this.defaultModel = options.model;
    this.defaultModelGateway = options.modelGateway;
    this.now = options.now ?? (() => Date.now());
    this.onActivity = options.onActivity;
    this.onLog = options.onLog;
  }

  async run(input: SpecExpansionRunInput): Promise<SpecExpansionResult> {
    void this.onActivity;
    const projectId = input.projectId ?? input.stateDb.projectId;
    const rawTitle = input.title?.trim() || input.stateDb.getMeta("project_title") || input.workItemId;
    const repo = bindKnowledgeGraph(input.stateDb);

    // 1. Entry gate: discovery scoped readiness must pass.
    const gateFailure = checkDiscoveryEntryGate(input.stateDb, input.workItemId, input.discoveryReadiness);
    if (gateFailure) {
      return persistReopenState(input.stateDb, gateFailure, this.now());
    }

    // 2. Inspect decision nodes for valid recorded bases (explicit, derived, delegated).
    const decisions = collectWorkItemDecisions(repo, input.workItemId);
    if (decisions.length === 0) {
      return persistReopenState(
        input.stateDb,
        {
          criterionId: "product.purpose",
          reason: `No settled discovery decisions found for work item ${input.workItemId}.`,
          conflicts: [],
          missingCells: [
            {
              cellId: `decision:${input.workItemId}:product.purpose`,
              matrixId: "M01",
              criterionId: "product.purpose",
              reason: "No settled discovery decisions exist.",
            },
          ],
        },
        this.now(),
      );
    }

    const invalidBasisDecision = decisions.find((decision) => !hasValidDecisionBasis(decision));
    if (invalidBasisDecision) {
      const reason =
        invalidBasisDecision.status === "conflict"
          ? `Decision ${invalidBasisDecision.criterionId} is in conflict and must be resolved in discovery.`
          : `Decision ${invalidBasisDecision.criterionId} lacks a valid settled basis (basis=${String(invalidBasisDecision.rawBasis)}, status=${invalidBasisDecision.status}).`;
      return persistReopenState(
        input.stateDb,
        {
          criterionId: invalidBasisDecision.criterionId,
          reason,
          conflicts: [],
          missingCells: [
            {
              cellId: invalidBasisDecision.nodeId,
              matrixId: "M01",
              criterionId: invalidBasisDecision.criterionId,
              reason,
            },
          ],
        },
        this.now(),
      );
    }

    // 3. Extract real domain entities/screens/roles/title from transcript + decisions, then build SettledProjectGraph.
    const developerTurnsText = readDeveloperTurnsText(input.stateDb);
    const modelGateway = input.modelGateway ?? this.defaultModelGateway;
    const degraded: string[] = [];
    const domainOutline = await extractDomainOutline({
      title: rawTitle,
      decisions,
      developerTurnsText,
      modelGateway,
      onDegraded: (part, error) => {
        degraded.push(part);
        this.onLog?.("warn", "spec-expansion-stage.extract_domain_outline.failed", error === undefined ? { part } : { part, ...describeError(error) });
      },
    });
    const title = resolveProjectTitle(input.stateDb, input.workItemId, rawTitle, domainOutline, decisions, developerTurnsText);

    const settledDecisions: ExpandedDecisionRecord[] = decisions.map((decision) => ({
      id: decision.nodeId,
      criterionId: decision.criterionId,
      title: decision.title,
      value: decision.value ?? decision.text,
      basis: toRecordedSettledBasis(decision.rawBasis),
      specNodeId: `spec:${input.workItemId}:${decision.criterionId}`,
    }));

    const graph = buildSettledProjectGraph(
      projectId,
      input.workItemId,
      title,
      decisions,
      developerTurnsText,
      domainOutline,
    );
    const registry = new MatrixGeneratorRegistry();
    const collapser = new ScopedRuleCollapser();
    const said = [developerTurnsText, ...decisions.map((decision) => decision.value ?? decision.text)].join("\n");
    const generationRun = pruneUnreachableStatuses(registry.generate(graph), graph, said);
    const collapsed = collapser.collapse(generationRun);

    const matrixGen = new SpecMatrixGenerator(input.stateDb);
    matrixGen.generateMatrices(input.workItemId, graph, generationRun);
    const cellFiller = new SpecCellFiller(input.stateDb);
    cellFiller.materialize(input.workItemId);
    syncMaterializedSpecNodes(repo, input.workItemId, decisions);

    // 4. Run deterministic + Z3 WASM contradiction checking BEFORE any model call.
    const disableWasm = input.disableZ3Wasm ?? this.defaultDisableZ3Wasm;
    const z3TimeoutMs = input.z3TimeoutMs ?? this.defaultZ3TimeoutMs;
    const contradictionCheck = await runPreModelContradictions({
      stateDb: input.stateDb,
      repo,
      workItemId: input.workItemId,
      decisions,
      matrixCells: matrixGen.listCells(input.workItemId),
      requirements: matrixGen.listMaterializedRequirements(input.workItemId),
      catalogRules: input.catalogRules ?? [],
      extraConstraints: input.constraints ?? [],
      disableWasm,
      ...(z3TimeoutMs !== undefined ? { timeoutMs: z3TimeoutMs } : {}),
    });

    if (contradictionCheck.conflicts.length > 0) {
      const primary = contradictionCheck.conflicts[0]!;
      const criterionId = primary.criterionIds[0] ?? deriveCriterionId(primary.nodeIds[0] ?? "product.purpose", decisions);
      return persistReopenState(
        input.stateDb,
        {
          criterionId,
          reason: primary.plainEnglishConflict,
          conflicts: contradictionCheck.conflicts,
          missingCells: [],
        },
        this.now(),
      );
    }

    // 4b. The keyword rules found nothing: one model read of the answers catches wording they do not know.
    const modelFound = await modelAnswerConflicts({
      stateDb: input.stateDb,
      decisions,
      modelGateway,
      onFailed: (error) => this.onLog?.("warn", "spec-expansion-stage.answer_check.failed", describeError(error)),
    });
    const clash = modelFound[0];
    if (clash) {
      return persistReopenState(
        input.stateDb,
        { criterionId: clash.criterionIds[0]!, reason: clash.plainEnglishConflict, conflicts: modelFound, missingCells: [] },
        this.now(),
      );
    }

    // 5. Fill matrix cells via OrderedCellFillerPipeline (Pass 1 decisions/rules -> Pass 2 UP -> optional Pass 3).
    const openCells = buildOpenCells(generationRun.rawCells, graph, input.extraOpenCells ?? []);
    const fillerDecisions = buildFillerDecisions(decisions, openCells, graph);
    const chosenOptions = decisions
      .filter((d) => d.selectedOptionId !== null)
      .map((d) => ({ questionId: d.criterionId, optionId: d.selectedOptionId! }));

    const model = input.model ?? this.defaultModel;
    const pass3Model = await preparePass3Model(openCells, fillerDecisions, model, modelGateway);

    const fillerDb = openFillerStateDb();
    let fillerResult;
    try {
      const pipeline = new OrderedCellFillerPipeline();
      fillerResult = pipeline.run({
        cells: openCells,
        decisions: fillerDecisions,
        graph: fillerDb,
        model: pass3Model,
        chosenOptions,
        featureTitles: { [featureNodeId(input.workItemId)]: title },
      });
    } finally {
      fillerDb.close();
    }

    // Check for any missing basis, escalated must-ask, or needs_review cells.
    const missingCells = collectMissingCells(fillerResult.outcomes, decisions, openCells);
    if (missingCells.length > 0) {
      const firstMissing = missingCells[0]!;
      return persistReopenState(
        input.stateDb,
        {
          criterionId: firstMissing.criterionId,
          reason: firstMissing.reason,
          conflicts: [],
          missingCells,
        },
        this.now(),
      );
    }

    // 6. Compute expanded readiness via LocalReadinessCalculator.
    const readinessCounts = buildExpandedReadinessCounts(fillerResult.outcomes, decisions);
    const readiness = new LocalReadinessCalculator().calculate(readinessCounts);
    if (!readiness.isReadyToPlan) {
      const fallbackCriterion = decisions[0]?.criterionId ?? "product.purpose";
      return persistReopenState(
        input.stateDb,
        {
          criterionId: fallbackCriterion,
          reason: "Expanded spec readiness did not pass LocalReadinessCalculator.",
          conflicts: [],
          missingCells: [],
        },
        this.now(),
      );
    }

    // 7. Persist filled spec cell summaries and expanded spec artifacts into state.db.
    const cellSummaries = toCellSummaries(openCells, fillerResult.outcomes);
    persistExpandedCellOutcomes(repo, input.workItemId, cellSummaries);

    const requirements = matrixGen.listMaterializedRequirements(input.workItemId);
    const matrices = summarizeMatrices(generationRun.applicability, generationRun.rawCells, fillerResult.outcomes);
    const expandedSpec: ExpandedSpecArtifact = {
      workItemId: input.workItemId,
      projectId,
      title,
      profile: graph.profile,
      touches: graph.touches,
      decisions: settledDecisions,
      cells: cellSummaries,
      rules: collapsed.rules,
      requirements,
      fillMetrics: fillerResult.metrics,
      z3Backend: contradictionCheck.z3Result.backend,
      z3Status: contradictionCheck.z3Result.status,
      ...(domainOutline
        ? { domainOutline: { projectTitle: domainOutline.projectTitle, ...(domainOutline.productKind ? { productKind: domainOutline.productKind } : {}), roles: domainOutline.roles, entities: domainOutline.entities, screens: domainOutline.screens, states: domainOutline.states } }
        : {}),
    };

    input.stateDb.setMeta(META_EXPANSION_STATUS, "complete");
    input.stateDb.setMeta(META_EXPANSION_REOPEN_CRITERION, "");
    input.stateDb.setMeta(META_EXPANDED_SPEC, JSON.stringify(expandedSpec));
    input.stateDb.setMeta(META_EXPANDED_MATRICES, JSON.stringify(matrices));
    input.stateDb.setMeta(META_EXPANDED_READINESS, JSON.stringify(readiness));

    if (degraded.length > 0) input.stateDb.setMeta(META_EXPANDED_DEGRADED, JSON.stringify(degraded));
    return {
      status: "complete",
      expandedSpec,
      matrices,
      readiness,
      degraded,
    };
  }
}

/**
 * Reads previously persisted spec expansion artifacts from `state.db`.
 */
export function readPersistedExpandedSpec(stateDb: ProjectStateDb): {
  readonly expandedSpec: ExpandedSpecArtifact;
  readonly matrices: readonly SpecExpansionMatrixSummary[];
  readonly readiness: ReadinessSnapshot;
} | null {
  const specRaw = stateDb.getMeta(META_EXPANDED_SPEC);
  const matricesRaw = stateDb.getMeta(META_EXPANDED_MATRICES);
  const readinessRaw = stateDb.getMeta(META_EXPANDED_READINESS);
  if (!specRaw || !matricesRaw || !readinessRaw) return null;
  try {
    return {
      expandedSpec: JSON.parse(specRaw) as ExpandedSpecArtifact,
      matrices: JSON.parse(matricesRaw) as SpecExpansionMatrixSummary[],
      readiness: JSON.parse(readinessRaw) as ReadinessSnapshot,
    };
  } catch {
    // A torn or older meta row reads as "nothing persisted"; callers then run the stage again.
    return null;
  }
}

interface ReopenInput {
  readonly criterionId: string;
  readonly reason: string;
  readonly conflicts: readonly SpecExpansionConflict[];
  readonly missingCells: readonly MissingSpecCell[];
}

function findDecisionIdForCriterion(stateDb: ProjectStateDb, criterionId: string): string | null {
  try {
    const row = stateDb.writer.get(
      "SELECT id FROM nodes WHERE kind = 'decision' AND json_extract(fields, '$.criterion') = ? LIMIT 1",
      [criterionId],
    ) as { id?: unknown } | undefined;
    return typeof row?.id === "string" && row.id.length > 0 ? row.id : null;
  } catch {
    // Isolated fixtures may lack the nodes table or the json_extract column; no decision id then.
    return null;
  }
}

function persistReopenState(
  stateDb: ProjectStateDb,
  input: ReopenInput,
  nowMs: number,
): Extract<SpecExpansionResult, { readonly status: "reopen_discovery" }> {
  const realDecisionId = findDecisionIdForCriterion(stateDb, input.criterionId);
  const questionCard = buildReopenQuestionCard(input, nowMs, realDecisionId);
  stateDb.setMeta(META_EXPANSION_STATUS, "reopen_discovery");
  stateDb.setMeta(META_EXPANSION_REOPEN_CRITERION, input.criterionId);
  return {
    status: "reopen_discovery",
    criterionId: input.criterionId,
    reason: input.reason,
    conflicts: input.conflicts,
    missingCells: input.missingCells,
    questionCard,
  };
}

function buildReopenQuestionCard(
  input: ReopenInput,
  nowMs: number,
  realDecisionId: string | null = null,
): DiscoveryQuestionCard {
  const conflict = input.conflicts[0];
  const options = conflict
    ? conflict.resolutionOptions.map((label, index) => ({
        id: `resolve_${String(index + 1)}`,
        label: label.slice(0, 120),
        recommended: index === 0,
      }))
    : [
        { id: "clarify_explicit", label: "Specify an explicit value", recommended: true },
        { id: "use_recommended_default", label: "Use recommended default", recommended: false },
      ];
  return {
    batchId: `reopen-${String(nowMs)}-${crypto.randomUUID().slice(0, 6)}`,
    cursor: 0,
    status: "open",
    questions: [
      {
        decisionId: realDecisionId ?? `decision:reopen:${input.criterionId}`,
        questionId: `Q-REOPEN-${input.criterionId.replaceAll(".", "-")}`,
        criterionId: input.criterionId,
        text: input.reason,
        whyAsking: conflict
          ? `Spec expansion detected a contradiction: ${conflict.concreteCounterexample}`
          : "Spec expansion found an unsettled or missing basis for this criterion.",
        status: conflict ? "conflict" : "open",
        options,
        optionsVersion: 1,
        rephrased: false,
        offerDefaultOrDefer: false,
        mustAsk: true,
      },
    ],
  };
}

function checkDiscoveryEntryGate(
  stateDb: ProjectStateDb,
  workItemId: string,
  provided?: DiscoveryReadiness | null,
): ReopenInput | null {
  if (provided) {
    if (provided.canStart.ready) return null;
    const blocker = provided.canStart.blockers[0];
    const criterionId = blocker?.criterionId ?? "product.purpose";
    return {
      criterionId,
      reason: `Discovery readiness is not ready: ${provided.canStart.headline}`,
      conflicts: [],
      missingCells: blocker
        ? [
            {
              cellId: blocker.decisionId,
              matrixId: "M01",
              criterionId: blocker.criterionId,
              reason: `Blocker kind: ${blocker.kind}`,
            },
          ]
        : [],
    };
  }

  const report = withReadinessShim(stateDb, (db) => new ReadinessCalculator(db).project(workItemId));
  if (report.counts.activeDenominator > 0 && !report.isReadyToPlan) {
    const blocker =
      report.drilldown.conflicts[0] ??
      report.drilldown.mustAsk[0] ??
      report.drilldown.openStandard[0] ??
      report.drilldown.pendingVerification[0] ??
      report.drilldown.blockedByPrereqScope[0];
    const criterionId = blocker?.criterionId ?? "product.purpose";
    return {
      criterionId,
      reason: `Discovery readiness is not ready: ${report.headline}`,
      conflicts: [],
      missingCells: blocker
        ? [
            {
              cellId: blocker.decisionId,
              matrixId: "M01",
              criterionId: blocker.criterionId,
              reason: `Discovery readiness blocker: ${report.headline}`,
            },
          ]
        : [],
    };
  }
  return null;
}

function collectWorkItemDecisions(repo: KnowledgeGraphRepo, workItemId: string): ParsedDecisionInfo[] {
  const rev = repo.currentRevision();
  const nodes: NodeRecord[] = [];
  let after: string | undefined;
  for (;;) {
    const page = repo.getSnapshotAsOf(rev, after === undefined ? { limit: 200 } : { limit: 200, nodeAfter: after });
    for (const row of page.nodes) {
      const full = repo.getNode(row.id);
      if (full && full.kind === "decision" && full.status !== "retired" && full.status !== "superseded") {
        nodes.push(full);
      }
    }
    if (!page.hasMoreNodes || page.nodesNextCursor === null) break;
    after = page.nodesNextCursor;
  }

  const out: ParsedDecisionInfo[] = [];
  for (const node of nodes) {
    const fields = asRecord(node.fields);
    if (!fields) continue;
    const wi = typeof fields.work_item === "string" ? fields.work_item : typeof fields.workItemId === "string" ? fields.workItemId : null;
    if (wi !== null && wi !== workItemId) continue;

    let criterionId =
      typeof fields.criterionId === "string" && fields.criterionId.length > 0
        ? fields.criterionId
        : typeof fields.criterion === "string" && fields.criterion.length > 0
          ? fields.criterion
          : "";
    if (!criterionId) continue;

    let status = typeof fields.status === "string" ? fields.status : "open";
    let value = typeof fields.value === "string" ? fields.value : null;
    let rawBasis = typeof fields.basis === "string" ? fields.basis : node.basis;
    let groupId = typeof fields.groupId === "string" ? fields.groupId : null;
    let selectedOptionId = typeof fields.selectedOptionId === "string" ? fields.selectedOptionId : null;

    try {
      const parsed = parseDecisionFields(fields);
      const shaped = toDecisionNodeFields(parsed);
      criterionId = shaped.criterionId;
      status = parsed.status;
      value = typeof shaped.value === "string" ? shaped.value : value;
      rawBasis = shaped.basis ?? rawBasis;
      groupId = shaped.groupId ?? groupId;
      selectedOptionId = shaped.selectedOptionId ?? selectedOptionId;
    } catch {
      // Keep raw extracted fields so invalid/missing basis is detected explicitly below.
    }

    out.push({
      nodeId: node.id,
      criterionId,
      title: node.title,
      text: node.text,
      status,
      value,
      rawBasis,
      groupId,
      selectedOptionId,
      workItemId: wi,
      constraints: parseConstraintsList(fields.constraints),
    });
  }

  out.sort((left, right) => left.criterionId.localeCompare(right.criterionId));
  return out;
}
