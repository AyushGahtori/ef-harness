/** Spec expansion: open cells, EARS and oracle builders, cell filling and readiness counts. */

import { type EdgeCreate, type KnowledgeGraphRepo, type NodeCreate } from "@ef-harness/db";
import {
  MATRIX_CATALOG,
  MATRIX_IDS,
  hashParts,
  type CellOutcome,
  type MatrixId,
  type OpenCell,
  type RawMatrixCell,
  type ReadinessCounts,
  type SettledDecision,
  type SettledProjectGraph,
  type SpecExpanderModel,
} from "@ef-harness/spec-expansion";
import type { ModelGateway } from "../models/model-gateway.js";
import type {
  MissingSpecCell,
  ParsedDecisionInfo,
  SpecExpansionCellSummary,
  SpecExpansionMatrixSummary,
} from "./spec-expansion-stage.js";
import { hasValidDecisionBasis, toRecordedSettledBasis } from "./spec-expansion-support.js";
import { listCurrentEdges } from "./spec-expansion-contradictions.js";

export function buildOpenCells(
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
    return `entity.${cell.axisA.replace(/^entity\./, "")}.${cell.axisB}`;
  }
  if (cell.matrixId === "M04") {
    return `endpoint.${cell.axisA.replace(/^endpoint\./, "")}.${cell.axisB.replaceAll("/", ".")}`;
  }
  if (cell.matrixId === "M05") {
    return `field.${cell.axisA.replace(/^field\./, "")}.${cell.axisB}`;
  }
  if (cell.matrixId === "M06") {
    return `state.${cell.axisA.replace(/^state\./, "")}.${cell.axisB}`;
  }
  if (cell.matrixId === "M07") {
    return `integration.${cell.axisA.replace(/^integration\./, "")}.${cell.axisB}`;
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

export function buildFillerDecisions(
  decisions: readonly ParsedDecisionInfo[],
  openCells: readonly OpenCell[],
  graph: SettledProjectGraph,
): SettledDecision[] {
  const byCriterion = new Map<string, ParsedDecisionInfo>();
  for (const d of decisions) byCriterion.set(d.criterionId, d);

  const primaryRoles =
    byCriterion.get("actors.roles") ?? byCriterion.get("product.audience") ?? decisions[0]!;
  const primaryWorkflow =
    byCriterion.get("workflows.primary") ?? byCriterion.get("product.purpose") ?? decisions[0]!;
  const primaryData =
    byCriterion.get("data.entities") ?? byCriterion.get("workflows.primary") ?? decisions[0]!;
  const primaryStack =
    byCriterion.get("constraints.stack_preferences") ??
    byCriterion.get("deploy.target") ??
    byCriterion.get("delivery.platform") ??
    decisions[0]!;
  const primaryPlatform =
    byCriterion.get("delivery.platform") ?? byCriterion.get("deploy.target") ?? decisions[0]!;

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
  const skipped =
    (cell as { applicability?: string; disposition?: string }).applicability === "not_applicable" ||
    (cell as { disposition?: string }).disposition === "not_applicable";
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
    return `When a user executes ${cell.title} on ${cell.subject}, the system shall persist the lifecycle change under '${safeValue}'.`;
  }
  if (cell.matrixId === "M04") {
    if (/\/200\/201$/.test(cell.title)) return `When a caller requests ${cell.title}, the API shall answer with HTTP 200 or 201 and the result.`;
    const status =
      cell.title.match(/\b(200|201|400|401|403|404|409|422|429|500)\b/)?.[1] ??
      cell.subject.match(/\b(200|201|400|401|403|404|409|422|429|500)\b/)?.[1] ??
      "400";
    return `When a caller requests ${cell.title}, the API shall answer with HTTP ${status} using the shared error envelope.`;
  }
  if (cell.matrixId === "M05") {
    return `When ${cell.title} is validated under '${safeValue}', the system shall reject invalid input before any write and return a field-level error.`;
  }
  if (cell.matrixId === "M06") {
    const arrow = cell.title.match(/(\w+)\s*(?:→|->|\bto\b)\s*(\w+)/i);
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
  if (cell.matrixId === "M04")
    return `Input: call ${cell.title} under "${safeValue}". Observe the documented HTTP status and error envelope.`;
  if (cell.matrixId === "M06")
    return `Input: attempt the transition named in ${cell.title}. Observe the allowed state or HTTP 409.`;
  if (cell.matrixId === "M12")
    return `Input: run ${cell.title} twice. Observe the same schema and no lost rows.`;
  return `Input: execute ${cell.title} with "${safeValue}". Observe the documented status for ${cell.subject}.`;
}

export async function preparePass3Model(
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
          cells: uncovered.map((c) => ({
            cell_id: c.id,
            matrix_id: c.matrixId,
            title: c.title,
            subject: c.subject,
          })),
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

export function collectMissingCells(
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

export function buildExpandedReadinessCounts(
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
    } else if (
      outcome.disposition === "needs_review" ||
      outcome.basis === null ||
      outcome.basis === "proposed"
    ) {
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
    activeDenominator:
      settledExplicit +
      settledDerived +
      settledDelegated +
      settledDefaulted +
      openMustAsk +
      openStandard,
    transitivePrereqsMet: true,
  };
}

export function toCellSummaries(
  openCells: readonly OpenCell[],
  outcomes: readonly CellOutcome[],
): SpecExpansionCellSummary[] {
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

export function persistExpandedCellOutcomes(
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

export function summarizeMatrices(
  applicability: ReadonlyArray<{
    readonly matrixId: MatrixId;
    readonly active: boolean;
    readonly skippedReason: string | null;
  }>,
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
    const notApplicableCount = matrixOutcomes.filter(
      (o) => o.disposition === "not_applicable",
    ).length;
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
