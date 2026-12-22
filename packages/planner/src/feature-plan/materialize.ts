import { featureJourneyTestPath, splitModuleExport } from "./journey-script.js";
import type { HeldBackCase, RelationSource } from "./types.js";
import type {
  ContractInput,
  EntityInput,
  FeaturePlanDocument,
  PlannedTask,
  RequirementInput,
} from "./types.js";

export interface MaterializeInput {
  readonly featureId: string;
  readonly featureTitle: string;
  readonly requirements: readonly RequirementInput[];
  readonly contracts: readonly ContractInput[];
  readonly entities: readonly EntityInput[];
  readonly plan: FeaturePlanDocument;
  readonly sealed: readonly HeldBackCase[];
  readonly includeTaskIds: ReadonlySet<string> | null;
  readonly includeRequirementIds: ReadonlySet<string> | null;
}

export function materialize(input: MaterializeInput): RelationSource[] {
  const full = input.includeTaskIds === null && input.includeRequirementIds === null;
  const sources: RelationSource[] = [];
  if (full) {
    sources.push(featureNode(input.featureId, input.featureTitle));
    for (const contract of input.contracts) sources.push(contractNode(contract, input.featureId));
    for (const entity of input.entities) sources.push(entityNode(entity, input.featureId));
  }
  for (const requirement of input.requirements) {
    if (input.includeRequirementIds && !input.includeRequirementIds.has(requirement.id)) continue;
    sources.push(requirementNode(requirement, input.featureId));
  }
  const tasks = taskList(input.plan).filter((task) => input.includeTaskIds === null || input.includeTaskIds.has(task.id));
  for (const task of tasks) {
    sources.push(taskNode(task, input.featureId));
    for (const check of task.checks) sources.push(visibleCheckNode(check, input.featureId));
  }
  if (full || input.includeTaskIds?.has(input.plan.integration.id)) {
    // The journey check may already be present because the integration task lists it. Tag that
    // existing source instead of skipping it, so the queue can still find the feature journey.
    const journeyIndex = sources.findIndex((source) => source.id === input.plan.journeyCheck.id);
    const existing = journeyIndex >= 0 ? sources[journeyIndex] : undefined;
    const scriptPath = featureJourneyTestPath(input.featureId);
    const steps = input.plan.journey === undefined ? {} : { journey_steps: input.plan.journey };
    if (existing !== undefined) {
      sources[journeyIndex] = {
        ...existing,
        fields: { ...existing.fields, gate: "feature_journey", script_path: scriptPath, ...steps },
      };
    } else {
      const node = visibleCheckNode(input.plan.journeyCheck, input.featureId, "feature_journey");
      sources.push({ ...node, fields: { ...node.fields, script_path: scriptPath, ...steps } });
    }
  }
  for (const sealed of input.sealed) {
    const requirementId = sealed.requirementIds[0];
    if (!requirementId) continue;
    if (input.includeRequirementIds && !input.includeRequirementIds.has(requirementId)) continue;
    sources.push(sealedCheckNode(sealed, input.featureId));
  }
  return sources;
}

function taskList(plan: FeaturePlanDocument): PlannedTask[] {
  const integrationIncluded = plan.tasks.some((task) => task.id === plan.integration.id);
  return integrationIncluded ? [...plan.tasks] : [...plan.tasks, plan.integration];
}

function featureNode(featureId: string, title: string): RelationSource {
  return {
    id: featureId,
    kind: "feature",
    title,
    text: title,
    featureId,
    fields: { title },
  };
}

function requirementNode(requirement: RequirementInput, featureId: string): RelationSource {
  return {
    id: requirement.id,
    kind: requirement.nodeKind,
    title: requirement.title,
    text: requirement.ears,
    featureId,
    fields: {
      ears: requirement.ears,
      oracle_sketch: requirement.oracleSketch,
      touches: requirement.touches,
      trivial: requirement.trivial,
      check_kind: requirement.kind,
      entry_point: requirement.entryPoint,
      rule_id: requirement.ruleId,
      belongs_to: [featureId],
    },
  };
}

function contractNode(contract: ContractInput, featureId: string): RelationSource {
  const httpRoute = contract.route.trim();
  const schemaText = contract.schemaText && contract.schemaText.length > 0 ? contract.schemaText : contract.title;
  return {
    id: contract.id,
    kind: "contract",
    title: contract.title,
    text: schemaText,
    featureId,
    fields: {
      entry_point: contract.entryPoint,
      schema_name: contract.schemaName,
      ...(httpRoute.length > 0 ? { route: httpRoute } : {}),
      schema_text: schemaText,
      ...(contract.consumers ? { consumers: contract.consumers } : {}),
      ...(contract.method ? { method: contract.method } : {}),
      belongs_to: [featureId],
      ...(contract.response
        ? {
            response_fields: contract.response.fields,
            response_shape: contract.response.shape,
            collection_field: contract.response.collectionField,
          }
        : {}),
      ...(contract.queryFields ? { query_fields: contract.queryFields } : {}),
      ...(contract.bodyFields ? { body_fields: contract.bodyFields } : {}),
      ...(contract.errorResponse ? { error_response_fields: contract.errorResponse.fields } : {}),
    },
  };
}

function entityNode(entity: EntityInput, featureId: string): RelationSource {
  return {
    id: entity.id,
    kind: "arch_node",
    title: entity.title,
    text: entity.table ?? entity.title,
    featureId,
    fields: {
      touches: entity.touches,
      belongs_to: [featureId],
      arch_role: "entity",
      ...(entity.table ? { table: entity.table } : {}),
      ...(entity.columns ? { columns: entity.columns } : {}),
      ...(entity.relations ? { relations: entity.relations } : {}),
    },
  };
}

function taskNode(task: PlannedTask, featureId: string): RelationSource {
  const fields: Record<string, unknown> = {
    goal: task.goal,
    write_scope: task.writeScope,
    files: task.files,
    touches: task.touches,
    level: task.level,
    task_type: task.taskType,
    behavior: task.behaviors[0],
    behaviors: task.behaviors,
    exports: task.exports ?? [],
    feature: featureId,
    implements: task.requirementIds,
    depends_on: task.dependsOn,
    belongs_to: [featureId],
    consumes_contract: task.contractIds,
    touches_entity: task.entityIds,
  };
  // Cross-feature { feature, export } uses must not be stored under `consumes`: that key is a
  // reserved relation list of node ids (RELATION_KEYS), and the normalizer rejects objects there
  // with "consumes must be an array of node ids".
  if (task.consumes && task.consumes.length > 0) fields.consumed_exports = task.consumes;
  if (task.integrationSlot) fields.integration_slot = task.integrationSlot;
  return {
    id: task.id,
    kind: "task",
    title: task.goal,
    text: task.behaviors.join("; "),
    featureId,
    fields,
  };
}

function visibleCheckNode(
  check: {
    readonly id: string;
    readonly kind: string;
    readonly requirementIds: readonly string[];
    readonly entryPoint: string;
    readonly exportName?: string;
    readonly example: { readonly input: string; readonly expected: string; readonly assertion: string };
  },
  featureId: string,
  gate?: "feature_journey",
): RelationSource {
  const named = splitModuleExport(check.entryPoint, check.exportName ?? null);
  return {
    id: check.id,
    kind: "check",
    title: check.id,
    text: check.example.assertion,
    featureId,
    fields: {
      visibility: "visible",
      kind: check.kind,
      entry_point: named.entryPoint,
      ...(named.exportName !== null ? { export: named.exportName } : {}),
      assertion: check.example.assertion,
      input: check.example.input,
      expected: check.example.expected,
      feature: featureId,
      verifies: check.requirementIds,
      belongs_to: [featureId],
      ...(gate === undefined ? {} : { gate }),
    },
  };
}

function sealedCheckNode(check: HeldBackCase, featureId: string): RelationSource {
  const named = splitModuleExport(check.entryPoint, check.exportName ?? null);
  return {
    id: check.checkId,
    kind: "check",
    title: "Sealed check",
    text: "",
    featureId,
    fields: {
      visibility: "held_back",
      sealed: true,
      entry_point: named.entryPoint,
      ...(named.exportName !== null ? { export: named.exportName } : {}),
      diversity: check.diversity,
      feature: featureId,
      verifies: check.requirementIds,
      belongs_to: [featureId],
    },
  };
}
