import type { GoldCheck, GoldColumn, GoldContract, GoldEntity, GoldPlanInput, GoldTask } from "./types.js";

export interface AssembledPlan {
  readonly entities: readonly GoldEntity[];
  readonly contracts: readonly GoldContract[];
  readonly adrs: readonly { readonly id: string; readonly title: string; readonly choice: string }[];
  readonly env: readonly { readonly name: string; readonly required: boolean; readonly description: string }[];
  readonly risks: readonly { readonly id: string; readonly text: string }[];
  readonly stack: readonly { readonly name: string; readonly version: string; readonly boundary: string }[];
  readonly topology: readonly string[];
  readonly diagrams: readonly { readonly slug: string; readonly source: string }[];
  readonly decisions: readonly { readonly id: string; readonly title: string; readonly text: string; readonly basis: string }[];
  readonly features: readonly { readonly id: string; readonly title: string }[];
  readonly tasks: readonly GoldTask[];
  readonly conventions: readonly string[];
  readonly errorEnvelope: string;
}

export function assembleGoldPlan(input: GoldPlanInput): AssembledPlan {
  const draft = isRecord(input.draft) ? input.draft : {};
  const active = input.nodes.filter((node) => node.status === "active" || node.status === "draft");
  const entities = mergeEntities(active, draft.entities);
  const contracts = mergeContracts(active, draft.contracts);
  const adrs = mergeAdrs(active, draft.adrs);
  const env = mergeEnv(active, draft.env_manifest);
  const risks = mergeRisks(active, draft.risks);
  const stack = arrayOf(draft.stack).flatMap(stackRow);
  const topology = isRecord(draft.topology) && Array.isArray(draft.topology.directories)
    ? draft.topology.directories.filter((item): item is string => typeof item === "string")
    : [];
  const diagrams = active
    .filter((node) => node.fields.arch_role === "diagram")
    .map((node) => ({ slug: diagramSlug(node.id, String(node.fields.kind ?? node.title)), source: node.text }));
  const decisions = active
    .filter((node) => node.kind === "decision")
    .map((node) => ({
      id: node.id,
      title: node.title,
      text: node.text,
      basis: typeof node.fields.basis === "string" ? node.fields.basis : "",
    }));
  const features = featureIds(input).map((id) => ({ id, title: id }));
  const tasks = assembleTasks(input, features.map((feature) => feature.id));
  const conventions = arrayOf(draft.conventions).filter((item): item is string => typeof item === "string");
  const errorEnvelope = typeof draft.error_envelope === "string" ? draft.error_envelope : "";
  return { entities, contracts, adrs, env, risks, stack, topology, diagrams, decisions, features, tasks, conventions, errorEnvelope };
}

function assembleTasks(input: GoldPlanInput, featureIds: readonly string[]): GoldTask[] {
  const fromPlans = tasksFromPlans(input.featurePlans);
  const body = fromPlans.length > 0 ? fromPlans : input.tasks.map((task, index) => ({
    id: task.id,
    title: task.title,
    featureId: task.featureId,
    level: task.level,
    writeScope: task.writeScope,
    dependsOn: task.dependsOn,
    goal: task.title,
    checks: [],
    wave: task.band === "phase0" ? 0 : index + 1,
  }));
  const phase0 = body.filter((task) => task.featureId === "phase0-foundation" || task.id.startsWith("P0"));
  const rest = body.filter((task) => !phase0.includes(task));
  const waves = waveOf(rest, featureIds);
  return [...phase0.map((task) => ({ ...task, wave: 0 })), ...rest.map((task) => ({ ...task, wave: waves.get(task.featureId) ?? 1 }))];
}

function tasksFromPlans(plans: readonly unknown[]): GoldTask[] {
  const tasks: GoldTask[] = [];
  for (const plan of plans) {
    if (!isRecord(plan)) continue;
    const featureId = typeof plan.featureId === "string" ? plan.featureId : "";
    const rows = [...arrayOf(plan.tasks), ...(isRecord(plan.integration) ? [plan.integration] : [])];
    for (const row of rows) {
      if (!isRecord(row) || typeof row.id !== "string") continue;
      tasks.push({
        id: row.id,
        title: typeof row.goal === "string" ? row.goal : row.id,
        featureId,
        level: typeof row.level === "string" ? row.level : "Mid",
        writeScope: stringList(row.writeScope),
        dependsOn: stringList(row.dependsOn),
        goal: typeof row.goal === "string" ? row.goal : row.id,
        checks: arrayOf(row.checks).flatMap(checkFrom),
        wave: 1,
      });
    }
  }
  return tasks;
}

function checkFrom(value: unknown): GoldCheck[] {
  if (!isRecord(value) || typeof value.id !== "string") return [];
  const example = isRecord(value.example) ? value.example : {};
  return [{
    id: value.id,
    kind: typeof value.kind === "string" ? value.kind : "unit",
    entryPoint: typeof value.entryPoint === "string" ? value.entryPoint : "",
    exportName: typeof value.exportName === "string" ? value.exportName : "",
    input: typeof example.input === "string" ? example.input : "",
    expected: typeof example.expected === "string" ? example.expected : "",
    assertion: typeof example.assertion === "string" ? example.assertion : "",
  }];
}

function mergeEntities(nodes: GoldPlanInput["nodes"], raw: unknown): GoldEntity[] {
  const fromNodes = nodes
    .filter((node) => node.fields.arch_role === "entity" || node.kind === "entity")
    .map((node) => entityFrom(node.id, node.title, node.fields));
  if (fromNodes.some((entity) => entity.columns.length > 0)) return fromNodes;
  return arrayOf(raw).flatMap((item) => {
    if (!isRecord(item) || typeof item.id !== "string") return [];
    return [entityFrom(item.id, typeof item.table === "string" ? item.table : item.id, {
      table: item.table,
      owner: item.owner,
      columns: item.fields,
      relations: item.relations,
    })];
  });
}

function entityFrom(id: string, title: string, fields: Record<string, unknown>): GoldEntity {
  const columns = arrayOf(fields.columns ?? fields.fields).flatMap(columnFrom);
  return {
    id,
    table: typeof fields.table === "string" ? fields.table : title,
    owner: typeof fields.owner === "string" ? fields.owner : "",
    columns,
    relations: arrayOf(fields.relations).flatMap((item) => {
      if (!isRecord(item)) return [];
      const target = typeof item.target === "string" ? item.target : typeof item.to === "string" ? item.to : "";
      const kind = typeof item.kind === "string" ? item.kind : "ref";
      return target.length > 0 ? [{ target, kind }] : [];
    }),
  };
}

function columnFrom(value: unknown): GoldColumn[] {
  if (!isRecord(value) || typeof value.name !== "string") return [];
  return [{ name: value.name, type: typeof value.type === "string" ? value.type : "TEXT", nullable: value.nullable !== false }];
}

function mergeContracts(nodes: GoldPlanInput["nodes"], raw: unknown): GoldContract[] {
  const fromNodes = nodes.filter((node) => node.kind === "contract").map((node) => ({
    id: node.id,
    producer: typeof node.fields.owner === "string" ? node.fields.owner : "",
    consumers: stringList(node.fields.consumers),
    schema: typeof node.fields.schema_text === "string" && node.fields.schema_text.length > 0 ? node.fields.schema_text : node.text,
    route: typeof node.fields.route === "string" ? node.fields.route : "",
  }));
  if (fromNodes.length > 0) return fromNodes;
  return arrayOf(raw).flatMap((item) => {
    if (!isRecord(item) || typeof item.id !== "string") return [];
    return [{
      id: item.id,
      producer: typeof item.producer === "string" ? item.producer : "",
      consumers: stringList(item.consumers),
      schema: typeof item.schema === "string" ? item.schema : "",
      route: "",
    }];
  });
}

function mergeAdrs(nodes: GoldPlanInput["nodes"], raw: unknown): AssembledPlan["adrs"] {
  const fromNodes = nodes.filter((node) => node.fields.arch_role === "adr" || node.fields.adr === true).map((node) => ({
    id: node.id,
    title: node.title,
    choice: node.text,
  }));
  if (fromNodes.length > 0) return fromNodes;
  return arrayOf(raw).flatMap((item) => {
    if (!isRecord(item) || typeof item.id !== "string") return [];
    return [{ id: item.id, title: typeof item.title === "string" ? item.title : item.id, choice: typeof item.choice === "string" ? item.choice : "" }];
  });
}

function mergeEnv(nodes: GoldPlanInput["nodes"], raw: unknown): AssembledPlan["env"] {
  const draft = arrayOf(raw).flatMap((item) => {
    if (!isRecord(item) || typeof item.name !== "string") return [];
    return [{ name: item.name, required: item.required === true, description: typeof item.description === "string" ? item.description : "" }];
  });
  if (draft.length > 0) return draft;
  const node = nodes.find((item) => item.id === "arch:env-manifest");
  return arrayOf(node?.fields.entries ?? node?.fields.names).flatMap((item) => {
    if (!isRecord(item)) return [];
    const name = typeof item.name === "string" ? item.name : typeof item.value === "string" ? item.value : "";
    return name.length > 0 ? [{ name, required: item.required === true, description: typeof item.description === "string" ? item.description : "" }] : [];
  });
}

function mergeRisks(nodes: GoldPlanInput["nodes"], raw: unknown): AssembledPlan["risks"] {
  const draft = arrayOf(raw).flatMap((item) => {
    if (!isRecord(item) || typeof item.id !== "string") return [];
    return [{ id: item.id, text: typeof item.text === "string" ? item.text : "" }];
  });
  if (draft.length > 0) return draft;
  const node = nodes.find((item) => item.id === "arch:risks");
  return arrayOf(node?.fields.risks).flatMap((item) => {
    if (!isRecord(item) || typeof item.id !== "string") return [];
    return [{ id: item.id, text: typeof item.text === "string" ? item.text : "" }];
  });
}

function featureIds(input: GoldPlanInput): string[] {
  const ids = new Set<string>();
  for (const plan of input.featurePlans) {
    if (isRecord(plan) && typeof plan.featureId === "string") ids.add(plan.featureId);
  }
  for (const task of input.tasks) {
    if (task.featureId.startsWith("F-")) ids.add(task.featureId);
  }
  return [...ids];
}

function waveOf(tasks: readonly GoldTask[], featureIds: readonly string[]): Map<string, number> {
  const waves = new Map<string, number>();
  featureIds.forEach((id, index) => waves.set(id, index + 1));
  for (const task of tasks) if (!waves.has(task.featureId)) waves.set(task.featureId, 1);
  return waves;
}

function stackRow(value: unknown): AssembledPlan["stack"] {
  if (!isRecord(value) || typeof value.name !== "string") return [];
  return [{ name: value.name, version: typeof value.version === "string" ? value.version : "", boundary: typeof value.boundary === "string" ? value.boundary : "" }];
}

function diagramSlug(id: string, kind: string): string {
  const text = `${id} ${kind}`.toLowerCase();
  if (text.includes("context")) return "context";
  if (text.includes("data")) return "data-flow";
  if (text.includes("state")) return "state-machine";
  return id.replace(/[^a-z0-9]+/gi, "-").toLowerCase();
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
