import { withDerivedContracts } from "./architecture-contracts.js";
import { DEFAULT_ARCHITECT_INPUT_BUDGET_CHARS, fitArchitectInput } from "./architecture-input-budget.js";
import { humanizeSlug, type PipelineActivitySink } from "./pipeline-activity.js";
import { SYSTEM_ARCHITECT_PROMPT_ENTRY } from "../prompts/system-architect.js";
import { SYSTEM_ARCHITECT_ZONE2_PROMPT } from "../prompts/system-architect.js";
import type { ProjectStateDb } from "@ef-harness/db";
import { EDGE_TYPES, NODE_KINDS, bindKnowledgeGraph } from "@ef-harness/db";
import {
  ArchitectureStore,
  DeterministicArchConsistencyGate,
  NARRATIVE_PROMPT_VERSION,
  NARRATIVE_ROLE_PROMPT,
  NARRATIVE_SCHEMA_GUIDE,
  NARRATIVE_STAGE_GUIDE,
  PHASE0_FOUNDATION,
  SkeletonLockEnforcer,
  SystemArchitectureSynthesizer,
  openArchitectureStore,
  planNarrativeFacts,
  writeNarrative,
  type ArchitectModelPort,
  type ArchitectModelRequest,
  type ArchitectureViolation,
  type GateReport,
  type GraphEdge,
  type NarrativeNode,
  type NarrativePort,
  type ProjectKind,
  type SystemArchGraphNode,
  type SynthesisInput,
  type SynthesisResult,
} from "@ef-harness/planner";
import type {
  ArchitectureCanvasRevision,
  CanvasDaemonSession,
} from "../canvas/session.js";
import { describeError } from "../diagnostics/describe-error.js";
import { META_LONG_MESSAGES } from "../chat/long-message.js";
import { META_ATTACHED_FILES, META_ATTACHED_FILES_FULL } from "../chat/attached-files.js";
import { wholeDocumentsText } from "../discovery/user-documents.js";
import { EXISTING_CODE_FACT_ID, META_EXISTING_CODE_SUMMARY, META_USER_DOCUMENTS, existingCodeResearchFacts } from "../discovery/discovery-existing-code.js";
import type { FlightRecorder } from "../diagnostics/flight-recorder.js";
import type { LiveActivityEvent } from "../diagnostics/live-activity.js";
import type { ModelGateway } from "../models/model-gateway.js";
import type { ModelSession } from "../models/model-session.js";
import { ModelSessionStore, hasSessionTables, sessionDbFromWriter } from "../models/model-session-store.js";
import type { ConversationMessage } from "@ef-harness/worker-loop";

const VALID_NODE_KINDS = new Set<string>(NODE_KINDS.map((entry) => entry.kind));
const VALID_EDGE_TYPES = new Set<string>(EDGE_TYPES.map((entry) => entry.type));

const SYSTEM_ARCHITECT_ZONE2 = SYSTEM_ARCHITECT_ZONE2_PROMPT.text;

const SYSTEM_ARCHITECT_PROMPT = SYSTEM_ARCHITECT_PROMPT_ENTRY.text;

export interface ArchitectureIssue {
  readonly code: string;
  readonly message: string;
  readonly ids: readonly string[];
  readonly cycle: readonly string[];
}

export interface LockedTableSummary {
  readonly name: string;
  readonly locked: boolean;
  readonly columns: readonly { readonly name: string; readonly type: string; readonly nullable: boolean }[];
}

export interface LockedArchitectureSummary {
  readonly schema: "system-architect@1";
  readonly projectId: string;
  readonly projectKind: ProjectKind;
  readonly featureIds: readonly string[];
  readonly database: boolean;
  readonly auth: boolean;
  readonly locked: boolean;
  readonly tables: readonly LockedTableSummary[];
  /** Stack names from the active `arch_role: "stack"` nodes. Absent when there are none (today's behaviour). */
  readonly stack?: readonly string[];
}

export interface ArchitectureStageOptions {
  readonly stateDb: ProjectStateDb;
  readonly canvasSession?: CanvasDaemonSession;
  readonly modelGateway?: ModelGateway;
  readonly model?: ArchitectModelPort;
  readonly store?: ArchitectureStore;
  readonly gate?: DeterministicArchConsistencyGate;
  readonly now?: () => number;
  readonly onLog?: (level: "info" | "warn" | "error", msg: string, fields: Record<string, unknown>) => void;
  readonly onActivity?: (event: LiveActivityEvent, opts?: { readonly ephemeral?: boolean }) => void;
  /** Plain-English progress lines for the owner (designing, each section, each diagram, saved). */
  readonly onPipelineActivity?: PipelineActivitySink;
  readonly flightRecorder?: FlightRecorder;
  /** Largest architect input in characters; longer input has its record texts shortened (never dropped). */
  readonly inputBudgetChars?: number;
  /**
   * Skip the `narrative-writer@1` LLM pass after locking the skeleton. Set by the pipeline orchestrator
   * when `PlanningStage.authorDesignDocs` will author the full design documents from the final plan,
   * avoiding 6–10 redundant prose calls whose output is overwritten on ARCHITECTURE.md.
   */
  readonly skipNarrativeDocs?: boolean;
}

export interface ArchitectureStageInput {
  readonly projectId?: string;
  readonly projectKind?: ProjectKind;
  readonly revisionId?: string;
  readonly mode?: SynthesisInput["mode"];
  readonly decisions?: SynthesisInput["decisions"];
  readonly requirements?: SynthesisInput["requirements"];
  /** The agreed first version; with it the generated matrix rules are not sent. */
  readonly product?: SynthesisInput["product"];
  readonly noSignIn?: boolean;
  readonly researchFacts?: SynthesisInput["researchFacts"];
  readonly crossCuttingRules?: SynthesisInput["crossCuttingRules"];
  readonly observedSubsystems?: SynthesisInput["observedSubsystems"];
  readonly touchedSubsystemIds?: SynthesisInput["touchedSubsystemIds"];
  readonly authorizedRewrites?: SynthesisInput["authorizedRewrites"];
  readonly model?: ArchitectModelPort;
  readonly initialDraftRaw?: string;
  readonly initialViolations?: SynthesisInput["initialViolations"];
  /** Set on a continuation: a design that drops a saved feature is refused and the saved one stays. */
  readonly keepExistingFeatures?: boolean;
}

export interface ArchitectureStageAccepted {
  readonly status: "accepted";
  readonly accepted: true;
  readonly projectId: string;
  readonly revisionId: string;
  readonly nodes: readonly SystemArchGraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly owners: Readonly<Record<string, string>>;
  readonly wordCount: number;
  readonly synthesis: SynthesisResult;
  readonly gateReport: GateReport;
  readonly lockedSkeleton: LockedArchitectureSummary;
  readonly canvasRevision: ArchitectureCanvasRevision | null;
}

export interface ArchitectureStageReopen {
  readonly status: "reopen_discovery";
  readonly accepted: false;
  readonly projectId: string;
  readonly revisionId: string;
  readonly reason: "unresolved_contradictions" | "missing_decision" | "consistency_gate_rejected";
  readonly issues: readonly ArchitectureIssue[];
  readonly violations: readonly ArchitectureViolation[];
  readonly nodes: readonly SystemArchGraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly synthesis: SynthesisResult | null;
  readonly gateReport: GateReport | null;
  readonly lockedSkeleton: null;
  readonly canvasRevision: null;
}

export interface ArchitectureStageFailed {
  readonly status: "failed";
  readonly accepted: false;
  readonly projectId: string;
  readonly revisionId: string;
  readonly reason: "synthesis_schema_invalid" | "synthesis_over_budget" | "synthesis_failed";
  readonly message: string;
  readonly issues: readonly ArchitectureIssue[];
  readonly violations: readonly ArchitectureViolation[];
  readonly nodes: readonly SystemArchGraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly synthesis: SynthesisResult | null;
  readonly gateReport: GateReport | null;
  readonly lockedSkeleton: null;
  readonly canvasRevision: null;
  readonly lastDraftRaw?: string;
}

export type ArchitectureStageResult =
  | ArchitectureStageAccepted
  | ArchitectureStageReopen
  | ArchitectureStageFailed;

/**
 * Phase 7 pipeline stage:
 * Synthesizes the system skeleton into `ArchitectureStore` + `state.db`,
 * validates invariants with `DeterministicArchConsistencyGate` (returning
 * `reopen_discovery` on inconsistencies or missing decisions, and `failed`
 * on internal synthesis/schema errors), locks the skeleton, and publishes
 * clickable nodes/edges to `CanvasDaemonSession`.
 */
/**
 * Keys that name a time (createdAt, published_at, updatedTs...). Matched case-sensitively on the camel-case suffixes so
 * ordinary words such as "format" are kept.
 */
const VOLATILE_TIME_KEY = /(^|_)(at|ts|time|timestamp|created|updated|published)(_|$)|[a-z](At|Ts|Time|Timestamp)$/;

/**
 * Node fields for the narrative facts with every numeric time value removed, at any depth. A millisecond epoch changes on
 * every run, so it must not reach the stable prompt snapshot (a cache-stability check rejects it in every environment).
 */
export function stableNarrativeFields(fields: Record<string, unknown>): Record<string, unknown> {
  return stripTimeFields(fields) as Record<string, unknown>;
}

function stripTimeFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripTimeFields);
  if (value === null || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (typeof child === "number" && VOLATILE_TIME_KEY.test(key)) continue;
    out[key] = stripTimeFields(child);
  }
  return out;
}

/** EF_HARNESS_ARCH_INPUT_CHARS overrides the input budget (tests and tuning). */
function envBudget(): number | undefined {
  const value = Number(process.env.EF_HARNESS_ARCH_INPUT_CHARS);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined;
}

export class ArchitectureStage {
  private readonly stateDb: ProjectStateDb;
  private readonly canvasSession: CanvasDaemonSession | undefined;
  private readonly modelGateway: ModelGateway | undefined;
  private readonly defaultModel: ArchitectModelPort | undefined;
  private readonly injectedStore: ArchitectureStore | undefined;
  private readonly gate: DeterministicArchConsistencyGate;
  private readonly now: () => number;
  private readonly onLog:
    | ((level: "info" | "warn" | "error", msg: string, fields: Record<string, unknown>) => void)
    | undefined;
  private readonly onActivity: ArchitectureStageOptions["onActivity"];
  private readonly onPipelineActivity: PipelineActivitySink | undefined;
  private readonly flightRecorder: FlightRecorder | undefined;
  private readonly inputBudgetChars: number;
  private readonly skipNarrativeDocs: boolean;

  constructor(options: ArchitectureStageOptions) {
    this.stateDb = options.stateDb;
    this.canvasSession = options.canvasSession;
    this.modelGateway = options.modelGateway;
    this.defaultModel = options.model;
    this.injectedStore = options.store;
    this.gate = options.gate ?? new DeterministicArchConsistencyGate();
    this.now = options.now ?? (() => Date.now());
    this.onLog = options.onLog;
    this.onActivity = options.onActivity;
    this.onPipelineActivity = options.onPipelineActivity;
    this.flightRecorder = options.flightRecorder;
    this.inputBudgetChars = options.inputBudgetChars ?? envBudget() ?? DEFAULT_ARCHITECT_INPUT_BUDGET_CHARS;
    this.skipNarrativeDocs = options.skipNarrativeDocs ?? false;
  }

  async run(input: ArchitectureStageInput = {}): Promise<ArchitectureStageResult> {
    void this.onActivity;
    const projectId = input.projectId ?? this.stateDb.projectId;
    const timestamp = this.now();
    const revisionId = input.revisionId ?? `arch-${String(timestamp)}`;

    const preflightIssues = this.preflightDiscoveryIssues();
    if (preflightIssues.issues.length > 0) {
      return {
        status: "reopen_discovery",
        accepted: false,
        projectId,
        revisionId,
        reason: preflightIssues.reason,
        issues: preflightIssues.issues,
        violations: [],
        nodes: [],
        edges: [],
        synthesis: null,
        gateReport: null,
        lockedSkeleton: null,
        canvasRevision: null,
      };
    }

    const model = this.resolveModel(input.model, projectId, revisionId);
    const ownsStore = this.injectedStore === undefined;
    const store = this.injectedStore ?? openArchitectureStore();

    try {
      const fitted = fitArchitectInput(this.buildSynthesisInput(input), this.inputBudgetChars);
      const synthesisInput = fitted.input;
      this.onLog?.(fitted.report.tier === 0 ? "info" : "warn", "architecture input sized", { projectId, revisionId, ...fitted.report });
      const synthesizer = new SystemArchitectureSynthesizer({
        model,
        store,
        now: this.now,
        ...(this.onLog !== undefined ? { onLog: this.onLog } : {}),
      });

      this.onPipelineActivity?.({ stage: "architecture", kind: "step", status: "started", text: "Designing the system components" });
      const synthesis = await synthesizer.synthesize(synthesisInput);
      const gateReport = await this.gate.run(store);
      const allViolations = dedupeViolations([...synthesis.violations, ...gateReport.blocking]);
      if (synthesis.started) {
        const problems = allViolations.map((v) => v.message);
        if (problems.length === 0 && !synthesis.accepted) problems.push("The design was not accepted.");
        this.modelGateway?.noteAnswerChecked?.({ projectId, stage: "architecture", label: "Architecture", problems });
      }

      if (!synthesis.started || !synthesis.accepted || allViolations.length > 0) {
        const isUserConflict =
          synthesis.refusal?.reason === "unresolved_contradictions" ||
          allViolations.some((v) => v.code === "unresolved_contradictions");
        // N5: the user is asked in three cases only. Everything else is EF's own failure.
        const isMissingDecision = allViolations.some((v) => v.code === "blocked" && v.ids.length > 0);
        const isRewrite = allViolations.some((v) => v.code === "brownfield_rewrite");
        const isInternalSynthesisError = !isUserConflict && !isMissingDecision && !isRewrite;

        this.onLog?.("warn", "architecture synthesis rejected", {
          projectId,
          revisionId,
          repairPasses: synthesis.repairPasses,
          internalError: isInternalSynthesisError,
          violationCodes: allViolations.map((v) => v.code),
          sampleMessage: allViolations[0]?.message.slice(0, 240) ?? "",
        });

        if (isInternalSynthesisError) {
          const reason: ArchitectureStageFailed["reason"] = allViolations.some((v) => v.code === "over_word_budget")
            ? "synthesis_over_budget"
            : allViolations.some((v) => v.code === "schema_invalid")
              ? "synthesis_schema_invalid"
              : "synthesis_failed";
          return {
            status: "failed",
            accepted: false,
            projectId,
            revisionId,
            reason,
            message: summarizeArchitectureFailure(reason, allViolations),
            issues: allViolations.map(toIssue),
            violations: allViolations,
            nodes: store.listNodes(),
            edges: store.listEdges(),
            synthesis,
            gateReport,
            lockedSkeleton: null,
            canvasRevision: null,
            ...(synthesis.lastDraftRaw ? { lastDraftRaw: synthesis.lastDraftRaw } : {}),
          };
        }

        const reason = isUserConflict
          ? "unresolved_contradictions"
          : isMissingDecision
            ? "missing_decision"
            : "consistency_gate_rejected";
        return {
          status: "reopen_discovery",
          accepted: false,
          projectId,
          revisionId,
          reason,
          issues: allViolations.map(toIssue),
          violations: allViolations,
          nodes: store.listNodes(),
          edges: store.listEdges(),
          synthesis,
          gateReport,
          lockedSkeleton: null,
          canvasRevision: null,
        };
      }

      new SkeletonLockEnforcer().lock(store, timestamp);
      const listed = store.listNodes();
      const edges = store.listEdges();
      const completed = withDerivedContracts(listed);
      const nodes = completed.nodes;
      if (completed.added.length > 0) {
        this.onLog?.("info", "architecture.contracts.completed", { count: completed.added.length });
      }

      const lost = input.keepExistingFeatures === true ? this.featuresThatWouldBeLost(nodes) : [];
      if (lost.length > 0) {
        const message = `The new design would drop ${String(lost.length)} feature(s): ${lost.join(", ")}. Your existing design was kept.`;
        this.onLog?.("warn", "architecture.replacement.refused", { projectId, revisionId, lost });
        return {
          status: "failed",
          accepted: false,
          projectId,
          revisionId,
          reason: "synthesis_failed",
          message,
          issues: [],
          violations: [],
          nodes,
          edges,
          synthesis,
          gateReport,
          lockedSkeleton: null,
          canvasRevision: null,
        };
      }

      try {
        this.persistToStateDb(nodes, edges, timestamp, input.product !== undefined);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const failurePacketPath = this.flightRecorder?.writeFailurePacket({
          projectId,
          stage: "architecture",
          role: "system-architect@1",
          errorCode: "architecture_persist_failed",
          errorMessage: message,
          ...(synthesis.lastDraftRaw ? { rawOutput: synthesis.lastDraftRaw } : {}),
          stack: error instanceof Error ? error.stack : undefined,
        });
        this.onLog?.("error", "architecture persistence failed", {
          projectId,
          revisionId,
          message,
          hasLastDraft: Boolean(synthesis.lastDraftRaw),
          ...(failurePacketPath ? { failurePacketPath } : {}),
        });
        return {
          status: "failed",
          accepted: false,
          projectId,
          revisionId,
          reason: "synthesis_failed",
          message,
          issues: [],
          violations: [],
          nodes,
          edges,
          synthesis,
          gateReport,
          lockedSkeleton: null,
          canvasRevision: null,
          ...(synthesis.lastDraftRaw ? { lastDraftRaw: synthesis.lastDraftRaw } : {}),
        };
      }

      // Each diagram is stored as an arch_node with arch_role "diagram"; its kind names it ("data-flow" reads "data flow").
      for (const node of nodes) {
        if (node.fields.arch_role !== "diagram") continue;
        const kind = typeof node.fields.diagram_kind === "string" ? humanizeSlug(node.fields.diagram_kind) : "";
        this.onPipelineActivity?.({ stage: "architecture", kind: "step", text: kind.length > 0 ? `Drew the ${kind} diagram` : "Drew a diagram" });
      }

      if (
        !this.skipNarrativeDocs &&
        input.model === undefined &&
        this.defaultModel === undefined &&
        this.modelGateway !== undefined
      ) {
        await this.writeNarrativeDocs(revisionId, synthesis.lastDraftRaw);
      }

      const lockedSkeleton = buildLockedSummary(projectId, input.projectKind ?? "web_saas", nodes);
      const canvasRevision = this.canvasSession
        ? this.canvasSession.publishArchitectureRevision({
            revisionId,
            projectId,
            viewLevel: 1,
            publishedAt: timestamp,
            nodes: nodes
              .filter((node) => isCanvasArchitectureNode(node))
              .map((node) => ({
                id: node.id,
                kind: node.kind,
                title: node.title,
                text: node.text,
                fields: node.fields,
                knowledgeGraphNodeId: node.id,
                viewLevel: 1,
              })),
            edges: edges.map((edge) => ({
              src: edge.src,
              type: edge.type,
              dst: edge.dst,
            })),
          })
        : null;
      this.onPipelineActivity?.({
        stage: "architecture",
        kind: "step",
        status: "done",
        text: `Saved the architecture: ${String(nodes.length)} components, ${String(edges.length)} links`,
      });

      return {
        status: "accepted",
        accepted: true,
        projectId,
        revisionId,
        nodes,
        edges,
        owners: synthesis.owners,
        wordCount: synthesis.wordCount,
        synthesis,
        gateReport,
        lockedSkeleton,
        canvasRevision,
      };
    } finally {
      if (ownsStore) {
        store.close();
      }
    }
  }

  /**
   * Q08: after the skeleton is locked, the `narrativeWriter` role writes one cited section per topic
   * (overview, each flow, auth, data model, API, payments) as `doc_section` nodes. The offline
   * derivation fills in any section the model cannot cite correctly, and a failure here never fails
   * the stage: the renderer derives the same sections from the plan.
   */
  private async writeNarrativeDocs(revisionId: string, draftRaw: string | undefined): Promise<void> {
    const gateway = this.modelGateway;
    if (gateway === undefined || typeof gateway.sessions !== "function") return;
    try {
      const sessionDb = sessionDbFromWriter(this.stateDb.writer);
      if (!hasSessionTables(sessionDb)) return;
      const sessions = gateway.sessions(new ModelSessionStore(sessionDb, this.now));
      const rows = this.stateDb.writer.all(
        `SELECT id, kind, title, text, fields, status FROM nodes WHERE status IN ('draft', 'active') ORDER BY id`,
      ) as readonly Record<string, unknown>[];
      let draft: unknown = null;
      try {
        draft = draftRaw === undefined || draftRaw.length === 0 ? null : (JSON.parse(draftRaw) as unknown);
      } catch (error) {
        this.onLog?.("warn", "architecture-stage.narrative_draft.parse_failed", describeError(error));
        draft = null;
      }
      const facts = planNarrativeFacts({
        nodes: rows.map((row) => ({
          id: String(row.id),
          kind: String(row.kind),
          title: String(row.title),
          text: typeof row.text === "string" ? row.text : "",
          status: String(row.status),
          // Time fields (createdAt, publishedAt...) change on every run: they must not reach the stable prompt snapshot.
          fields: stableNarrativeFields(parseJsonRecord(row.fields)),
        })),
        draft,
        featurePlans: [],
        tasks: [],
      });
      const projectId = this.stateDb.projectId;
      const port: NarrativePort = {
        open: (shared) => {
          const spec = {
            projectId,
            stage: "narrative",
            key: "sections",
            revision: revisionId,
            role: "narrativeWriter",
            rolePrompt: `${NARRATIVE_ROLE_PROMPT}\n${NARRATIVE_SCHEMA_GUIDE}`,
            stageGuide: NARRATIVE_STAGE_GUIDE,
            snapshot: shared,
            promptVersion: NARRATIVE_PROMPT_VERSION,
          } as const;
          let parent = sessions.open(spec);
          if (parent.history().length > 0) {
            parent.close();
            parent = sessions.open(spec);
          }
          const root = parent;
          const wrap = (session: ModelSession): NarrativeNode => {
            const common = (meta: { readonly sectionSlug: string; readonly index?: number; readonly total?: number }) => ({
              feature: "system-architecture",
              stage: "architecture" as const,
              activityLabel: `Narrative · ${meta.sectionSlug}`,
              ...(meta.index !== undefined && meta.total !== undefined ? { part: { index: meta.index, total: meta.total } } : {}),
            });
            return {
              fork: (key) => {
                let child = session.fork(key);
                if (child.history().length > 0) {
                  child.close();
                  child = session.fork(key);
                }
                return wrap(child);
              },
              ask: async (instruction, meta) => {
                this.onPipelineActivity?.({ stage: "architecture", kind: "step", status: "started", text: `Writing the ${humanizeSlug(meta.sectionSlug)} section` });
                const result = await session.ask({
                  instruction,
                  taskProfile: { kind: "architecture", criticality: "normal", retryAttempt: 0 },
                  expectJson: true,
                  ...common(meta),
                });
                return result.parsed !== undefined && typeof result.parsed === "object" ? result.parsed : null;
              },
              repair: async (violations, meta) => {
                const result = await session.repair({ violations: [...violations], schemaId: "narrative-writer@1", ...common(meta) });
                return result.parsed !== undefined && typeof result.parsed === "object" ? result.parsed : null;
              },
            };
          };
          return wrap(root);
        },
      };
      const docs = await writeNarrative({
        facts,
        port,
        onFallback: (slug, reason) => {
          this.onLog?.("warn", "architecture.narrative.fallback", { slug, reason });
        },
      });
      if (docs.length === 0) return;
      const existing = new Set(
        (this.stateDb.writer.all("SELECT id FROM nodes WHERE id LIKE ?", [`doc:${revisionId}:%`]) as readonly Record<string, unknown>[]).map((row) => String(row.id)),
      );
      bindKnowledgeGraph(this.stateDb).commitChangeSet({
        origin: "planner",
        author: "narrative-writer@1",
        summary: `narrative for ${revisionId}`,
        nodes: docs.map((doc) => {
          const id = `doc:${revisionId}:${doc.slug}`;
          const body = {
            id,
            title: doc.title,
            text: doc.paragraphs.map((paragraph) => paragraph.text).join("\n\n"),
            fields: {
              arch_role: "doc_section",
              section_kind: doc.kind,
              slug: doc.slug,
              order: doc.order,
              narrative_basis: doc.basis,
              paragraphs: doc.paragraphs.map((paragraph) => ({ text: paragraph.text, cites: [...paragraph.cites] })),
            },
          };
          return existing.has(id)
            ? { op: "update" as const, class: "compatible" as const, ...body }
            : { op: "create" as const, kind: "arch_node", status: "active", ...body };
        }),
        edges: [],
      });
    } catch (error) {
      this.onLog?.("warn", "architecture.narrative.failed", describeError(error));
    }
  }

  private resolveModel(override: ArchitectModelPort | undefined, projectId: string, revisionId: string): ArchitectModelPort {
    if (override) return override;
    if (this.defaultModel) return this.defaultModel;
    if (this.modelGateway) {
      const gateway = this.modelGateway;
      const strongAdapter = gateway.adapterForRole("architect");
      const sessionDb = sessionDbFromWriter(this.stateDb.writer);
      const sessions = hasSessionTables(sessionDb) ? gateway.sessions(new ModelSessionStore(sessionDb, this.now)) : undefined;
      let session: ModelSession | undefined;
      // Without the v3 tables the conversation is kept in memory for the length of the run.
      const memory: ConversationMessage[] = [];
      const profileFor = (request: ArchitectModelRequest) =>
        request.kind === "repair" || request.kind === "placement"
          ? ({ kind: "patch_repair" } as const)
          : ({ kind: "architecture", criticality: "critical", retryAttempt: request.repairPass } as const);
      const instructionFor = (request: ArchitectModelRequest): string =>
        request.kind === "synthesis"
          ? [request.synthesisInput, request.instruction].filter((part) => part !== undefined && part !== "").join("\n")
          : (request.instruction ?? "");
      return {
        complete: async (request: ArchitectModelRequest): Promise<string> => {
          const common = {
            expectJson: true,
            allowUnparsedJson: true,
            feature: "system-architecture",
            stage: "architecture",
            activityLabel: "Architecture",
          } as const;
          const instruction = instructionFor(request);
          // A repair or a regeneration means the draft before it was turned down.
          const found = request.violations.length;
          if (request.kind !== "synthesis" && found > 0) {
            gateway.noteAnswerChecked?.({ projectId, stage: "architecture", label: "Architecture", problems: request.violations.map((v) => v.message) });
          }
          const activityLabel = request.kind === "synthesis" || found === 0 ? "Architecture" : `Architecture · fix ${String(found)} ${found === 1 ? "problem" : "problems"}`;
          let parsed: Record<string, unknown> | undefined;
          let text: string;
          if (sessions !== undefined) {
            if (request.kind === "synthesis" || session === undefined) {
              const spec = {
                projectId,
                stage: "architecture",
                key: "system",
                revision: revisionId,
                role: "architect",
                rolePrompt: SYSTEM_ARCHITECT_PROMPT,
                stageGuide: SYSTEM_ARCHITECT_ZONE2,
                promptVersion: "system-architect@1",
              } as const;
              session = sessions.open(spec);
              // A re-run at the same revision starts a fresh conversation; the old one stays for audit.
              if (session.history().length > 0) {
                session.close();
                session = sessions.open(spec);
              }
            }
            const result = await session.ask({ instruction, taskProfile: profileFor(request), ...common, activityLabel, attempt: (request.repairPass ?? 0) + 1 });
            parsed = result.parsed;
            text = result.text;
          } else {
            const result = await strongAdapter.completeTurn({
              systemPrompt: SYSTEM_ARCHITECT_PROMPT,
              zone2: SYSTEM_ARCHITECT_ZONE2,
              messages: [...(request.kind === "synthesis" ? [] : memory), { role: "user", text: instruction }],
              taskProfile: profileFor(request),
              ...common,
              activityLabel,
              attempt: (request.repairPass ?? 0) + 1,
            });
            if (request.kind === "synthesis") memory.length = 0;
            memory.push({ role: "user", text: instruction }, { role: "assistant", text: result.text });
            parsed = result.parsed;
            text = result.text;
          }
          return parsed ? JSON.stringify(parsed) : text;
        },
      };
    }
    throw new Error("ArchitectureStage requires either an ArchitectModelPort or a ModelGateway.");
  }

  /** Titles of saved features that have no counterpart, by id or title, in the new design. */
  private featuresThatWouldBeLost(nodes: readonly SystemArchGraphNode[]): string[] {
    const saved = this.stateDb.writer.all(
      "SELECT id, title FROM nodes WHERE kind = 'feature' AND status = 'active' AND id <> 'phase0-foundation'",
    ) as readonly { id?: unknown; title?: unknown }[];
    const features = nodes.filter((node) => node.kind === "feature");
    const known = new Set(features.flatMap((node) => [node.id, node.title.toLowerCase()]));
    return saved
      .filter((row) => !known.has(String(row.id)) && !known.has(String(row.title).toLowerCase()))
      .map((row) => String(row.title));
  }

  private preflightDiscoveryIssues(): {
    readonly reason: "unresolved_contradictions" | "missing_decision";
    readonly issues: readonly ArchitectureIssue[];
  } {
    const issues: ArchitectureIssue[] = [];
    const conflictRows = this.stateDb.writer.all(
      `SELECT id, subject FROM inbox_items WHERE kind = 'conflict' AND status = 'open' ORDER BY id`,
    ) as readonly Record<string, unknown>[];
    for (const row of conflictRows) {
      const id = typeof row.id === "string" ? row.id : "conflict";
      const subject = typeof row.subject === "string" ? row.subject : "Open discovery conflict";
      issues.push({
        code: "unresolved_contradictions",
        message: subject,
        ids: [id],
        cycle: [],
      });
    }

    const edgeConflicts = this.stateDb.writer.all(
      `SELECT src, dst FROM edges WHERE type = 'contradicts' AND valid_to_rev IS NULL ORDER BY src, dst`,
    ) as readonly Record<string, unknown>[];
    for (const row of edgeConflicts) {
      const src = typeof row.src === "string" ? row.src : "";
      const dst = typeof row.dst === "string" ? row.dst : "";
      issues.push({
        code: "unresolved_contradictions",
        message: `Unresolved contradicts edge ${src} -> ${dst}`,
        ids: [src, dst].filter((id) => id.length > 0),
        cycle: [],
      });
    }

    if (issues.length > 0) {
      return { reason: "unresolved_contradictions", issues };
    }

    const openMustAsk = this.stateDb.writer.all(
      `SELECT id, title FROM nodes
        WHERE kind = 'decision'
          AND status IN ('draft', 'active')
          AND json_extract(fields, '$.must_ask') = 1
          AND (basis IS NULL OR json_extract(fields, '$.status') = 'open')
        ORDER BY id`,
    ) as readonly Record<string, unknown>[];
    for (const row of openMustAsk) {
      const id = typeof row.id === "string" ? row.id : "decision";
      const title = typeof row.title === "string" ? row.title : "Unsettled required decision";
      issues.push({
        code: "missing_decision",
        message: `Required decision ${id} (${title}) is not settled.`,
        ids: [id],
        cycle: [],
      });
    }

    return { reason: "missing_decision", issues };
  }

  private buildSynthesisInput(input: ArchitectureStageInput): SynthesisInput {
    const decisions = input.decisions ?? this.readSettledDecisionsFromStateDb();
    const requirements = input.requirements ?? this.readRequirementsFromStateDb();
    // E7: the owner's folder read (only when they asked for one) enters as an "Existing code" research fact. Stored
    // copies of that fact are dropped first, so a changed or cleared summary is what the architect sees.
    const storedFacts = (input.researchFacts ?? this.readResearchFactsFromStateDb()).filter(
      (fact) => fact.id !== EXISTING_CODE_FACT_ID,
    );
    const researchFacts = [...storedFacts, ...existingCodeResearchFacts(this.stateDb.getMeta(META_EXISTING_CODE_SUMMARY), wholeDocumentsText(this.stateDb, META_USER_DOCUMENTS), this.stateDb.getMeta(META_LONG_MESSAGES), this.stateDb.getMeta(META_ATTACHED_FILES_FULL) || this.stateDb.getMeta(META_ATTACHED_FILES))];
    // With a product plan, rules an earlier design made are not handed to the next one.
    const fromState = input.product ? [] : this.readCrossCuttingRulesFromStateDb();
    const fromInput = input.crossCuttingRules ?? [];
    const seenRules = new Set<string>();
    const crossCuttingRules = [...fromInput, ...fromState].filter((rule) => {
      if (input.product && /^rule:M\d/.test(rule.id)) return false;
      if (seenRules.has(rule.id)) return false;
      seenRules.add(rule.id);
      return true;
    });

    return {
      mode: input.mode ?? ((input.observedSubsystems?.length ?? 0) > 0 ? "brownfield" : "greenfield"),
      decisions,
      requirements,
      ...(input.product ? { product: input.product } : {}),
      ...(input.noSignIn ? { noSignIn: true } : {}),
      ...(input.projectKind === "cli_tool" || input.projectKind === "api_service" ? { web: false } : {}),
      researchFacts,
      crossCuttingRules,
      ...(input.observedSubsystems ? { observedSubsystems: input.observedSubsystems } : {}),
      ...(input.touchedSubsystemIds ? { touchedSubsystemIds: input.touchedSubsystemIds } : {}),
      ...(input.authorizedRewrites ? { authorizedRewrites: input.authorizedRewrites } : {}),
      ...(input.initialDraftRaw ? { initialDraftRaw: input.initialDraftRaw } : {}),
      ...(input.initialViolations ? { initialViolations: input.initialViolations } : {}),
    };
  }

  private readSettledDecisionsFromStateDb(): SynthesisInput["decisions"] {
    const rows = this.stateDb.writer.all(
      `SELECT id, title, text, basis, fields FROM nodes
        WHERE kind = 'decision' AND status = 'active' AND basis IN ('explicit', 'derived', 'delegated')
        ORDER BY id`,
    ) as readonly Record<string, unknown>[];
    return rows.map((row) => {
      const basis = row.basis === "derived" || row.basis === "delegated" ? row.basis : "explicit";
      return {
        id: String(row.id),
        title: String(row.title),
        text: typeof row.text === "string" && row.text.length > 0 ? row.text : String(row.title),
        basis,
      };
    });
  }

  private readRequirementsFromStateDb(): SynthesisInput["requirements"] {
    const rows = this.stateDb.writer.all(
      `SELECT id, kind, title, text, basis, fields FROM nodes
        WHERE kind IN ('spec_item', 'edge_case', 'rule', 'journey') AND status = 'active'
        ORDER BY id`,
    ) as readonly Record<string, unknown>[];
    const result: Array<SynthesisInput["requirements"][number]> = [];
    for (const row of rows) {
      const fields = parseJsonRecord(row.fields);
      if (row.kind === "rule" && fields.system_rule === true) continue;
      const kind =
        row.kind === "edge_case" || row.kind === "rule" || row.kind === "journey" ? row.kind : "spec_item";
      const basis =
        row.basis === "derived" ||
        row.basis === "delegated" ||
        row.basis === "defaulted" ||
        row.basis === "proposed" ||
        row.basis === "observed"
          ? row.basis
          : "explicit";
      const scope =
        fields.scope === "deferred" || fields.scope === "out_of_scope" || fields.scope === "in_scope"
          ? fields.scope
          : undefined;
      result.push({
        id: String(row.id),
        kind,
        title: String(row.title),
        text: typeof row.text === "string" && row.text.length > 0 ? row.text : String(row.title),
        basis,
        ...(scope ? { scope } : {}),
      });
    }
    return result;
  }

  private readResearchFactsFromStateDb(): SynthesisInput["researchFacts"] {
    const rows = this.stateDb.writer.all(
      `SELECT id, title, text FROM nodes WHERE kind = 'research_fact' AND status = 'active' ORDER BY id`,
    ) as readonly Record<string, unknown>[];
    return rows.map((row) => ({
      id: String(row.id),
      title: String(row.title),
      text: typeof row.text === "string" && row.text.length > 0 ? row.text : String(row.title),
    }));
  }

  private readCrossCuttingRulesFromStateDb(): SynthesisInput["crossCuttingRules"] {
    const rows = this.stateDb.writer.all(
      `SELECT id, text, fields FROM nodes WHERE kind = 'rule' AND status = 'active' ORDER BY id`,
    ) as readonly Record<string, unknown>[];
    const rules: Array<SynthesisInput["crossCuttingRules"][number]> = [];
    for (const row of rows) {
      const fields = parseJsonRecord(row.fields);
      if (fields.system_rule !== true) continue;
      const scopeRaw = parseJsonRecord(fields.scope_predicate);
      const any = Array.isArray(scopeRaw.any) ? scopeRaw.any.filter((x): x is string => typeof x === "string") : [];
      const all = Array.isArray(scopeRaw.all) ? scopeRaw.all.filter((x): x is string => typeof x === "string") : [];
      if (any.length + all.length === 0) continue;
      rules.push({
        id: String(row.id),
        text: typeof row.text === "string" ? row.text : String(row.id),
        scope: { any, all },
        checkKind: typeof fields.check_kind === "string" ? fields.check_kind : "contract",
      });
    }
    return rules;
  }

  /** `newRules`: with a product plan the rules of an earlier design go with it, or they would contradict the new one. */
  private persistToStateDb(nodes: readonly SystemArchGraphNode[], edges: readonly GraphEdge[], now: number, newRules: boolean): void {
    const kg = bindKnowledgeGraph(this.stateDb);
    const existingById = readExistingNodes(this.stateDb);
    const nameRows = readNameRows(this.stateDb);
    const incomingArchIds = new Set(nodes.filter((node) => VALID_NODE_KINDS.has(node.kind)).map((node) => node.id));
    const incomingNames = new Set<string>();
    for (const node of nodes) {
      for (const name of extractLogicalNames(node.fields)) incomingNames.add(nameKey(name.kind, name.value));
    }
    const activeNameOwners = new Set(nameRows.map((row) => row.ownerNode));
    const collidingNameOwners = new Set(
      nameRows.filter((row) => incomingNames.has(nameKey(row.kind, row.value))).map((row) => row.ownerNode),
    );

    const supersedeNodeIds = new Set<string>();
    const replaceExistingArchIds = new Set<string>();
    for (const existing of existingById.values()) {
      if (existing.status !== "active") continue;
      const managed = isArchitectureManagedNode(existing.kind, existing.fields)
        || (newRules && existing.kind === "rule" && existing.fields.system_rule === true);
      if (!managed && !collidingNameOwners.has(existing.id)) continue;
      if (incomingArchIds.has(existing.id)) {
        replaceExistingArchIds.add(existing.id);
        if (activeNameOwners.has(existing.id)) supersedeNodeIds.add(existing.id);
      } else {
        supersedeNodeIds.add(existing.id);
      }
    }

    const retireEdgeMutations: Array<{ op: "retire"; src: string; type: string; dst: string }> = [];
    const seenRetires = new Set<string>();
    for (const edge of readCurrentEdges(this.stateDb)) {
      if (!VALID_EDGE_TYPES.has(edge.type)) continue;
      const srcLeaves = supersedeNodeIds.has(edge.src) || replaceExistingArchIds.has(edge.src);
      const dstLeaves = supersedeNodeIds.has(edge.dst) && !incomingArchIds.has(edge.dst);
      if (!srcLeaves && !dstLeaves) continue;
      const key = `${edge.src}\u0000${edge.type}\u0000${edge.dst}`;
      if (seenRetires.has(key)) continue;
      seenRetires.add(key);
      retireEdgeMutations.push({ op: "retire", src: edge.src, type: edge.type, dst: edge.dst });
    }

    if (supersedeNodeIds.size > 0 || retireEdgeMutations.length > 0) {
      kg.commitChangeSet({
        origin: "planner",
        author: "system-architect@1",
        summary: "supersede prior system architecture",
        createdAt: now,
        nodes: [...supersedeNodeIds].map((id) => ({ op: "retire" as const, id, status: "superseded" as const })),
        edges: retireEdgeMutations,
      });
    }

    const nodeMutations: Array<
      | {
          op: "create";
          id: string;
          kind: string;
          title: string;
          text: string;
          status: "draft" | "active";
          fields: Record<string, unknown>;
          ownerRole?: string;
        }
      | {
          op: "update";
          id: string;
          class: "compatible";
          title: string;
          text: string;
          status: "draft" | "active";
          fields: Record<string, unknown>;
          ownerRole?: string;
        }
    > = [];
    const seenNodeIds = new Set<string>();
    const claimedNames = new Set<string>();
    // Primary owners (features, entities, arch_nodes) claim logical names before secondary contract nodes.
    const orderedNodes = [
      ...nodes.filter((node) => node.kind !== "contract"),
      ...nodes.filter((node) => node.kind === "contract"),
    ];
    for (const node of orderedNodes) {
      if (!VALID_NODE_KINDS.has(node.kind)) continue;
      if (seenNodeIds.has(node.id)) {
        this.onLog?.("warn", "architecture.persist.duplicate_node_dropped", { nodeId: node.id, kind: node.kind });
        continue;
      }
      seenNodeIds.add(node.id);
      const fields = sanitizeFieldsForStateDb(node.fields, claimedNames, (kind, value) => {
        this.onLog?.("warn", "architecture.persist.duplicate_name_dropped", { nodeId: node.id, kind, value });
      });
      const ownerRole = typeof node.fields.owner === "string" ? node.fields.owner : undefined;
      const shared = {
        id: node.id,
        title: node.title,
        text: node.text,
        status: toNodeStatus(node.status),
        fields,
        ...(ownerRole ? { ownerRole } : {}),
      };
      const existing = existingById.get(node.id);
      if (!existing) {
        nodeMutations.push({ op: "create", kind: node.kind, ...shared });
        continue;
      }
      if (existing.kind === node.kind && isArchitectureManagedNode(node.kind, node.fields)) {
        nodeMutations.push({ op: "update", class: "compatible", ...shared });
      }
    }

    const knownIds = new Set<string>([
      ...[...existingById.values()]
        .filter((row) => row.status === "active" && !supersedeNodeIds.has(row.id))
        .map((row) => row.id),
      ...nodeMutations.map((node) => node.id),
    ]);
    const activeEdges = new Set(readCurrentEdges(this.stateDb).map((edge) => `${edge.src}\u0000${edge.type}\u0000${edge.dst}`));
    const edgeMutations: Array<{ op: "create"; src: string; type: string; dst: string }> = [];
    for (const edge of edges) {
      const normalizedType = edge.type === "justified_by" ? "cites" : edge.type;
      if (!VALID_EDGE_TYPES.has(normalizedType)) continue;
      if (!knownIds.has(edge.src) || !knownIds.has(edge.dst)) continue;
      const key = `${edge.src}\u0000${normalizedType}\u0000${edge.dst}`;
      if (activeEdges.has(key)) continue;
      activeEdges.add(key);
      edgeMutations.push({ op: "create", src: edge.src, type: normalizedType, dst: edge.dst });
    }

    if (nodeMutations.length > 0 || edgeMutations.length > 0) {
      kg.commitChangeSet({
        origin: "planner",
        author: "system-architect@1",
        summary: "system architecture synthesis",
        createdAt: now,
        nodes: nodeMutations,
        edges: edgeMutations,
      });
    }
    this.stateDb.setMeta("skeleton_locked", "true");
  }
}

function buildLockedSummary(
  projectId: string,
  projectKind: ProjectKind,
  nodes: readonly SystemArchGraphNode[],
): LockedArchitectureSummary {
  const features = nodes
    .filter((node) => node.kind === "feature" && node.id !== PHASE0_FOUNDATION && node.status === "active")
    .map((node) => node.id)
    .sort((a, b) => a.localeCompare(b));

  const tables: LockedTableSummary[] = nodes
    .filter((node) => node.kind === "arch_node" && node.fields.arch_role === "entity" && node.status === "active")
    .map((node) => {
      const tableName = typeof node.fields.table === "string" ? node.fields.table : node.title;
      const rawCols = Array.isArray(node.fields.columns) ? node.fields.columns : [];
      const columns = rawCols.flatMap((col) => {
        if (typeof col !== "object" || col === null || Array.isArray(col)) return [];
        const rec = col as Record<string, unknown>;
        if (typeof rec.name !== "string" || typeof rec.type !== "string") return [];
        return [{ name: rec.name, type: rec.type, nullable: rec.nullable === true }];
      });
      return {
        name: tableName,
        locked: node.fields.skeleton_locked === true,
        columns,
      };
    });

  const stackNames = nodes
    .filter((node) => node.kind === "arch_node" && node.fields.arch_role === "stack" && node.status === "active")
    .map((node) => node.title);
  const authNode = nodes.find((node) => node.id === "arch:auth");
  return {
    schema: "system-architect@1",
    projectId,
    projectKind,
    featureIds: features,
    database: tables.length > 0,
    auth: authNode !== undefined,
    locked: true,
    tables,
    ...(stackNames.length > 0 ? { stack: stackNames } : {}),
  };
}

function isArchitectureManagedNode(kind: string, fields: Readonly<Record<string, unknown>>): boolean {
  if (kind === "feature" || kind === "arch_node" || kind === "contract") return true;
  return kind === "decision" && fields.adr === true;
}

function extractLogicalNames(fields: Readonly<Record<string, unknown>>): ReadonlyArray<{ kind: string; value: string }> {
  const names = fields.names;
  if (!Array.isArray(names)) return [];
  const extracted: Array<{ kind: string; value: string }> = [];
  for (const entry of names) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const kind = (entry as { kind?: unknown }).kind;
    const value = (entry as { value?: unknown }).value;
    if (typeof kind !== "string" || kind.length === 0 || typeof value !== "string" || value.length === 0) continue;
    extracted.push({ kind, value });
  }
  return extracted;
}

function nameKey(kind: string, value: string): string {
  return `${kind}\u0000${value}`;
}

interface StoredNodeRow {
  readonly id: string;
  readonly kind: string;
  readonly status: string;
  readonly fields: Record<string, unknown>;
}

function readExistingNodes(stateDb: ConstructorParameters<typeof ArchitectureStage>[0]["stateDb"]): Map<string, StoredNodeRow> {
  const existingById = new Map<string, StoredNodeRow>();
  const rows = stateDb.writer.all("SELECT id, kind, status, fields FROM nodes") as readonly Record<string, unknown>[];
  for (const row of rows) {
    if (typeof row.id !== "string" || typeof row.kind !== "string" || typeof row.status !== "string") continue;
    existingById.set(row.id, {
      id: row.id,
      kind: row.kind,
      status: row.status,
      fields: parseJsonRecord(row.fields),
    });
  }
  return existingById;
}

function readNameRows(
  stateDb: ConstructorParameters<typeof ArchitectureStage>[0]["stateDb"],
): ReadonlyArray<{ kind: string; value: string; ownerNode: string }> {
  const rows = stateDb.writer.all("SELECT kind, value, owner_node FROM names") as readonly Record<string, unknown>[];
  const names: Array<{ kind: string; value: string; ownerNode: string }> = [];
  for (const row of rows) {
    if (typeof row.kind !== "string" || typeof row.value !== "string" || typeof row.owner_node !== "string") continue;
    names.push({ kind: row.kind, value: row.value, ownerNode: row.owner_node });
  }
  return names;
}

function readCurrentEdges(
  stateDb: ConstructorParameters<typeof ArchitectureStage>[0]["stateDb"],
): ReadonlyArray<{ src: string; type: string; dst: string }> {
  const rows = stateDb.writer.all(
    "SELECT src, type, dst FROM edges WHERE valid_to_rev IS NULL",
  ) as readonly Record<string, unknown>[];
  const edges: Array<{ src: string; type: string; dst: string }> = [];
  for (const row of rows) {
    if (typeof row.src !== "string" || typeof row.type !== "string" || typeof row.dst !== "string") continue;
    edges.push({ src: row.src, type: row.type, dst: row.dst });
  }
  return edges;
}

function isCanvasArchitectureNode(node: SystemArchGraphNode): boolean {
  if (node.status !== "active") return false;
  if (node.fields.arch_role === "doc_section") return false;
  if (node.kind === "feature" || node.kind === "arch_node" || node.kind === "contract" || node.kind === "rule") {
    return true;
  }
  return node.kind === "decision" && node.fields.adr === true;
}

function sanitizeFieldsForStateDb(
  fields: Readonly<Record<string, unknown>>,
  claimedNames?: Set<string>,
  onDuplicateName?: (kind: string, value: string) => void,
): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (key === "depends_on" || key === "implements" || key === "verifies" || key === "consumes") {
      continue;
    }
    if (key === "names" && Array.isArray(value)) {
      const uniqueNames: Array<Record<string, unknown>> = [];
      for (const entry of value) {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
        const record = entry as Record<string, unknown>;
        const kind = typeof record.kind === "string" ? record.kind.trim() : "";
        const val = typeof record.value === "string" ? record.value.trim() : "";
        if (kind.length === 0 || val.length === 0) continue;
        const logicalKey = nameKey(kind, val);
        if (claimedNames?.has(logicalKey)) {
          onDuplicateName?.(kind, val);
          continue;
        }
        claimedNames?.add(logicalKey);
        uniqueNames.push({ ...record, kind, value: val });
      }
      if (uniqueNames.length > 0) next.names = uniqueNames;
      continue;
    }
    next[key] = value;
  }
  return next;
}

function toNodeStatus(status: string): "draft" | "active" {
  return status === "draft" ? "draft" : "active";
}

function summarizeArchitectureFailure(
  reason: ArchitectureStageFailed["reason"],
  violations: readonly ArchitectureViolation[],
): string {
  if (reason === "synthesis_over_budget") {
    return "Architecture synthesis exceeded its word budget. Click Retry planning to regenerate a concise skeleton.";
  }
  const raw = violations[0]?.message ?? "Invalid architecture JSON output.";
  const segments = raw
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  const first = segments[0]?.slice(0, 140) ?? "Schema mismatch";
  if (segments.length <= 1) {
    return `Architecture synthesis failed schema validation (${first}). Click Retry planning to try again.`;
  }
  return `Architecture synthesis failed schema validation (${String(segments.length)} issues; first: ${first}). Click Retry planning to try again.`;
}

function toIssue(violation: ArchitectureViolation): ArchitectureIssue {
  return {
    code: violation.code,
    message: violation.message,
    ids: [...violation.ids],
    cycle: [...violation.cycle],
  };
}

function dedupeViolations(violations: readonly ArchitectureViolation[]): ArchitectureViolation[] {
  const seen = new Set<string>();
  const unique: ArchitectureViolation[] = [];
  for (const item of violations) {
    const key = `${item.code}\u0000${item.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }
  return unique;
}

function parseJsonRecord(value: unknown): Record<string, unknown> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value !== "string" || value.length === 0) return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch (error) {
    if (error instanceof SyntaxError) return {};
    throw error;
  }
}
