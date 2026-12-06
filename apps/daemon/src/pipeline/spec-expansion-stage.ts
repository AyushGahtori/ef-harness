import crypto from "node:crypto";
import { describeError } from "../diagnostics/describe-error.js";
import {
  bindKnowledgeGraph,
  type EdgeCreate,
  type KnowledgeGraphRepo,
  type NodeCreate,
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
  CatalogRuleChecker,
  FiveLayerContradictionChecker,
  FiveLayerContradictionEngine,
  InMemoryContradictionStore,
  LocalReadinessCalculator,
  MATRIX_CATALOG,
  MATRIX_IDS,
  MatrixGeneratorRegistry,
  OrderedCellFillerPipeline,
  ScopedRuleCollapser,
  SpecCellFiller,
  SpecMatrixGenerator,
  hashParts,
  isTouchesTag,
  openFillerStateDb,
  readyReadiness,
  releaseSpecExpansionZ3,
  solveSchedule,
  type ArchitecturalConstraint,
  type AxisNode,
  type CatalogRuleEntry,
  type CellOutcome,
  type ContradictionCheckModel,
  type ContradictionReport,
  type FillBasis,
  type FillMetrics,
  type MaterializedRequirement,
  type MatrixCellRecord,
  type MatrixId,
  type OpenCell,
  type RawMatrixCell,
  type ReadinessCounts,
  type ReadinessSnapshot,
  type ScheduleClaim,
  type ScheduleSolveResult,
  type SettledBasis,
  type SettledDecision,
  type SettledProjectGraph,
  type SpecExpanderModel,
  type TouchesTag,
  type UniversalRule,
} from "@ef-harness/spec-expansion";
import type { LiveActivityEvent } from "../diagnostics/live-activity.js";
import type { ModelGateway } from "../models/model-gateway.js";

const META_EXPANDED_SPEC = "spec_expansion_artifact";
const META_EXPANDED_MATRICES = "spec_expansion_matrices";
const META_EXPANDED_READINESS = "spec_expansion_readiness";
const META_EXPANDED_DEGRADED = "spec_expansion_degraded";
const META_EXPANSION_STATUS = "spec_expansion_status";
const META_EXPANSION_REOPEN_CRITERION = "spec_expansion_reopen_criterion";

const VALID_SETTLED_BASES = new Set<string>(["explicit", "derived", "delegated", "defaulted", "observed"]);

type ProjectProfile = SettledProjectGraph["profile"];
type StateTransition = SettledProjectGraph["transitions"][number];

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

const QUIET_CONTRADICTION_MODEL: ContradictionCheckModel = {
  checkBatch: () => [],
};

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
    const generationRun = registry.generate(graph);
    const collapsed = collapser.collapse(generationRun);

    const matrixGen = new SpecMatrixGenerator(input.stateDb);
    matrixGen.generateMatrices(input.workItemId, graph);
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

function hasValidDecisionBasis(decision: ParsedDecisionInfo): boolean {
  if (decision.status === "deferred") return true;
  if (decision.status !== "settled") return false;
  if (decision.rawBasis === null || !VALID_SETTLED_BASES.has(decision.rawBasis)) return false;
  if (decision.value === null || decision.value.trim().length === 0) return false;
  return true;
}

function toRecordedSettledBasis(rawBasis: string | null): SettledBasis {
  if (rawBasis === "explicit" || rawBasis === "derived" || rawBasis === "delegated") {
    return rawBasis;
  }
  return "derived";
}

function featureNodeId(workItemId: string): string {
  const sanitized = workItemId.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
  return `feature.${sanitized || "project"}`;
}

interface DomainRoleSpec {
  readonly slug: string;
  readonly title: string;
  readonly admin: boolean;
  readonly unauthenticated: boolean;
}

interface DomainEntitySpec {
  readonly slug: string;
  readonly title: string;
  readonly personalData: boolean;
  readonly primaryField: string;
}

interface DomainScreenSpec {
  readonly slug: string;
  readonly title: string;
  readonly formInput: boolean;
}

interface DomainStateSpec {
  readonly slug: string;
  readonly title: string;
  readonly terminal: boolean;
}

interface DomainIntegrationSpec {
  readonly slug: string;
  readonly title: string;
}

interface DomainEndpointSpec {
  readonly slug: string;
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly path: string;
  readonly title: string;
}

interface DomainExpansionOutline {
  readonly projectTitle: string | null;
  readonly profile: ProjectProfile | null;
  readonly roles: readonly DomainRoleSpec[];
  readonly entities: readonly DomainEntitySpec[];
  readonly screens: readonly DomainScreenSpec[];
  readonly states: readonly DomainStateSpec[];
  readonly transitions: readonly { readonly fromSlug: string; readonly toSlug: string; readonly kind: "valid" }[];
  readonly integrations: readonly DomainIntegrationSpec[];
  readonly endpoints: readonly DomainEndpointSpec[];
  readonly extraTouches: readonly TouchesTag[];
}

const DOMAIN_SPEC_SYSTEM_PROMPT = `You are domain-spec@1. Extract the concrete domain model from the settled project decisions and developer messages.
Return ONLY a single strict JSON object with these exact top-level keys (no markdown fences, no commentary):
{
  "project_title": "Short 2-5 word product name (never 'Default Project')",
  "profile": "web_saas" | "backend_api" | "headless_cli",
  "roles": [{ "slug": "snake_case", "title": "Role Name", "admin": false, "unauthenticated": false }],
  "entities": [{ "slug": "snake_case", "title": "PascalCaseEntity", "personal_data": false, "primary_field": "name" }],
  "screens": [{ "slug": "snake_case", "title": "Screen Title", "form_input": false }],
  "states": [{ "slug": "snake_case", "title": "state_label", "terminal": false }],
  "transitions": [{ "from_slug": "state_slug", "to_slug": "state_slug", "kind": "valid" }],
  "integrations": [{ "slug": "snake_case", "title": "Adapter Title" }],
  "endpoints": [{ "slug": "snake_case", "method": "GET|POST|PUT|DELETE", "path": "/api/resource", "title": "Endpoint action" }],
  "extra_touches": ["valid_touches_tag"]
}
Rules:
- Use 2-4 concrete domain roles, 2-5 domain entities, 2-5 domain screens, 3-4 domain states with valid transitions between them, 2-6 HTTP endpoints for web_saas/backend_api, and 1-3 integrations.
- Valid extra_touches tags: payment, authn, authz, migration, external_api, inbound_webhook, destructive_write, scheduled_job, file_upload, personal_data, credentials, interactive_ui, route, form_input, user_content, scheduling, time_display, realtime_subscription, config_env.
- Strictly honor negative constraints: if free/local only or no payments is requested, NEVER include payments, subscriptions, billing, or payment touches.`;

function sanitizeSlug(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
  return cleaned.length > 0 ? cleaned : fallback;
}

function readDeveloperTurnsText(stateDb: ProjectStateDb): string {
  try {
    const rows = stateDb.writer.all(
      "SELECT text FROM turns WHERE author = 'developer' ORDER BY created_at ASC LIMIT 20",
    ) as Array<{ text?: unknown }>;
    return rows
      .map((row) => (typeof row.text === "string" ? row.text.trim() : ""))
      .filter((text) => text.length > 0)
      .join("\n");
  } catch {
    // Isolated fixtures may lack the turns table; an empty transcript is the documented default.
    return "";
  }
}

function parseDomainOutline(raw: unknown): DomainExpansionOutline | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;

  const projectTitle =
    typeof obj.project_title === "string" && obj.project_title.trim().length >= 2 && !isGenericTitle(obj.project_title)
      ? obj.project_title.trim().slice(0, 80)
      : null;

  const profile: ProjectProfile | null =
    obj.profile === "web_saas" || obj.profile === "backend_api" || obj.profile === "headless_cli"
      ? obj.profile
      : null;

  const roles: DomainRoleSpec[] = Array.isArray(obj.roles)
    ? obj.roles
        .slice(0, 5)
        .flatMap((entry, idx) => {
          if (!entry || typeof entry !== "object") return [];
          const r = entry as Record<string, unknown>;
          const title = typeof r.title === "string" ? r.title.trim().slice(0, 60) : "";
          if (!title) return [];
          return [
            {
              slug: sanitizeSlug(r.slug ?? title, `role_${String(idx + 1)}`),
              title,
              admin: r.admin === true,
              unauthenticated: r.unauthenticated === true,
            },
          ];
        })
    : [];

  const entities: DomainEntitySpec[] = Array.isArray(obj.entities)
    ? obj.entities
        .slice(0, 6)
        .flatMap((entry, idx) => {
          if (!entry || typeof entry !== "object") return [];
          const e = entry as Record<string, unknown>;
          const title = typeof e.title === "string" ? e.title.trim().slice(0, 60) : "";
          if (!title) return [];
          return [
            {
              slug: sanitizeSlug(e.slug ?? title, `entity_${String(idx + 1)}`),
              title,
              personalData: e.personal_data === true,
              primaryField: sanitizeSlug(e.primary_field, "name"),
            },
          ];
        })
    : [];

  const screens: DomainScreenSpec[] = Array.isArray(obj.screens)
    ? obj.screens
        .slice(0, 6)
        .flatMap((entry, idx) => {
          if (!entry || typeof entry !== "object") return [];
          const s = entry as Record<string, unknown>;
          const title = typeof s.title === "string" ? s.title.trim().slice(0, 80) : "";
          if (!title) return [];
          return [
            {
              slug: sanitizeSlug(s.slug ?? title, `screen_${String(idx + 1)}`),
              title,
              formInput: s.form_input === true,
            },
          ];
        })
    : [];

  const states: DomainStateSpec[] = Array.isArray(obj.states)
    ? obj.states
        .slice(0, 5)
        .flatMap((entry, idx) => {
          if (!entry || typeof entry !== "object") return [];
          const st = entry as Record<string, unknown>;
          const title = typeof st.title === "string" ? st.title.trim().slice(0, 40) : "";
          if (!title) return [];
          return [
            {
              slug: sanitizeSlug(st.slug ?? title, `state_${String(idx + 1)}`),
              title,
              terminal: st.terminal === true,
            },
          ];
        })
    : [];

  const stateSlugs = new Set(states.map((s) => s.slug));
  const transitions = Array.isArray(obj.transitions)
    ? obj.transitions.flatMap((entry) => {
        if (!entry || typeof entry !== "object") return [];
        const tr = entry as Record<string, unknown>;
        const fromSlug = sanitizeSlug(tr.from_slug, "");
        const toSlug = sanitizeSlug(tr.to_slug, "");
        if (!fromSlug || !toSlug || fromSlug === toSlug) return [];
        if (!stateSlugs.has(fromSlug) || !stateSlugs.has(toSlug)) return [];
        return [{ fromSlug, toSlug, kind: "valid" as const }];
      })
    : [];

  const integrations: DomainIntegrationSpec[] = Array.isArray(obj.integrations)
    ? obj.integrations
        .slice(0, 3)
        .flatMap((entry, idx) => {
          if (!entry || typeof entry !== "object") return [];
          const ig = entry as Record<string, unknown>;
          const title = typeof ig.title === "string" ? ig.title.trim().slice(0, 80) : "";
          if (!title) return [];
          return [{ slug: sanitizeSlug(ig.slug ?? title, `integration_${String(idx + 1)}`), title }];
        })
    : [];

  const endpoints: DomainEndpointSpec[] = Array.isArray(obj.endpoints)
    ? obj.endpoints
        .slice(0, 8)
        .flatMap((entry, idx) => {
          if (!entry || typeof entry !== "object") return [];
          const ep = entry as Record<string, unknown>;
          const rawMethod = typeof ep.method === "string" ? ep.method.trim().toUpperCase() : "GET";
          const method: DomainEndpointSpec["method"] =
            rawMethod === "POST" || rawMethod === "PUT" || rawMethod === "PATCH" || rawMethod === "DELETE"
              ? rawMethod
              : "GET";
          const rawPath = typeof ep.path === "string" && ep.path.trim().startsWith("/") ? ep.path.trim().slice(0, 80) : "";
          const title = typeof ep.title === "string" ? ep.title.trim().slice(0, 80) : rawPath;
          if (!rawPath || !title) return [];
          return [
            {
              slug: sanitizeSlug(ep.slug ?? `${method.toLowerCase()}_${rawPath}`, `endpoint_${String(idx + 1)}`),
              method,
              path: rawPath,
              title,
            },
          ];
        })
    : [];

  const extraTouches = Array.isArray(obj.extra_touches)
    ? obj.extra_touches.filter((tag): tag is TouchesTag => typeof tag === "string" && isTouchesTag(tag))
    : [];

  if (entities.length === 0 && screens.length === 0 && roles.length === 0 && projectTitle === null) {
    return null;
  }

  return {
    projectTitle,
    profile,
    roles,
    entities,
    screens,
    states,
    transitions,
    integrations,
    endpoints,
    extraTouches,
  };
}

export async function extractDomainOutline(input: {
  readonly title: string;
  readonly decisions: readonly ParsedDecisionInfo[];
  readonly developerTurnsText: string;
  readonly modelGateway: ModelGateway | undefined;
  /** Called when the model path failed or returned nothing usable, so the caller can mark the stage degraded. */
  readonly onDegraded?: (part: string, error?: unknown) => void;
}): Promise<DomainExpansionOutline | null> {
  if (!input.modelGateway) return null;
  try {
    const adapter = input.modelGateway.adapterForRole("discoveryPrimary");
    const response = await adapter.completeJson({
      zone2: DOMAIN_SPEC_SYSTEM_PROMPT,
      messages: [
        {
          role: "user",
          text: JSON.stringify({
            title: input.title,
            developer_turns: input.developerTurnsText.slice(0, 2_000),
            decisions: input.decisions.map((d) => ({
              criterion: d.criterionId,
              title: d.title,
              value: d.value ?? d.text,
            })),
          }),
        },
      ],
      feature: "spec-expansion:domain-spec",
      stage: "spec_expansion",
      activityLabel: "Spec Expansion",
      taskProfile: { kind: "spec_expansion" },
    });
    const outline = parseDomainOutline(response.parsed);
    if (!outline) {
      input.onDegraded?.("domain_outline");
      return null;
    }
    // Only a settled decision that explicitly excludes payments drops them. "Free" or "local" alone never does.
    if (paymentsExcludedBySettledDecision(input.decisions)) {
      return {
        ...outline,
        entities: outline.entities.filter((e) => !/\b(payment|billing|subscription|invoice|stripe)\b/i.test(`${e.slug} ${e.title}`)),
        integrations: outline.integrations.filter((i) => !/\b(payment|billing|subscription|stripe|checkout)\b/i.test(`${i.slug} ${i.title}`)),
        extraTouches: outline.extraTouches.filter((t) => t !== "money"),
      };
    }
    return outline;
  } catch (error) {
    input.onDegraded?.("domain_outline", error);
    return null;
  }
}

const PAYMENT_CRITERION = /\b(?:payments?|billing|monetization|monetisation|checkout|subscriptions?)\b/i;
const PAYMENTS_EXCLUDED_VALUE =
  /^\s*(?:none|no|n\/a|not applicable|disabled|off|false)\s*$|\b(?:no payments?|no billing|no subscriptions?|without payments?|payments? (?:are |is )?(?:out of scope|excluded|not needed|disabled))\b/i;

/** True when a settled payment/billing decision says there are no payments. */
export function paymentsExcludedBySettledDecision(decisions: readonly ParsedDecisionInfo[]): boolean {
  return decisions.some(
    (decision) =>
      decision.status === "settled" &&
      PAYMENT_CRITERION.test(`${decision.criterionId} ${decision.title}`) &&
      PAYMENTS_EXCLUDED_VALUE.test(decision.value ?? decision.text),
  );
}

/** Entity names listed by a settled `data.entities` decision ("A, B and C"), as outline seeds. */
export function entitiesFromDecisions(decisions: readonly ParsedDecisionInfo[]): DomainEntitySpec[] {
  const decision = decisions.find((item) => item.criterionId === "data.entities" && item.status === "settled");
  const raw = decision?.value ?? "";
  const names = raw
    .split(/,|;|\band\b|\n/i)
    .map((part) => part.replace(/\([^)]*\)/g, "").replace(/[^A-Za-z0-9 _-]/g, "").trim())
    .filter((part) => part.length >= 2 && part.length <= 40);
  return [...new Set(names)].slice(0, 12).map((name) => {
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
    return { slug, title: name.split(/[\s_-]+/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(""), personalData: false, primaryField: "name" };
  });
}

function isGenericTitle(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return (
    normalized.length === 0 ||
    normalized === "default project" ||
    normalized === "untitled project" ||
    normalized === "default"
  );
}

export function inferTitleFromText(decisions: readonly ParsedDecisionInfo[], developerTurnsText: string): string | null {
  const decisionValues = decisions.map((d) => d.value ?? d.text).join("\n");
  const combined = `${decisionValues}\n${developerTurnsText}`;
  const purpose = decisions.find((d) => d.criterionId === "product.purpose" && d.status === "settled")?.value;
  const named = purpose === undefined || purpose === null ? null : titleFromPhrase(purpose);
  if (named !== null) return named;
  return titleFromPhrase(combined);
}

/** A short title from the first "build a ..." phrase in the text, or null. */
function titleFromPhrase(text: string): string | null {
  const quotedOrNamed = /\bbuild(?:ing)?\s+(?:a|an|the)?\s*([a-z0-9][a-z0-9\s-]{2,36})/i.exec(text);
  if (quotedOrNamed?.[1]) {
    const cleaned = quotedOrNamed[1]
      .replace(/\b(app|web\s+app|tool|platform|that|which|for|it|works)\b.*$/i, "")
      .trim();
    if (cleaned.length >= 3) {
      return cleaned
        .split(/\s+/)
        .slice(0, 4)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ");
    }
  }
  return null;
}

function resolveProjectTitle(
  stateDb: ProjectStateDb,
  workItemId: string,
  currentTitle: string,
  outline: DomainExpansionOutline | null,
  decisions: readonly ParsedDecisionInfo[],
  developerTurnsText: string,
): string {
  const generic = isGenericTitle(currentTitle) || currentTitle.trim() === workItemId;
  const candidate = outline?.projectTitle ?? (generic ? inferTitleFromText(decisions, developerTurnsText) : null);
  const resolved = generic && candidate ? candidate : currentTitle;
  if (generic && candidate && resolved !== currentTitle) {
    stateDb.setMeta("project_title", resolved);
    try {
      stateDb.writer.run("UPDATE work_items SET title = ? WHERE id = ?", [resolved, workItemId]);
    } catch {
      // Ignore if work_items row is absent in isolated fixtures.
    }
  }
  return resolved;
}

function buildSettledProjectGraph(
  projectId: string,
  workItemId: string,
  title: string,
  decisions: readonly ParsedDecisionInfo[],
  developerTurnsText = "",
  outline: DomainExpansionOutline | null = null,
): SettledProjectGraph {
  const fid = featureNodeId(workItemId);
  const combinedText = `${title}\n${developerTurnsText}\n${decisions
    .map((d) => `${d.criterionId} ${d.title} ${d.value ?? d.text}`)
    .join("\n")}`;

  const profile: ProjectProfile =
    outline?.profile ??
    (/\bcli\b|\bheadless\b/i.test(combinedText)
      ? "headless_cli"
      : /\bapi_only\b|\bbackend_api\b/i.test(combinedText)
        ? "backend_api"
        : "web_saas");

  const touchesSet = new Set<TouchesTag>();
  if (profile !== "headless_cli") {
    touchesSet.add("interactive_ui");
    touchesSet.add("route");
  }
  touchesSet.add("authz");
  touchesSet.add("user_content");

  if (/\b(add|edit|create|form|input|note|caption|profile|submit|sample_plus_add)\b/i.test(combinedText)) {
    touchesSet.add("form_input");
  }
  if (/\b(photo|image|upload|camera|file|media|avatar|picture)\b/i.test(combinedText)) {
    touchesSet.add("file_upload");
  }
  if (/\b(owner|user|email|profile|account|contact|signup|signups|login|match)\b/i.test(combinedText)) {
    touchesSet.add("personal_data");
  }
  const authRelevantText = combinedText.replace(
    /\b(?:no\s+login(?:\s+wall)?|no\s+sign[\s-]?ups?|without\s+login|single_role)\b/gi,
    "",
  );
  if (/\b(signup|signups|sign[\s-]?ups?|login|accounts?|sessions?|passwords?|oauth|jwt)\b/i.test(authRelevantText)) {
    touchesSet.add("authn");
  }
  if (/\b(cutoff|schedule|print|time|deadline)\b/i.test(combinedText)) {
    touchesSet.add("scheduling");
    touchesSet.add("time_display");
  }
  if (/\b(delete|remove|reset|archive|destructive)\b/i.test(combinedText)) {
    touchesSet.add("destructive_write");
  }
  if (/\b(external|webhook|api|storage|indexeddb|localstorage|sqlite|sync|cloud)\b/i.test(combinedText)) {
    touchesSet.add("external_api");
  }
  if (/\b(sqlite|local|storage|indexeddb|migration|persist)\b/i.test(combinedText)) {
    touchesSet.add("migration");
  }
  for (const tag of outline?.extraTouches ?? []) {
    touchesSet.add(tag);
  }

  const touches = [...touchesSet].filter((tag): tag is TouchesTag => isTouchesTag(tag));
  const nodes: AxisNode[] = [
    {
      nodeId: fid,
      kind: "feature",
      title,
      touches,
      featureId: fid,
      attrs: {},
    },
  ];

  for (const decision of decisions) {
    nodes.push({
      nodeId: decision.nodeId,
      kind: "decision",
      title: decision.title,
      touches: [],
      featureId: fid,
      attrs: {
        basis: decision.rawBasis ?? "derived",
        criterionId: decision.criterionId,
      },
    });
  }

  const rolesDecision = decisions.find((d) => d.criterionId === "actors.roles");
  const audienceDecision = decisions.find((d) => d.criterionId === "product.audience");
  const authText = `${rolesDecision?.value ?? ""} ${audienceDecision?.value ?? ""} ${developerTurnsText}`;
  const multiRole = /\b(admin|owner_and_admin|multiple|separate)\b/i.test(authText);
  const hasAccounts = /\b(signup|signups|login|account|owner_and_admin|member|profile)\b/i.test(authText);

  if (outline && outline.roles.length > 0) {
    const hasUnauth = outline.roles.some((r) => r.unauthenticated);
    if (!hasUnauth) {
      nodes.push({
        nodeId: "role.visitor",
        kind: "role",
        title: "Unauthenticated Visitor",
        touches: ["authn"],
        featureId: fid,
        attrs: { unauthenticated: true, anonymous: true },
      });
    }
    for (const role of outline.roles) {
      nodes.push({
        nodeId: `role.${role.slug}`,
        kind: "role",
        title: role.title,
        touches: role.unauthenticated ? ["authn"] : ["authz"],
        featureId: fid,
        attrs: {
          ...(role.admin ? { admin: true } : {}),
          ...(role.unauthenticated ? { unauthenticated: true, anonymous: true } : {}),
        },
      });
    }
  } else {
    nodes.push(
      {
        nodeId: "role.visitor",
        kind: "role",
        title: "Unauthenticated Visitor",
        touches: ["authn"],
        featureId: fid,
        attrs: { unauthenticated: true, anonymous: true },
      },
      {
        nodeId: hasAccounts ? "role.member" : "role.owner",
        kind: "role",
        title: hasAccounts ? "Registered Member" : "Primary Owner",
        touches: ["authz"],
        featureId: fid,
        attrs: {},
      },
    );
    if (multiRole) {
      nodes.push({
        nodeId: "role.admin",
        kind: "role",
        title: "Admin",
        touches: ["authz"],
        featureId: fid,
        attrs: { admin: true },
      });
    }
  }

  const isLocalFile = /\b(sqlite|local|indexeddb|localstorage|browser)\b/i.test(combinedText);
  const entitiesToAdd: DomainEntitySpec[] =
    outline && outline.entities.length > 0
      ? [...outline.entities]
      : inferFallbackEntities(decisions, touchesSet.has("personal_data"));

  for (const entity of entitiesToAdd) {
    nodes.push({
      nodeId: `entity.${entity.slug}`,
      kind: "entity",
      title: entity.title,
      touches: entity.personalData ? ["personal_data"] : ["user_content"],
      featureId: fid,
      attrs: { shared: true, persisted: true, ...(isLocalFile ? { fileLock: true } : {}) },
    });
  }

  if (profile !== "headless_cli") {
    const primaryEntity = entitiesToAdd[0]!;
    if (outline && outline.screens.length > 0) {
      for (const screen of outline.screens) {
        nodes.push({
          nodeId: `screen.${screen.slug}`,
          kind: "screen",
          title: screen.title,
          touches: screen.formInput ? ["interactive_ui", "form_input"] : ["interactive_ui"],
          featureId: fid,
          attrs: {},
        });
      }
      if (outline.screens.some((s) => s.formInput) || touchesSet.has("form_input")) {
        nodes.push({
          nodeId: `field.${primaryEntity.slug}_${primaryEntity.primaryField}`,
          kind: "field",
          title: `${primaryEntity.title}.${primaryEntity.primaryField}`,
          touches: ["form_input"],
          featureId: fid,
          attrs: { required: true, min: 1, max: 120 },
        });
      }
    } else {
      nodes.push(
        {
          nodeId: "screen.primary",
          kind: "screen",
          title: "Primary Browse Screen",
          touches: ["interactive_ui"],
          featureId: fid,
          attrs: {},
        },
        {
          nodeId: "screen.collection",
          kind: "screen",
          title: "Saved Collection Screen",
          touches: ["interactive_ui"],
          featureId: fid,
          attrs: {},
        },
      );
      if (touchesSet.has("form_input")) {
        nodes.push({
          nodeId: "screen.entry_form",
          kind: "screen",
          title: "Create / Edit Form",
          touches: ["interactive_ui", "form_input"],
          featureId: fid,
          attrs: {},
        });
        nodes.push({
          nodeId: `field.${primaryEntity.slug}_name`,
          kind: "field",
          title: `${primaryEntity.title}.name`,
          touches: ["form_input"],
          featureId: fid,
          attrs: { required: true, min: 1, max: 120 },
        });
      }
    }
  }

  let transitions: StateTransition[];
  if (outline && outline.states.length >= 2 && outline.transitions.length > 0) {
    transitions = outline.transitions.map((t) => ({
      nodeId: `transition.${t.fromSlug}_${t.toSlug}`,
      fromStateId: `state.${t.fromSlug}`,
      toStateId: `state.${t.toSlug}`,
      kind: t.kind,
    }));
    for (const t of transitions) {
      nodes.push({ nodeId: t.nodeId, kind: "decision", title: t.nodeId, touches: [], featureId: fid, attrs: {} });
    }
    for (const s of outline.states) {
      nodes.push({
        nodeId: `state.${s.slug}`,
        kind: "state",
        title: s.title,
        touches: [],
        featureId: fid,
        attrs: { machine: "primary", ...(s.terminal ? { terminal: true } : {}) },
      });
    }
  } else {
    transitions = [
      { nodeId: "transition.open_completed", fromStateId: "state.open", toStateId: "state.completed", kind: "valid" },
      { nodeId: "transition.open_archived", fromStateId: "state.open", toStateId: "state.archived", kind: "valid" },
      { nodeId: "transition.completed_archived", fromStateId: "state.completed", toStateId: "state.archived", kind: "valid" },
    ];
    for (const t of transitions) {
      nodes.push({ nodeId: t.nodeId, kind: "decision", title: t.nodeId, touches: [], featureId: fid, attrs: {} });
    }
    nodes.push(
      { nodeId: "state.open", kind: "state", title: "open", touches: [], featureId: fid, attrs: { machine: "primary" } },
      { nodeId: "state.completed", kind: "state", title: "completed", touches: [], featureId: fid, attrs: { machine: "primary" } },
      {
        nodeId: "state.archived",
        kind: "state",
        title: "archived",
        touches: [],
        featureId: fid,
        attrs: { machine: "primary", terminal: true },
      },
    );
  }

  const integrationsToAdd: DomainIntegrationSpec[] =
    outline && outline.integrations.length > 0
      ? [...outline.integrations]
      : [
          {
            slug: "persistence",
            title: isLocalFile ? "Local Storage / Persistence Adapter" : "Persistence & Asset Service",
          },
        ];
  for (const ig of integrationsToAdd) {
    nodes.push({
      nodeId: `integration.${ig.slug}`,
      kind: "integration",
      title: ig.title,
      touches: ["external_api"],
      featureId: fid,
      attrs: {},
    });
  }

  if (profile !== "headless_cli") {
    const endpointsToAdd: DomainEndpointSpec[] =
      outline && outline.endpoints.length > 0
        ? [...outline.endpoints]
        : inferFallbackEndpoints(combinedText, entitiesToAdd, touchesSet);
    for (const ep of endpointsToAdd) {
      nodes.push({
        nodeId: `endpoint.${ep.slug}`,
        kind: "endpoint",
        title: `${ep.method} ${ep.path} — ${ep.title}`,
        touches: ep.method === "GET" ? ["route", "authz"] : ["route", "authz", "form_input"],
        featureId: fid,
        attrs: { method: ep.method, path: ep.path },
      });
    }
  }

  return {
    projectId,
    profile,
    touches,
    nodes,
    transitions,
    readiness: readyReadiness(),
  };
}

function inferFallbackEndpoints(
  combinedText: string,
  entities: readonly DomainEntitySpec[],
  touches: ReadonlySet<TouchesTag>,
): DomainEndpointSpec[] {
  const endpoints: DomainEndpointSpec[] = [];
  if (touches.has("authn") || /\b(auth|login|signup|session|onboarding)\b/i.test(combinedText)) {
    endpoints.push({ slug: "auth_session", method: "POST", path: "/api/auth/session", title: "Authenticate or create user session" });
  }
  const primary = entities[0] ?? { slug: "item", title: "Item", personalData: false, primaryField: "name" };
  endpoints.push({
    slug: `list_${primary.slug}`,
    method: "GET",
    path: `/api/${primary.slug}s`,
    title: `List ${primary.title} items`,
  });
  endpoints.push({
    slug: `mutate_${primary.slug}`,
    method: "POST",
    path: `/api/${primary.slug}s`,
    title: `Create or record ${primary.title} action`,
  });
  if (touches.has("money") || /\b(stripe|checkout|buy now|order|payment)\b/i.test(combinedText)) {
    endpoints.push({
      slug: "checkout_order",
      method: "POST",
      path: "/api/checkout",
      title: "Create checkout / payment session",
    });
  }
  return endpoints;
}

export function inferFallbackEntities(
  decisions: readonly ParsedDecisionInfo[],
  hasPersonalData: boolean,
): DomainEntitySpec[] {
  // Seeds come only from the settled `data.entities` decision; with none, one generic record.
  const fromDecision = entitiesFromDecisions(decisions);
  if (fromDecision.length > 0) {
    return fromDecision.map((entity, index) => (index === 0 ? { ...entity, personalData: hasPersonalData } : entity));
  }
  return [{ slug: "primaryrecord", title: "PrimaryRecord", personalData: hasPersonalData, primaryField: "name" }];
}

function syncMaterializedSpecNodes(
  repo: KnowledgeGraphRepo,
  workItemId: string,
  decisions: readonly ParsedDecisionInfo[],
): void {
  const updates: Array<{
    readonly id: string;
    readonly title: string;
    readonly text: string;
    readonly status: "active" | "draft";
    readonly fields: Record<string, unknown>;
    readonly expectedVersion: number;
  }> = [];

  for (const decision of decisions) {
    if (decision.status !== "settled") continue;
    const specId = `spec:${workItemId}:${decision.criterionId}`;
    const existing = repo.getNode(specId);
    if (!existing) continue;
    const targetText = scheduleAwareText(decision.criterionId, decision.value ?? decision.text);
    const nextBasis = decision.rawBasis ?? "derived";
    const nextStatus = nextBasis === "proposed" ? "draft" : "active";
    if (existing.text === targetText && existing.basis === nextBasis && existing.status === nextStatus) {
      continue;
    }
    const existingFields = asRecord(existing.fields) ?? {};
    updates.push({
      id: specId,
      title: decision.title,
      text: targetText,
      status: nextStatus,
      fields: {
        ...existingFields,
        basis: nextBasis,
        work_item: workItemId,
        criterionId: decision.criterionId,
        ...(decision.groupId ? { groupId: decision.groupId } : {}),
        ...(decision.selectedOptionId ? { selectedOptionId: decision.selectedOptionId } : {}),
        record_type: "materialized_requirement",
        ears_text: targetText,
      },
      expectedVersion: existing.version,
    });
  }

  if (updates.length === 0) return;
  repo.commitChangeSet({
    origin: "kernel",
    author: "spec-expansion",
    summary: "Sync updated settled decisions into spec items",
    reads: updates.map((item) => ({ target: item.id, version: item.expectedVersion })),
    nodes: updates.map((item) => ({
      op: "update" as const,
      id: item.id,
      class: "compatible" as const,
      title: item.title,
      text: item.text,
      status: item.status,
      fields: item.fields,
    })),
  });
}

async function runPreModelContradictions(input: {
  readonly stateDb: ProjectStateDb;
  readonly repo: KnowledgeGraphRepo;
  readonly workItemId: string;
  readonly decisions: readonly ParsedDecisionInfo[];
  readonly matrixCells: readonly MatrixCellRecord[];
  readonly requirements: readonly MaterializedRequirement[];
  readonly catalogRules: readonly CatalogRuleEntry[];
  readonly extraConstraints: readonly ArchitecturalConstraint[];
  readonly disableWasm: boolean;
  readonly timeoutMs?: number;
}): Promise<{
  readonly z3Result: ScheduleSolveResult;
  readonly conflicts: readonly SpecExpansionConflict[];
  readonly report: ContradictionReport;
}> {
  let z3Result: ScheduleSolveResult;
  try {
    const claims = extractScheduleClaims(input.requirements, input.decisions);
    z3Result = await solveSchedule(claims, {
      disableWasm: input.disableWasm,
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    });

    if (!input.disableWasm) {
      await new FiveLayerContradictionChecker(input.stateDb).check(input.workItemId).catch(() => undefined);
    }
  } finally {
    await releaseSpecExpansionZ3();
  }

  const inbox = new MemoryContradictionInbox();
  const store = new InMemoryContradictionStore();

  for (const decision of input.decisions) {
    store.commitChangeSet({
      origin: "kernel",
      author: "spec-expansion",
      summary: `Seed ${decision.nodeId}`,
      nodes: [
        {
          op: "create",
          id: decision.nodeId,
          kind: "decision",
          title: decision.title,
          text: decision.value ?? decision.text,
          status: decision.status === "settled" ? "active" : "draft",
          fields: {
            basis: decision.rawBasis ?? "derived",
            selectedOptionId: decision.selectedOptionId ?? decision.value ?? "",
            groupId: decision.groupId ?? decision.criterionId,
            criterionId: decision.criterionId,
            ...(decision.constraints.length > 0 ? { constraints: decision.constraints } : {}),
          },
        },
      ],
    });
  }

  for (const req of input.requirements) {
    store.commitChangeSet({
      origin: "kernel",
      author: "spec-expansion",
      summary: `Seed ${req.id}`,
      nodes: [
        {
          op: "create",
          id: req.id,
          kind: "spec_item",
          title: req.id,
          text: req.text,
          status: req.status === "active" ? "active" : "draft",
          fields: {
            basis: req.basis,
            ears_text: req.earsText,
          },
        },
      ],
    });
  }

  const catalogChecker = new CatalogRuleChecker();
  void catalogChecker;

  const engine = new FiveLayerContradictionEngine({
    graph: store,
    inbox,
    catalog: { listRules: () => input.catalogRules },
    matrices: { listCells: () => input.matrixCells },
    filler: { listMaterializedRequirements: () => input.requirements },
    model: QUIET_CONTRADICTION_MODEL,
  });

  const report = engine.check(
    input.extraConstraints.length > 0 ? { constraints: input.extraConstraints } : {},
  );

  const conflictMap = new Map<string, SpecExpansionConflict>();

  if (z3Result.status === "unsat" && z3Result.unsatCore.length > 0) {
    const criterionIds = resolveCriterionIds(z3Result.unsatCore, input.decisions, input.repo);
    const id = `L4:z3_schedule:${[...z3Result.unsatCore].sort().join("+")}`;
    conflictMap.set(id, {
      id,
      layer: 4,
      nodeIds: [...z3Result.unsatCore],
      criterionIds,
      plainEnglishConflict: `Schedule constraints conflict across ${criterionIds.join(" and ")}.`,
      concreteCounterexample: `Z3 (${z3Result.backend}) returned UNSAT for nodes: ${z3Result.unsatCore.join(", ")}.`,
      resolutionOptions: criterionIds.map((c) => `Adjust ${c} so schedule ordering holds`),
    });
  }

  for (const draft of report.detected) {
    const criterionIds = resolveCriterionIds(draft.nodeIds, input.decisions, input.repo);
    conflictMap.set(draft.id, {
      id: draft.id,
      layer: draft.layer,
      nodeIds: draft.nodeIds,
      criterionIds,
      plainEnglishConflict: draft.plainEnglishConflict,
      concreteCounterexample: draft.concreteCounterexample,
      resolutionOptions: draft.resolutionOptions,
    });
  }

  if (conflictMap.size > 0) {
    writeContradictsEdges(input.repo, [...conflictMap.values()].flatMap((c) => c.nodeIds));
  } else {
    retireContradictsEdges(input.repo);
  }

  return {
    z3Result,
    conflicts: [...conflictMap.values()],
    report,
  };
}

class MemoryContradictionInbox {
  private readonly items = new Map<string, Parameters<FiveLayerContradictionEngine["check"]> extends never ? never : ConflictItem>();

  upsertConflict(item: ConflictItem): void {
    this.items.set(item.id, { ...item, status: "open", resolvedAt: null });
  }

  resolveConflict(id: string, resolvedAt: number): void {
    const current = this.items.get(id);
    if (!current) return;
    this.items.set(id, { ...current, status: "answered", resolvedAt });
  }

  listOpenConflicts(): readonly ConflictItem[] {
    return [...this.items.values()].filter((item) => item.status === "open");
  }
}

interface ConflictItem {
  readonly id: string;
  readonly kind: "conflict";
  readonly status: "open" | "answered";
  readonly priority: number;
  readonly subject: string;
  readonly createdAt: number;
  readonly resolvedAt: number | null;
  readonly payload: {
    readonly layer: 1 | 2 | 3 | 4 | 5;
    readonly minimalCoreNodeIds: readonly string[];
    readonly plainEnglishConflict: string;
    readonly concreteCounterexample: string;
    readonly resolutionOptions: readonly string[];
    readonly ruleId: string;
  };
}

function writeContradictsEdges(repo: KnowledgeGraphRepo, nodeIds: readonly string[]): void {
  const unique = [...new Set(nodeIds)].filter((id) => repo.getNode(id) !== null).sort();
  if (unique.length < 2) return;
  const rev = repo.currentRevision();
  const current = listCurrentEdges(repo, rev).filter((edge) => edge.type === "contradicts");
  const existing = new Set(current.map((edge) => `${edge.src}\0${edge.dst}`));
  const edges: EdgeCreate[] = [];
  for (let i = 0; i < unique.length; i += 1) {
    for (let j = i + 1; j < unique.length; j += 1) {
      const src = unique[i]!;
      const dst = unique[j]!;
      if (existing.has(`${src}\0${dst}`)) continue;
      edges.push({ op: "create", src, type: "contradicts", dst });
    }
  }
  if (edges.length === 0) return;
  repo.commitChangeSet({
    origin: "kernel",
    author: "spec-expansion",
    summary: "Record contradiction edges",
    edges,
  });
}

function retireContradictsEdges(repo: KnowledgeGraphRepo): void {
  const rev = repo.currentRevision();
  const current = listCurrentEdges(repo, rev).filter((edge) => edge.type === "contradicts");
  if (current.length === 0) return;
  repo.commitChangeSet({
    origin: "kernel",
    author: "spec-expansion",
    summary: "Retire resolved contradiction edges",
    edges: current.map((edge) => ({ op: "retire" as const, src: edge.src, type: edge.type, dst: edge.dst })),
  });
}

function listCurrentEdges(repo: KnowledgeGraphRepo, rev: number): Array<{ src: string; type: string; dst: string }> {
  const edges: Array<{ src: string; type: string; dst: string }> = [];
  let after: string | undefined;
  for (;;) {
    const page = repo.getEdgesAsOf(rev, after === undefined ? { limit: 400 } : { limit: 400, after });
    edges.push(...page.edges);
    if (!page.hasMore || page.nextCursor === null) break;
    after = page.nextCursor;
  }
  return edges;
}

function resolveCriterionIds(
  nodeIds: readonly string[],
  decisions: readonly ParsedDecisionInfo[],
  repo: KnowledgeGraphRepo,
): string[] {
  const ids = new Set<string>();
  for (const nodeId of nodeIds) {
    ids.add(deriveCriterionId(nodeId, decisions, repo));
  }
  return [...ids];
}

function deriveCriterionId(
  nodeId: string,
  decisions: readonly ParsedDecisionInfo[],
  repo?: KnowledgeGraphRepo,
): string {
  const direct = decisions.find((d) => d.nodeId === nodeId);
  if (direct) return direct.criterionId;

  if (repo) {
    const node = repo.getNode(nodeId);
    const fields = asRecord(node?.fields);
    if (fields) {
      if (typeof fields.criterionId === "string" && fields.criterionId.length > 0) {
        return fields.criterionId;
      }
      if (typeof fields.criterion === "string" && fields.criterion.length > 0) {
        return fields.criterion;
      }
    }
  }

  const parts = nodeId.split(":");
  if (parts.length >= 3 && (parts[0] === "spec" || parts[0] === "decision")) {
    return parts.slice(2).join(":");
  }
  return decisions[0]?.criterionId ?? nodeId;
}

function extractScheduleClaims(
  requirements: readonly MaterializedRequirement[],
  decisions: readonly ParsedDecisionInfo[],
): ScheduleClaim[] {
  const claims: ScheduleClaim[] = [];
  const seenNodes = new Set<string>();

  for (const req of requirements) {
    if (req.status !== "active") continue;
    const text = `${req.text}\n${req.earsText}`;
    const cutoff = firstClock(text, /\border[_ ]cutoff\s*=\s*(\d{1,2}:\d{2}\s*(?:am|pm)?)/gi);
    const print = firstClock(text, /\bprints at\s+(\d{1,2}:\d{2}\s*(?:am|pm)?)/gi);
    if (cutoff !== null) {
      claims.push({ id: `c${String(claims.length)}`, nodeId: req.id, key: "order_cutoff", minutes: cutoff });
      seenNodes.add(req.id);
    }
    if (print !== null) {
      claims.push({ id: `c${String(claims.length)}`, nodeId: req.id, key: "kitchen_print", minutes: print });
      seenNodes.add(req.id);
    }
  }

  for (const decision of decisions) {
    if (decision.status !== "settled") continue;
    const specId = `spec:${decision.workItemId ?? ""}:${decision.criterionId}`;
    if (seenNodes.has(decision.nodeId) || seenNodes.has(specId)) continue;
    const raw = `${decision.criterionId} ${decision.value ?? decision.text}`;
    const clock = firstClock(raw, /(\d{1,2}:\d{2}\s*(?:am|pm)?)/gi);
    if (clock === null) continue;
    const keyLower = decision.criterionId.toLowerCase();
    if (keyLower.includes("cutoff")) {
      claims.push({ id: `c${String(claims.length)}`, nodeId: decision.nodeId, key: "order_cutoff", minutes: clock });
    } else if (keyLower.includes("print")) {
      claims.push({ id: `c${String(claims.length)}`, nodeId: decision.nodeId, key: "kitchen_print", minutes: clock });
    }
  }

  return claims;
}

function firstClock(text: string, pattern: RegExp): number | null {
  for (const match of text.matchAll(pattern)) {
    const token = match[1];
    if (!token) continue;
    const parsed = parseClock(token);
    if (parsed !== null) return parsed;
  }
  return null;
}

function parseClock(token: string): number | null {
  const match = /^(\d{1,2}):(\d{2})\s*(am|pm)?$/i.exec(token.trim());
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = Number(match[2]);
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || minute > 59 || hour > 23) return null;
  const meridiem = match[3]?.toLowerCase();
  if (meridiem === "am") {
    if (hour > 12) return null;
    if (hour === 12) hour = 0;
  } else if (meridiem === "pm") {
    if (hour > 12) return null;
    if (hour < 12) hour += 12;
  }
  return hour * 60 + minute;
}

function scheduleAwareText(criterionId: string, value: string): string {
  const key = criterionId.toLowerCase();
  if (key.includes("cutoff")) return `order_cutoff = ${value}`;
  if (key.includes("print")) return `Kitchen prints at ${value}`;
  return `${criterionId} is ${value}`;
}

function buildOpenCells(
  rawCells: readonly RawMatrixCell[],
  graph: SettledProjectGraph,
  extraOpenCells: readonly OpenCell[],
): OpenCell[] {
  const featureId = graph.nodes.find((n) => n.kind === "feature")?.featureId ?? "feature.project";
  const cells: OpenCell[] = [];

  for (const cell of rawCells) {
    const subject = canonicalSubjectForCell(cell);
    cells.push({
      id: cell.id,
      featureId,
      matrixId: cell.matrixId,
      subject,
      title: `${cell.matrixId} ${cell.axisA} ${cell.axisB}`,
      touches: [...graph.touches],
      applicability: cell.notApplicable ? "not_applicable" : "active",
      ...(cell.notApplicable && cell.reason ? { notApplicableReason: cell.reason } : {}),
    });
  }

  for (const extra of extraOpenCells) {
    if (!cells.some((c) => c.id === extra.id)) {
      cells.push(extra);
    }
  }
  return cells;
}

function canonicalSubjectForCell(cell: RawMatrixCell): string {
  if (cell.matrixId === "M03" && cell.axisB.startsWith("ui/")) {
    const parts = cell.axisB.split("/");
    const screen = (parts[1] ?? "screen").replaceAll("screen.", "");
    const state = parts[2] ?? "populated";
    return `screen.${screen}.${state}`;
  }
  if (cell.matrixId === "M01") {
    return `permission.${cell.axisA}.${cell.axisB.replaceAll("/", ".")}`;
  }
  if (cell.matrixId === "M02") {
    return `entity.${cell.axisA}.${cell.axisB}`;
  }
  if (cell.matrixId === "M04") {
    return `endpoint.${cell.axisA}.${cell.axisB.replaceAll("/", ".")}`;
  }
  if (cell.matrixId === "M05") {
    return `field.${cell.axisA}.${cell.axisB}`;
  }
  if (cell.matrixId === "M06") {
    return `state.${cell.axisA}.${cell.axisB}`;
  }
  if (cell.matrixId === "M07") {
    return `integration.${cell.axisA}.${cell.axisB}`;
  }
  if (cell.matrixId === "M09") {
    return `concurrency.${cell.axisA}.${cell.axisB}`;
  }
  if (cell.matrixId === "M10") {
    return `privacy.${cell.axisA}.${cell.axisB}`;
  }
  if (cell.matrixId === "M11") {
    return `a11y.name.${cell.axisA}.${cell.axisB}`;
  }
  if (cell.matrixId === "M12") {
    return `migration.${cell.axisA}.${cell.axisB}`;
  }
  return `matrix.${cell.matrixId.toLowerCase()}.${cell.axisA}.${cell.axisB}`;
}

function buildFillerDecisions(
  decisions: readonly ParsedDecisionInfo[],
  openCells: readonly OpenCell[],
  graph: SettledProjectGraph,
): SettledDecision[] {
  const byCriterion = new Map<string, ParsedDecisionInfo>();
  for (const d of decisions) byCriterion.set(d.criterionId, d);

  const primaryRoles = byCriterion.get("actors.roles") ?? byCriterion.get("product.audience") ?? decisions[0]!;
  const primaryWorkflow = byCriterion.get("workflows.primary") ?? byCriterion.get("product.purpose") ?? decisions[0]!;
  const primaryData = byCriterion.get("data.entities") ?? byCriterion.get("workflows.primary") ?? decisions[0]!;
  const primaryStack =
    byCriterion.get("constraints.stack_preferences") ??
    byCriterion.get("deploy.target") ??
    byCriterion.get("delivery.platform") ??
    decisions[0]!;
  const primaryPlatform = byCriterion.get("delivery.platform") ?? byCriterion.get("deploy.target") ?? decisions[0]!;

  const decisionToCells = new Map<string, OpenCell[]>();
  const addFor = (decision: ParsedDecisionInfo, cell: OpenCell) => {
    const list = decisionToCells.get(decision.nodeId);
    if (list) list.push(cell);
    else decisionToCells.set(decision.nodeId, [cell]);
  };

  for (const cell of openCells) {
    if (cell.applicability === "not_applicable") continue;
    // Let Pass 2 Universal Policies & Pass 1 Cross-Cutting Rules cover their matched patterns cleanly
    if (
      cell.subject.endsWith(".loading") ||
      cell.subject.endsWith(".empty") ||
      cell.subject.endsWith(".error") ||
      cell.subject.startsWith("a11y.name.")
    ) {
      continue;
    }

    if (cell.matrixId === "M01") {
      addFor(primaryRoles, cell);
    } else if (cell.matrixId === "M02" || cell.matrixId === "M05" || cell.matrixId === "M10") {
      addFor(primaryData, cell);
    } else if (cell.matrixId === "M03") {
      addFor(primaryWorkflow, cell);
    } else if (cell.matrixId === "M04") {
      addFor(primaryRoles, cell);
    } else if (cell.matrixId === "M06") {
      addFor(primaryWorkflow, cell);
    } else if (cell.matrixId === "M07" || cell.matrixId === "M09" || cell.matrixId === "M12") {
      addFor(primaryStack, cell);
    } else if (cell.matrixId === "M11") {
      addFor(primaryPlatform, cell);
    }
  }

  void graph;
  return decisions
    .filter((d) => hasValidDecisionBasis(d) && d.status === "settled")
    .map((decision) => {
      const assigned = decisionToCells.get(decision.nodeId) ?? [];
      const basis = toRecordedSettledBasis(decision.rawBasis);
      const valueText = decision.value ?? decision.text;
      return {
        id: decision.nodeId,
        basis,
        title: decision.title,
        text: valueText,
        contentHash: hashParts([decision.nodeId, decision.criterionId, basis, valueText]),
        entails: assigned.map((cell) => ({
          cellId: cell.id,
          value: valueText,
          earsText: buildConcreteEarsForCell(cell, valueText),
          oracleSketch: buildConcreteOracleForCell(cell, valueText),
        })),
      };
    });
}

export function buildConcreteEarsForCell(cell: OpenCell, valueText: string): string {
  const skipped = (cell as { applicability?: string; disposition?: string }).applicability === "not_applicable"
    || (cell as { disposition?: string }).disposition === "not_applicable";
  if (skipped) return "";
  const safeValue = valueText.replaceAll('"', "'").slice(0, 80);
  if (cell.matrixId === "M01") {
    if (cell.subject.includes("role.visitor")) {
      return `When an unauthenticated visitor requests ${cell.title}, the system shall deny the action with status 401 and show the message "Authentication required".`;
    }
    return `When an authorized user invokes ${cell.title}, the system shall permit the operation under "${safeValue}" and return status 200.`;
  }
  if (cell.matrixId === "M03") {
    return `When ${cell.title} is rendered for "${safeValue}", the system shall display the screen state with visible controls and status "ready".`;
  }
  if (cell.matrixId === "M07") {
    return `If ${cell.title} fails under "${safeValue}", then the system shall show a visible error banner and provide a retry control without crashing.`;
  }
  if (cell.matrixId === "M02") {
    return `When a shopper executes ${cell.title} on ${cell.subject}, the system shall persist the lifecycle change under '${safeValue}' and enforce ownership constraints.`;
  }
  if (cell.matrixId === "M04") {
    const status = cell.title.match(/\b(200|201|400|401|403|404|409|422|429|500)\b/)?.[1] ?? cell.subject.match(/\b(200|201|400|401|403|404|409|422|429|500)\b/)?.[1] ?? "400";
    return `When a caller requests ${cell.title}, the API shall answer with HTTP ${status} using the shared error envelope.`;
  }
  if (cell.matrixId === "M05") {
    return `When ${cell.title} is validated under '${safeValue}', the system shall reject invalid input before any write and return a field-level error.`;
  }
  if (cell.matrixId === "M06") {
    const arrow = cell.title.match(/(\w+)\s*(?:→|->|to)\s*(\w+)/i);
    const fromState = arrow?.[1] ?? "current";
    const toState = arrow?.[2] ?? "next";
    return `When the record attempts transition ${fromState} → ${toState}, the system shall enforce the state machine rule or reject with HTTP 409 INVALID_TRANSITION.`;
  }
  if (cell.matrixId === "M08") {
    return `When ${cell.title} exceeds its limit under '${safeValue}', the system shall reject the request with HTTP 429 and leave stored data unchanged.`;
  }
  if (cell.matrixId === "M09") {
    return `When concurrent operations access ${cell.subject} under '${safeValue}', the system shall enforce single-process exclusive locking without partial writes.`;
  }
  if (cell.matrixId === "M10") {
    return `When ${cell.title} handles personal data under '${safeValue}', the system shall classify, redact, export, or delete it according to the retention rule.`;
  }
  if (cell.matrixId === "M11") {
    return `When rendered at ${cell.title}, the interface shall remain keyboard-operable, contrast-compliant, and free of horizontal overflow.`;
  }
  if (cell.matrixId === "M12") {
    return `When running ${cell.title} on SQLite, the migration runner shall apply and roll back idempotently without data loss.`;
  }
  return `When ${cell.title} runs with "${safeValue}", the system shall record the outcome and show a specific status for ${cell.subject}.`;
}

function buildConcreteOracleForCell(cell: OpenCell, valueText: string): string {
  const safeValue = valueText.replaceAll('"', "'").slice(0, 60);
  if (cell.matrixId === "M01") {
    if (cell.subject.includes("role.visitor")) {
      return `Input: request ${cell.title} without a session. Observe status 401 and the message "Authentication required".`;
    }
    return `Input: request ${cell.title} as primary owner under "${safeValue}". Observe status 200 and visible data.`;
  }
  if (cell.matrixId === "M03") {
    return `Input: open ${cell.title} with "${safeValue}". Observe the visible screen state and no layout error banner.`;
  }
  if (cell.matrixId === "M07") {
    return `Input: trigger ${cell.title} failure under "${safeValue}". Observe an error banner and a visible retry button.`;
  }
  if (cell.matrixId === "M04") return `Input: call ${cell.title} under "${safeValue}". Observe the documented HTTP status and error envelope.`;
  if (cell.matrixId === "M06") return `Input: attempt the transition named in ${cell.title}. Observe the allowed state or HTTP 409.`;
  if (cell.matrixId === "M12") return `Input: run ${cell.title} twice. Observe the same schema and no lost rows.`;
  return `Input: execute ${cell.title} with "${safeValue}". Observe the documented status for ${cell.subject}.`;
}

async function preparePass3Model(
  openCells: readonly OpenCell[],
  decisions: readonly SettledDecision[],
  explicitModel: SpecExpanderModel | undefined,
  modelGateway: ModelGateway | undefined,
): Promise<SpecExpanderModel> {
  if (explicitModel) return explicitModel;

  const coveredCellIds = new Set<string>();
  for (const decision of decisions) {
    for (const entailment of decision.entails) {
      if (entailment.cellId) coveredCellIds.add(entailment.cellId);
    }
  }
  const uncovered = openCells.filter(
    (cell) =>
      cell.applicability !== "not_applicable" &&
      !coveredCellIds.has(cell.id) &&
      !cell.subject.endsWith(".loading") &&
      !cell.subject.endsWith(".empty") &&
      !cell.subject.endsWith(".error") &&
      !cell.subject.startsWith("a11y.name."),
  );

  if (uncovered.length === 0 || !modelGateway) {
    return {
      complete: () => ({
        text: JSON.stringify({
          blocked: true,
          reason: "No spec-expander model is available for uncovered matrix cells.",
        }),
        actualTokens: 0,
      }),
    };
  }

  const adapter = modelGateway.adapterForRole("planner");
  const precomputed = await adapter.completeJson({
    zone2: "Return one JSON object matching spec-expander@1 for the requested uncovered cells.",
    messages: [
      {
        role: "user",
        text: JSON.stringify({
          cells: uncovered.map((c) => ({ cell_id: c.id, matrix_id: c.matrixId, title: c.title, subject: c.subject })),
          premise_ids: decisions.map((d) => d.id),
        }),
      },
    ],
    feature: "spec-expansion:pass3",
    stage: "spec_expansion",
    activityLabel: "Spec Expansion",
    taskProfile: { kind: "spec_expansion" },
  });

  return {
    complete: () => ({
      text: JSON.stringify(precomputed.parsed),
      actualTokens: precomputed.usage.totalTokens,
    }),
  };
}

function collectMissingCells(
  outcomes: readonly CellOutcome[],
  decisions: readonly ParsedDecisionInfo[],
  openCells: readonly OpenCell[],
): MissingSpecCell[] {
  const missing: MissingSpecCell[] = [];
  const cellMap = new Map(openCells.map((c) => [c.id, c]));

  for (const outcome of outcomes) {
    if (outcome.disposition === "not_applicable") continue;
    const cell = cellMap.get(outcome.cellId);
    const criterionId = inferCriterionForCell(outcome.cellId, outcome.matrixId, decisions);
    if (outcome.disposition === "escalated" || outcome.disposition === "needs_review") {
      missing.push({
        cellId: outcome.cellId,
        matrixId: outcome.matrixId,
        criterionId,
        reason: `Cell ${cell?.title ?? outcome.cellId} requires discovery clarification (${outcome.disposition}).`,
      });
      continue;
    }
    if (outcome.basis === null || outcome.basis === "proposed") {
      missing.push({
        cellId: outcome.cellId,
        matrixId: outcome.matrixId,
        criterionId,
        reason: `Cell ${cell?.title ?? outcome.cellId} lacks a valid settled basis (${String(outcome.basis)}).`,
      });
    }
  }
  return missing;
}

function inferCriterionForCell(
  cellId: string,
  matrixId: string,
  decisions: readonly ParsedDecisionInfo[],
): string {
  const byId = new Set(decisions.map((d) => d.criterionId));
  if (matrixId === "M01" || matrixId === "M04") {
    if (byId.has("actors.roles")) return "actors.roles";
    if (byId.has("product.audience")) return "product.audience";
  }
  if (matrixId === "M03" || matrixId === "M06") {
    if (byId.has("workflows.primary")) return "workflows.primary";
    if (byId.has("product.purpose")) return "product.purpose";
  }
  if (matrixId === "M02" || matrixId === "M05" || matrixId === "M10") {
    if (byId.has("data.entities")) return "data.entities";
  }
  if (matrixId === "M07" || matrixId === "M09" || matrixId === "M12") {
    if (byId.has("constraints.stack_preferences")) return "constraints.stack_preferences";
    if (byId.has("deploy.target")) return "deploy.target";
  }
  if (matrixId === "M11" && byId.has("delivery.platform")) {
    return "delivery.platform";
  }
  void cellId;
  return decisions[0]?.criterionId ?? "product.purpose";
}

function buildExpandedReadinessCounts(
  outcomes: readonly CellOutcome[],
  decisions: readonly ParsedDecisionInfo[],
): ReadinessCounts {
  let settledExplicit = 0;
  let settledDerived = 0;
  let settledDelegated = 0;
  let settledDefaulted = 0;
  let openMustAsk = 0;
  let openStandard = 0;
  let notApplicable = 0;

  for (const decision of decisions) {
    if (decision.rawBasis === "explicit") settledExplicit += 1;
    else if (decision.rawBasis === "delegated") settledDelegated += 1;
    else if (decision.rawBasis === "defaulted") settledDefaulted += 1;
    else settledDerived += 1;
  }

  for (const outcome of outcomes) {
    if (outcome.disposition === "not_applicable") {
      notApplicable += 1;
    } else if (outcome.disposition === "escalated") {
      openMustAsk += 1;
    } else if (outcome.disposition === "needs_review" || outcome.basis === null || outcome.basis === "proposed") {
      openStandard += 1;
    } else if (outcome.basis === "explicit") {
      settledExplicit += 1;
    } else if (outcome.basis === "delegated") {
      settledDelegated += 1;
    } else if (outcome.basis === "defaulted") {
      settledDefaulted += 1;
    } else {
      settledDerived += 1;
    }
  }

  return {
    settledExplicit,
    settledDerived,
    settledDelegated,
    settledDefaulted,
    pendingVerification: 0,
    openMustAsk,
    openStandard,
    partial: 0,
    missing: 0,
    conflict: 0,
    deferred: 0,
    notApplicable,
    activeDenominator: settledExplicit + settledDerived + settledDelegated + settledDefaulted + openMustAsk + openStandard,
    transitivePrereqsMet: true,
  };
}

function toCellSummaries(openCells: readonly OpenCell[], outcomes: readonly CellOutcome[]): SpecExpansionCellSummary[] {
  const byId = new Map(openCells.map((c) => [c.id, c]));
  return outcomes.map((outcome) => {
    const cell = byId.get(outcome.cellId);
    return {
      cellId: outcome.cellId,
      matrixId: outcome.matrixId,
      subject: cell?.subject ?? outcome.cellId,
      title: cell?.title ?? outcome.cellId,
      basis: outcome.basis,
      pass: outcome.pass,
      disposition: outcome.disposition,
      earsText: outcome.earsText,
      oracleSketch: outcome.oracleSketch,
      requirementId: outcome.requirementId,
      sourceIds: outcome.sourceIds,
    };
  });
}

function persistExpandedCellOutcomes(
  repo: KnowledgeGraphRepo,
  workItemId: string,
  summaries: readonly SpecExpansionCellSummary[],
): void {
  const nodes: NodeCreate[] = [];
  const edges: EdgeCreate[] = [];
  const rev = repo.currentRevision();
  const existingExpands = new Set(
    listCurrentEdges(repo, rev)
      .filter((e) => e.type === "expands")
      .map((e) => `${e.src}\0${e.dst}`),
  );

  for (const summary of summaries) {
    if (summary.disposition !== "filled" || !summary.earsText || !summary.basis) continue;
    const nodeId = `expanded:${workItemId}:${summary.cellId}`;
    if (repo.getNode(nodeId) === null) {
      nodes.push({
        op: "create",
        id: nodeId,
        kind: "spec_item",
        title: summary.title,
        text: summary.earsText,
        status: summary.basis === "proposed" ? "draft" : "active",
        fields: {
          basis: summary.basis,
          work_item: workItemId,
          cell_id: summary.cellId,
          matrix_id: summary.matrixId,
          subject: summary.subject,
          ears_text: summary.earsText,
          oracle_sketch: summary.oracleSketch ?? "",
          record_type: "expanded_matrix_cell",
          pass: summary.pass ?? 1,
        },
      });
    }
    for (const srcId of summary.sourceIds) {
      if (repo.getNode(srcId) === null) continue;
      const key = `${nodeId}\0${srcId}`;
      if (existingExpands.has(key)) continue;
      existingExpands.add(key);
      edges.push({ op: "create", src: nodeId, type: "expands", dst: srcId });
    }
  }

  if (nodes.length === 0 && edges.length === 0) return;
  repo.commitChangeSet({
    origin: "kernel",
    author: "spec-expansion",
    summary: "Persist expanded matrix cell specs",
    nodes,
    edges,
  });
}

function summarizeMatrices(
  applicability: ReadonlyArray<{ readonly matrixId: MatrixId; readonly active: boolean; readonly skippedReason: string | null }>,
  rawCells: readonly RawMatrixCell[],
  outcomes: readonly CellOutcome[],
): SpecExpansionMatrixSummary[] {
  const titleById = new Map(MATRIX_CATALOG.map((m) => [m.id, m.title]));
  const appById = new Map(applicability.map((a) => [a.matrixId, a]));

  return MATRIX_IDS.map((matrixId) => {
    const app = appById.get(matrixId);
    const matrixOutcomes = outcomes.filter((o) => o.matrixId === matrixId);
    const cellCount = rawCells.filter((c) => c.matrixId === matrixId).length;
    const filledCount = matrixOutcomes.filter((o) => o.disposition === "filled").length;
    const notApplicableCount = matrixOutcomes.filter((o) => o.disposition === "not_applicable").length;
    const openCount = matrixOutcomes.filter(
      (o) => o.disposition === "escalated" || o.disposition === "needs_review",
    ).length;
    return {
      matrixId,
      title: titleById.get(matrixId) ?? matrixId,
      active: app?.active ?? false,
      skippedReason: app?.skippedReason ?? null,
      cellCount,
      filledCount,
      notApplicableCount,
      openCount,
    };
  });
}

function parseConstraintsList(value: unknown): ArchitecturalConstraint[] {
  if (!Array.isArray(value)) return [];
  const out: ArchitecturalConstraint[] = [];
  for (const item of value) {
    const rec = asRecord(item);
    if (!rec || typeof rec.kind !== "string") continue;
    if (rec.kind === "assert" && typeof rec.nodeId === "string" && typeof rec.value === "boolean") {
      out.push({ kind: "assert", nodeId: rec.nodeId, value: rec.value });
    } else if (rec.kind === "implies" && typeof rec.from === "string" && typeof rec.to === "string") {
      out.push({ kind: "implies", from: rec.from, to: rec.to });
    } else if (rec.kind === "conflicts" && typeof rec.left === "string" && typeof rec.right === "string") {
      out.push({ kind: "conflicts", left: rec.left, right: rec.right });
    } else if ((rec.kind === "exactly_one" || rec.kind === "nand") && Array.isArray(rec.nodeIds)) {
      const nodeIds = rec.nodeIds.filter((v): v is string => typeof v === "string");
      if (nodeIds.length > 0) {
        out.push(rec.kind === "exactly_one" ? { kind: "exactly_one", nodeIds } : { kind: "nand", nodeIds });
      }
    }
  }
  return out;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

type ReadinessDbLike = ConstructorParameters<typeof ReadinessCalculator>[0];

function withReadinessShim<T>(stateDb: ProjectStateDb, fn: (db: ReadinessDbLike) => T): T {
  const shim = {
    prepare(sql: string) {
      const stmt = stateDb.writer.prepare(sql);
      return {
        get(...args: readonly unknown[]) {
          const bound = bindShimArgs(args);
          return bound !== undefined ? stmt.get(bound as never) : stmt.get();
        },
        all(...args: readonly unknown[]) {
          const bound = bindShimArgs(args);
          return bound !== undefined ? stmt.all(bound as never) : stmt.all();
        },
        run(...args: readonly unknown[]) {
          const bound = bindShimArgs(args);
          return bound !== undefined ? stmt.run(bound as never) : stmt.run();
        },
      };
    },
    exec(sql: string) {
      stateDb.writer.exec(sql);
    },
  };
  return fn(shim as unknown as ReadinessDbLike);
}

function bindShimArgs(args: readonly unknown[]): unknown {
  if (args.length === 0) return undefined;
  const first = args[0];
  if (
    args.length === 1 &&
    first !== null &&
    typeof first === "object" &&
    !Array.isArray(first) &&
    !(first instanceof Uint8Array)
  ) {
    return first;
  }
  return args;
}
