/** The state.db-backed depth decision store used by discovery. */

import {
  AcceptAllRecommendedAction,
  AutopilotDelegationEngine,
  ChosenForYouLedger,
  MustAskPolicyFloor,
  StageDepthController,
  isProjectStage,
  type CriterionState,
  type DecisionFields,
  type DecisionRecord,
  type DepthCatalogEntry,
  type DepthDecision,
  type ProjectStage,
} from "@ef-harness/discovery";
import { type ActiveProjectRuntime } from "../project/project-runtime.js";
import {
  isDecisionMustAsk,
  patchRawJsonField,
  readNodeFieldsRaw,
} from "./discovery-controller-support.js";

export interface DepthRuntime {
  readonly floor: MustAskPolicyFloor;
  readonly stages: StageDepthController;
  readonly acceptAll: AcceptAllRecommendedAction;
  readonly autopilot: AutopilotDelegationEngine;
  readonly ledger: ChosenForYouLedger;
}

const STAGE_META_KEY = "discovery_project_stage";

/**
 * Adapts `DiscoveryDbRepo` + `ProjectStateDb` to the `DecisionStore` interface
 * expected by `StageDepthController`, `AutopilotDelegationEngine`,
 * `AcceptAllRecommendedAction`, and `ChosenForYouLedger`.
 */
export class StateDbDepthDecisionStore {
  readonly workItemId: string;

  constructor(
    private readonly runtime: ActiveProjectRuntime,
    private readonly catalog: readonly DepthCatalogEntry[],
    private readonly defaultStage: ProjectStage,
    private readonly now: () => number,
  ) {
    this.workItemId = runtime.workItemId;
  }

  run<T>(_origin: string, _summary: string, work: () => T): T {
    return work();
  }

  persistedStage(): ProjectStage {
    const raw = this.runtime.stateDb.getMeta(STAGE_META_KEY);
    if (raw !== null && isProjectStage(raw)) return raw;
    return this.defaultStage;
  }

  writeStage(stage: ProjectStage): void {
    this.runtime.stateDb.setMeta(STAGE_META_KEY, stage);
  }

  list(): DepthDecision[] {
    return this.runtime.discovery.repo
      .listDecisions()
      .map((record) => this.toDepthDecision(record));
  }

  require(criterionId: string): DepthDecision {
    const found = this.runtime.discovery.repo.findDecisionByCriterion(this.workItemId, criterionId);
    if (!found) throw new Error(`unknown criterion ${criterionId}`);
    return this.toDepthDecision(found);
  }

  save(decision: DepthDecision): DepthDecision {
    const current = this.runtime.discovery.repo.getDecision(decision.nodeId);
    if (!current) throw new Error(`missing decision ${decision.nodeId}`);
    const change = this.runtime.discovery.repo.allocateChangeSet({
      origin: "kernel",
      author: "discovery",
      summary: `Save ${decision.criterionId}`,
    });
    const nextFields: DecisionFields = {
      ...stripBasisIfOpen(current.fields, decision.status),
      criterion: decision.criterionId,
      criterionId: decision.criterionId,
      status: decision.status,
      value: decision.value,
      must_ask: decision.mustAsk,
      ...(decision.basis !== undefined ? { basis: decision.basis } : {}),
      ...(decision.rationale !== undefined ? { rationale: decision.rationale } : {}),
      ...(decision.recommendedOptionId !== undefined
        ? {
            recommended_option_id: decision.recommendedOptionId,
            selectedOptionId: decision.recommendedOptionId,
          }
        : {}),
      ...(decision.delegatedAt !== undefined ? { delegated_at: String(decision.delegatedAt) } : {}),
      ...(decision.stageAtDelegation !== undefined
        ? { stage_at_delegation: decision.stageAtDelegation }
        : {}),
    };
    const updated = this.runtime.discovery.repo.updateDecision({
      id: current.id,
      title: decision.label,
      text: decision.value ?? decision.rationale ?? decision.label,
      fields: nextFields,
      changeSetId: change.id,
      rev: change.rev,
      expectedVersion: current.version,
    });
    patchRawJsonField(this.runtime.stateDb, current.id, {
      impact_level: decision.impactLevel,
      downstream_task_count: decision.downstreamTaskCount,
      label: decision.label,
      ...(decision.decisionBadge ? { decision_badge: decision.decisionBadge } : {}),
      ...(decision.mustAskClass ? { must_ask_class: decision.mustAskClass } : {}),
      ...(decision.defaultedAt !== undefined ? { defaulted_at: decision.defaultedAt } : {}),
    });
    return this.toDepthDecision(updated);
  }

  appendScope(): void {
    void this.now();
  }

  private toDepthDecision(record: DecisionRecord): DepthDecision {
    const raw = readNodeFieldsRaw(this.runtime.stateDb, record.id);
    const entry = this.catalog.find((item) => item.criterionId === record.fields.criterion);
    const status = toDepthStatus(record.fields.status);
    return {
      nodeId: record.id,
      version: record.version,
      criterionId: record.fields.criterion,
      label:
        typeof raw.label === "string" && raw.label.length > 0
          ? raw.label
          : (entry?.label ?? record.title),
      status,
      value: typeof record.fields.value === "string" ? record.fields.value : null,
      workItemId: this.workItemId,
      impactLevel: entry?.riskTier ?? "medium",
      downstreamTaskCount: entry?.downstreamTaskCount ?? 1,
      mustAsk:
        record.fields.must_ask === true ||
        raw.must_ask === true ||
        entry?.mustAskClass !== null ||
        isDecisionMustAsk(this.runtime.stateDb, record.id),
      ...(record.fields.basis ? { basis: record.fields.basis } : {}),
      ...(record.fields.rationale ? { rationale: record.fields.rationale } : {}),
      ...(record.fields.recommended_option_id
        ? { recommendedOptionId: record.fields.recommended_option_id }
        : {}),
      ...(record.fields.delegated_at && /^\d+$/.test(record.fields.delegated_at)
        ? { delegatedAt: Number(record.fields.delegated_at) }
        : {}),
      ...(record.fields.stage_at_delegation && isProjectStage(record.fields.stage_at_delegation)
        ? { stageAtDelegation: record.fields.stage_at_delegation }
        : {}),
      ...(typeof raw.decision_badge === "string" ? { decisionBadge: raw.decision_badge } : {}),
      ...(entry?.domain ? { domain: entry.domain } : {}),
      ...(entry?.conflict || status === "conflict" ? { conflict: true } : {}),
      ...(entry?.highRiskSpecExpander ? { highRiskSpecExpander: true } : {}),
      ...(entry?.ambiguousBrownfield ? { ambiguousBrownfield: true } : {}),
    };
  }
}

export function stripBasisIfOpen(fields: DecisionFields, status: string): DecisionFields {
  if (status === "settled") return fields;
  const copy = { ...fields };
  delete (copy as Record<string, unknown>).basis;
  return copy;
}

function toDepthStatus(status: DecisionFields["status"]): DepthDecision["status"] {
  if (
    status === "settled" ||
    status === "conflict" ||
    status === "partial" ||
    status === "missing"
  ) {
    return status;
  }
  return "open";
}

export function toSelectorStatus(status: DecisionFields["status"]): CriterionState["status"] {
  if (status === "asked") return "open";
  return status;
}
