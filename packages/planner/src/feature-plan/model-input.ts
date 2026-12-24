import type { DescribedResponse } from "@ef-harness/shared-contracts";

import { FeaturePlanError } from "./errors.js";
import type { PlanContext } from "./ports.js";
import { MAX_BEHAVIORS, type ArchitectureContext, type ContractInput, type RequiredRouteFile, type RequirementInput, type VisibleExample } from "./types.js";

const FORBIDDEN_ORACLE_KEYS = new Set([
  "tasks",
  "task_split",
  "write_scope",
  "worker_code",
  "implementation",
  "diff",
  "files",
]);

export interface PlannerModelInput {
  readonly featureId: string;
  readonly featureTitle: string;
  readonly requirements: readonly RequirementInput[];
  readonly contracts: readonly ContractInput[];
  readonly entities: readonly { readonly id: string; readonly title: string; readonly touches: readonly string[] }[];
  readonly impactedRequirementIds: readonly string[];
  /** Stack, feature root, owned endpoints, entity columns, upstream exports and ADRs (Q04). */
  readonly architectureContext: ArchitectureContextView;
  readonly limits: { readonly minFiles: 1; readonly maxFiles: 5; readonly maxBehaviors: typeof MAX_BEHAVIORS; readonly integrationSlot: "096" };
}

export interface ArchitectureContextView {
  readonly featureRoot: string | null;
  readonly stack: NonNullable<ArchitectureContext["stack"]>;
  readonly conventions: readonly string[];
  readonly errorEnvelope: string | null;
  readonly ownedEndpoints: NonNullable<ArchitectureContext["ownedEndpoints"]>;
  readonly consumedEndpoints: NonNullable<ArchitectureContext["consumedEndpoints"]>;
  readonly entities: readonly {
    readonly id: string;
    readonly table: string | null;
    readonly columns: readonly { readonly name: string; readonly type: string; readonly nullable: boolean }[];
  }[];
  readonly contracts: readonly { readonly id: string; readonly route: string; readonly schemaText: string | null; readonly responseType: string | null }[];
  readonly upstreamExports: NonNullable<ArchitectureContext["upstreamExports"]>;
  readonly adrs: NonNullable<ArchitectureContext["adrs"]>;
  /** Sorted by file. Empty when the architecture names no required route files. */
  readonly requiredRouteFiles: readonly RequiredRouteFile[];
  /** Absent when this feature has no page. */
  readonly screens?: NonNullable<ArchitectureContext["screens"]>;
  /** The app was built before, so Phase 0 does not run again: this feature adds the tables and columns it needs itself. */
  readonly databaseExists?: true;
  readonly product?: NonNullable<ArchitectureContext["product"]>;
}

export interface OracleRequirementView {
  readonly id: string;
  readonly title: string;
  readonly ears: string;
  readonly oracleSketch: string;
  readonly trivial: boolean;
  readonly nodeKind: RequirementInput["nodeKind"];
  readonly kind: RequirementInput["kind"];
  readonly entryPoint: string;
  readonly ruleId: string | null;
  readonly contractRoute: string | null;
  readonly schemaName: string | null;
  readonly response: DescribedResponse | null;
  readonly queryFields: readonly string[] | null;
  readonly bodyFields: readonly string[] | null;
  readonly errorResponse: DescribedResponse | null;
}

export interface OracleModelInput {
  readonly featureId: string;
  readonly requirements: readonly OracleRequirementView[];
  readonly visibleExamples: readonly VisibleExample[];
}

export function buildPlannerModelInput(context: PlanContext, requirements: readonly RequirementInput[]): PlannerModelInput {
  return {
    featureId: context.featureId,
    featureTitle: context.featureTitle,
    requirements,
    contracts: context.contracts,
    entities: context.entities.map((entity) => ({
      id: entity.id,
      title: entity.title,
      touches: entity.touches,
    })),
    impactedRequirementIds: requirements.map((requirement) => requirement.id),
    architectureContext: buildArchitectureContextView(context),
    limits: { minFiles: 1, maxFiles: 5, maxBehaviors: MAX_BEHAVIORS, integrationSlot: "096" },
  };
}

/** Sorted, so the same architecture always serializes to the same bytes (prompt cache). */
export function buildArchitectureContextView(context: PlanContext): ArchitectureContextView {
  const architecture = context.architectureContext ?? {};
  const byId = <T extends { readonly id: string }>(items: readonly T[]): T[] => [...items].sort((a, b) => a.id.localeCompare(b.id));
  const byRoute = <T extends { readonly route: string; readonly method?: string }>(items: readonly T[]): T[] =>
    [...items].sort((a, b) => `${a.route} ${a.method ?? ""}`.localeCompare(`${b.route} ${b.method ?? ""}`));
  return {
    featureRoot: architecture.featureRoot ?? null,
    ...(architecture.product ? { product: architecture.product } : {}),
    ...(architecture.databaseExists ? { databaseExists: true as const } : {}),
    stack: architecture.stack ?? [],
    conventions: architecture.conventions ?? [],
    errorEnvelope: architecture.errorEnvelope ?? null,
    ownedEndpoints: byRoute(architecture.ownedEndpoints ?? []),
    consumedEndpoints: byRoute(architecture.consumedEndpoints ?? []),
    entities: byId(context.entities).map((entity) => ({
      id: entity.id,
      table: entity.table ?? null,
      columns: (entity.columns ?? []).map((column) => ({
        name: column.name,
        type: column.type,
        nullable: column.nullable,
        ...(column.unique === true ? { unique: true } : {}),
        ...(column.enum?.length ? { enum: column.enum } : {}),
        ...(column.references ? { references: column.references } : {}),
        ...(column.max_length ? { max_length: column.max_length } : {}),
      })),
    })),
    contracts: byId(context.contracts).map((contract) => ({
      id: contract.id,
      route: contract.route,
      schemaText: contract.schemaText ?? null,
      responseType: contract.responseType ?? null,
    })),
    upstreamExports: [...(architecture.upstreamExports ?? [])].sort((a, b) => a.feature.localeCompare(b.feature)),
    adrs: byId(architecture.adrs ?? []),
    ...(architecture.screens?.length ? { screens: byRoute(architecture.screens) } : {}),
    requiredRouteFiles: [...(architecture.requiredRouteFiles ?? [])].sort(
      (a, b) => a.file.localeCompare(b.file) || a.route.localeCompare(b.route),
    ),
  };
}

/**
 * oracle-author@1 sees requirements, EARS, oracle sketches, contracts, and
 * visible examples. It does not see the task split or worker code.
 */
export function buildOracleAuthorInput(input: {
  readonly featureId: string;
  readonly requirements: readonly RequirementInput[];
  readonly contracts: readonly ContractInput[];
  readonly visibleExamples: readonly VisibleExample[];
}): OracleModelInput {
  const routes = new Map(input.contracts.map((contract) => [contract.id, contract]));
  const view: OracleModelInput = {
    featureId: input.featureId,
    requirements: input.requirements.map((requirement) => {
      const contract = requirement.contractId ? routes.get(requirement.contractId) : undefined;
      return {
        id: requirement.id,
        title: requirement.title,
        ears: requirement.ears,
        oracleSketch: requirement.oracleSketch,
        trivial: requirement.trivial,
        nodeKind: requirement.nodeKind,
        kind: requirement.kind,
        entryPoint: requirement.entryPoint,
        ruleId: requirement.ruleId,
        contractRoute: contract?.route ?? null,
        schemaName: contract?.schemaName ?? null,
        response: contract?.response ?? null,
        queryFields: contract?.queryFields ?? null,
        bodyFields: contract?.bodyFields ?? null,
        errorResponse: contract?.errorResponse ?? null,
      };
    }),
    visibleExamples: input.visibleExamples.map((example) => ({
      requirementId: example.requirementId,
      kind: example.kind,
      entryPoint: example.entryPoint,
      input: example.input,
      expected: example.expected,
      assertion: example.assertion,
    })),
  };
  assertOracleInputClean(view);
  return view;
}

export function assertOracleInputClean(value: unknown, path = "input"): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertOracleInputClean(item, `${path}[${index}]`));
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (FORBIDDEN_ORACLE_KEYS.has(key)) {
      throw new FeaturePlanError(
        "oracle_input_contaminated",
        `oracle-author@1 input includes ${key}; sealed checks are authored from requirements, never from the task split or worker code`,
        { path: `${path}.${key}` },
      );
    }
    assertOracleInputClean(child, `${path}.${key}`);
  }
}

export function visibleExamplesFrom(requirements: readonly RequirementInput[], checks: readonly {
  readonly requirementIds: readonly string[];
  readonly kind: VisibleExample["kind"];
  readonly entryPoint: string;
  readonly exportName?: string | undefined;
  readonly example: { readonly input: string; readonly expected: string; readonly assertion: string };
}[]): VisibleExample[] {
  const allowed = new Set(requirements.map((requirement) => requirement.id));
  const examples: VisibleExample[] = [];
  for (const check of checks) {
    for (const requirementId of check.requirementIds) {
      if (!allowed.has(requirementId)) continue;
      examples.push({
        requirementId,
        kind: check.kind,
        // The oracle author may not use a private src/ path, so it is not shown one: the public name stands in.
        entryPoint: /^(?:src|app|packages)\//.test(check.entryPoint) ? check.exportName || calledName(check.example.input) || check.entryPoint : check.entryPoint,
        input: check.example.input,
        expected: check.example.expected,
        assertion: check.example.assertion,
      });
    }
  }
  return examples;
}

function calledName(input: string): string | null {
  return /^\s*(?:await\s+)?([A-Za-z_$][\w$]*)\s*\(/.exec(input)?.[1] ?? null;
}

export function assertNoWorkerCode(workerCode: string | null): void {
  if (workerCode && workerCode.trim().length > 0) {
    throw new FeaturePlanError(
      "oracle_input_contaminated",
      "oracle-author@1 refuses worker code; hidden checks are authored from canonical requirements only",
    );
  }
}
