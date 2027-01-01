import { inVersionOne } from "../product-plan/parse.js";
import { draftWithNodes } from "../views-export/gold-plans/draft-from-nodes.js";
import {
  assembleGoldPlan,
  SERVES_WIFI,
  type AssembledPlan,
  type GoldFeature,
} from "../views-export/gold-plans/assemble.js";
import {
  taskFileName,
  taskNumberWidth,
} from "../views-export/gold-plans/render-implementation-tasks-md.js";
import type { GoldPlanInput, GoldTask } from "../views-export/gold-plans/types.js";
import { findAudienceDecision, findPurposeDecision } from "../system-arch/product-decisions.js";
import type {
  DesignDocumentBundle,
  DesignDocumentOptions,
  DesignDocumentSpec,
  DesignResearchFact,
} from "./types.js";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const arrayOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const textOf = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const listOfText = (value: unknown): string[] =>
  arrayOf(value).filter((item): item is string => typeof item === "string");

/** The brief decision is HTML-ish in some projects; make it readable without changing its content. */
function readableBrief(raw: string): string {
  return raw
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * A short product name for the architecture and plan titles. The project title is often the developer's
 * full request ("Build me a small to-do list web app with two pages…"); the first noun phrase is enough.
 */
export function conciseProjectTitle(raw: string): string {
  let text = raw.replace(/\s+/g, " ").trim();
  text = text.replace(
    /^(?:please\s+)?(?:build|create|make|design|develop|implement|write|give me)\s+(?:me\s+)?(?:a|an|the)?\s*/i,
    "",
  );
  text = text.replace(
    /^(?:i\s+(?:want|need|would like)\s+(?:to\s+)?(?:build|create|make)\s+)/i,
    "",
  );
  text = text.split(/[.;\n]/)[0] ?? text;
  text = text.split(/,\s*(?:the|with|that|which|using|for|having|and)\b/i)[0] ?? text;
  text = text.split(/\s+with\s+/i)[0] ?? text;
  text = text.replace(/^(?:a|an|the)\s+/i, "").trim();
  if (text.length > 80) text = `${text.slice(0, 77).trimEnd()}...`;
  if (text.length === 0) return "This product";
  return `${text.slice(0, 1).toUpperCase()}${text.slice(1)}`;
}

function projectTitleOf(input: GoldPlanInput, options: DesignDocumentOptions): string {
  const given = options.projectTitle?.trim();
  if (given !== undefined && given.length > 0) return given;
  const draft = draftWithNodes(input);
  for (const key of ["project_title", "projectTitle", "title", "name"]) {
    const value = textOf(draft[key]);
    if (value.length > 0) return value;
  }
  const product = isRecord(draft.product) ? draft.product : {};
  return textOf(product.problem) || "This product";
}

function researchFactsOf(
  input: GoldPlanInput,
  options: DesignDocumentOptions,
): DesignResearchFact[] {
  if (options.researchFacts !== undefined) {
    return options.researchFacts.map((fact) => ({
      id: fact.id,
      title: fact.title,
      text: fact.text,
      ...(fact.source !== undefined && fact.source.length > 0 ? { source: fact.source } : {}),
      ...(fact.url !== undefined && fact.url.length > 0 ? { url: fact.url } : {}),
    }));
  }
  return input.nodes
    .filter((node) => node.kind === "research_fact")
    .map((node) => {
      const fields = isRecord(node.fields) ? node.fields : {};
      const source = textOf(fields.source) || textOf(fields.citation) || textOf(fields.publisher);
      const url = textOf(fields.url) || textOf(fields.source_url);
      return {
        id: node.id,
        title: node.title || textOf(fields.title) || node.id,
        text: node.text,
        ...(source.length > 0 ? { source } : {}),
        ...(url.length > 0 ? { url } : {}),
      };
    });
}

function featureTitleOf(feature: GoldFeature, input: GoldPlanInput): string {
  const fromPlan = feature.title.trim();
  if (fromPlan.length > 0 && fromPlan !== feature.id) return fromPlan;
  const node = input.nodes.find((item) => item.kind === "feature" && item.id === feature.id);
  const fromNode = node?.title.trim() ?? "";
  return fromNode.length > 0 && fromNode !== feature.id ? fromNode : feature.id;
}

function featureNodeOf(
  input: GoldPlanInput,
  featureId: string,
): { readonly names: readonly unknown[]; readonly owns: readonly unknown[] } {
  const node = input.nodes.find((item) => item.kind === "feature" && item.id === featureId);
  const fields = isRecord(node?.fields) ? node.fields : {};
  return { names: arrayOf(fields.names), owns: arrayOf(fields.owns) };
}

function taskSummary(task: GoldTask, taskFile?: string): Record<string, unknown> {
  return {
    number: task.number ?? null,
    id: task.id,
    title: task.title,
    featureId: task.featureId,
    level: task.level,
    wave: task.wave,
    type: task.type ?? "leaf",
    goal: task.goal,
    ...(taskFile !== undefined ? { taskFile } : {}),
  };
}

function taskDependencies(
  task: GoldTask,
  byId: ReadonlyMap<string, GoldTask>,
): Record<string, unknown>[] {
  return task.dependsOn.map((id) => ({
    id,
    number: byId.get(id)?.number ?? null,
    title: byId.get(id)?.title ?? null,
  }));
}

function taskDetailOf(task: GoldTask): Record<string, unknown> | null {
  const detail = task.detail;
  if (detail === undefined) return null;
  const out: Record<string, unknown> = { acceptance: detail.acceptance };
  if (detail.scope_steps.length > 0) {
    out.steps = detail.scope_steps.map((step) => ({
      title: step.title,
      file: step.file,
      detail: step.detail,
    }));
  }
  if (detail.edge_cases.length > 0) {
    out.edgeCases = detail.edge_cases.map((item) => ({ case: item.case, handling: item.handling }));
  }
  if (detail.invariants.length > 0) {
    out.invariants = detail.invariants.map((item) => ({ name: item.name, rule: item.rule }));
  }
  if (detail.exports.length > 0) {
    out.exports = detail.exports.map((item) => ({
      name: item.name,
      kind: item.kind,
      signature: item.signature,
    }));
  }
  if (detail.handoff_to.length > 0) {
    out.handoffTo = detail.handoff_to.map((item) => ({ task: item.task, what: item.what }));
  }
  return out;
}

function taskFacts(
  task: GoldTask,
  taskFile: string,
  byId: ReadonlyMap<string, GoldTask>,
  includeDetail = true,
): Record<string, unknown> {
  const detail = includeDetail ? taskDetailOf(task) : null;
  const dependsOn = taskDependencies(task, byId);
  const files = task.files ?? task.writeScope;
  const behaviors = task.behaviors ?? [];
  const exportsList = task.exports ?? [];
  const contractIds = task.contractIds ?? [];
  const entityIds = task.entityIds ?? [];
  const checks = task.checks.map((check) => ({
    id: check.id,
    kind: check.kind,
    entryPoint: check.entryPoint,
    input: check.input,
    expected: check.expected,
    assertion: check.assertion,
  }));
  return {
    ...taskSummary(task, taskFile),
    ...(dependsOn.length > 0 ? { dependsOn } : {}),
    ...(files.length > 0 ? { files } : {}),
    ...(behaviors.length > 0 ? { behaviors } : {}),
    ...(checks.length > 0 ? { checks } : {}),
    ...(exportsList.length > 0 ? { exports: exportsList } : {}),
    ...(contractIds.length > 0 ? { contractIds } : {}),
    ...(entityIds.length > 0 ? { entityIds } : {}),
    ...(detail === null ? {} : { detail }),
  };
}

function processFacts(): Record<string, unknown> {
  return {
    taskBranch: "task/NNN-<slug>",
    featureBranch: "harness/f/<feature-id>",
    integrationBranch: "harness/integration",
    handoff: ".agent-handoffs/task-NNN.md",
    flow: "Each task works in its own Git worktree and commits only on its task branch. Accepted leaf commits are squashed onto the feature branch. A feature is merged into harness/integration by the serialized merge queue only after its journey check passes; its feature_integration task closes the feature, and the completion wave runs the final audit on harness/integration. The developer's working checkout is never touched.",
  };
}

function hasStateMachine(plan: AssembledPlan): boolean {
  return (
    plan.entities.some((entity) => entity.stateMachine !== undefined) ||
    plan.diagrams.some((diagram) => diagram.slug === "state-machine")
  );
}

/** Boilerplate decisions whose answer merely echoes the dotted id (same filter as DECISIONS.md). */
const REPEAT_ONLY_DECISION_PREFIXES = new Set([
  "entity",
  "endpoint",
  "state",
  "transition",
  "screen",
  "role",
  "field",
  "integration",
]);

function isBoilerplateDecision(decision: {
  readonly id: string;
  readonly title: string;
  readonly text: string;
}): boolean {
  const prefix = decision.id.split(".")[0] ?? "";
  if (!decision.id.includes(".") || !REPEAT_ONLY_DECISION_PREFIXES.has(prefix)) return false;
  const norm = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/g, "");
  const answer = norm(decision.text);
  return (
    answer.length === 0 ||
    answer === norm(decision.id.slice(decision.id.indexOf(".") + 1)) ||
    answer === norm(decision.id) ||
    answer === norm(decision.title)
  );
}

/** The five diagram files the gold renderer always writes, or four when no entity has a state machine. */
function diagramFacts(plan: AssembledPlan): Record<string, unknown>[] {
  const defined = [
    {
      slug: "architecture-overview",
      what: "the feature map, who owns what, and the dependencies between features",
    },
    {
      slug: "dependency-graph",
      what: "the task dependency graph with task numbers, used to read the build order",
    },
    { slug: "context", what: "the actors and the system boundary" },
    { slug: "data-flow", what: "how data moves through the app" },
    ...(hasStateMachine(plan)
      ? [
          {
            slug: "state-machine",
            what: "the states entities move through and what triggers each transition",
          },
        ]
      : []),
  ];
  return defined.map((item) => ({ slug: item.slug, what: item.what }));
}

function flowTouchesFeature(
  flow: AssembledPlan["flows"][number],
  featureId: string,
  contractIds: ReadonlySet<string>,
  entityIds: ReadonlySet<string>,
): boolean {
  if (flow.title.toLowerCase().includes(featureId.toLowerCase())) return true;
  return flow.steps.some(
    (step) =>
      (step.contract !== undefined && contractIds.has(step.contract)) ||
      (step.entity !== undefined && entityIds.has(step.entity)),
  );
}

function formatUsd(microUsd: bigint): string {
  const dollars = microUsd / 1_000_000n;
  const cents = (microUsd % 1_000_000n) / 10_000n;
  return `$${dollars.toString()}.${cents.toString().padStart(2, "0")}`;
}

function costFacts(master: GoldPlanInput["masterPlan"]): Record<string, unknown> | null {
  const allocation = master?.allocation;
  if (allocation === undefined) return null;
  if (allocation.currency !== "usd") {
    return {
      currency: allocation.currency,
      total: `${allocation.totalUnits.toString()} ${allocation.currency} units`,
      paperwork: `${allocation.paperworkUnits.toString()} ${allocation.currency} units`,
      build: `${allocation.buildUnits.toString()} ${allocation.currency} units`,
    };
  }
  return {
    currency: allocation.currency,
    total: formatUsd(allocation.totalUnits),
    paperwork: formatUsd(allocation.paperworkUnits),
    build: formatUsd(allocation.buildUnits),
  };
}

function criticalPathOf(
  plan: AssembledPlan,
): { readonly number: number | null; readonly id: string; readonly title: string }[] {
  const byId = new Map(plan.tasks.map((task) => [task.id, task] as const));
  const state = new Map<string, "open" | "done">();
  const best = new Map<string, GoldTask[]>();
  const visit = (id: string): GoldTask[] => {
    const known = best.get(id);
    if (known !== undefined) return known;
    const task = byId.get(id);
    if (task === undefined) return [];
    state.set(id, "open");
    let chain: GoldTask[] = [];
    for (const dependency of task.dependsOn) {
      if (!byId.has(dependency) || state.get(dependency) === "open") continue;
      const candidate = visit(dependency);
      if (candidate.length > chain.length) chain = candidate;
    }
    state.set(id, "done");
    const resolved = [...chain, task];
    best.set(id, resolved);
    return resolved;
  };
  let longest: GoldTask[] = [];
  for (const task of plan.tasks) {
    const chain = visit(task.id);
    if (chain.length > longest.length) longest = chain;
  }
  return longest.map((task) => ({ number: task.number ?? null, id: task.id, title: task.title }));
}

function wavesFacts(
  plan: AssembledPlan,
  master: GoldPlanInput["masterPlan"],
  taskFileOf: ReadonlyMap<string, string>,
): Record<string, unknown>[] {
  const indexes = [
    ...new Set([
      1,
      ...plan.tasks.map((task) => task.wave),
      ...(master?.waves ?? []).map((wave) => wave.index),
      ...(master === undefined ? [] : [master.completionWave.index]),
    ]),
  ].sort((a, b) => a - b);
  const byId = new Map(plan.tasks.map((task) => [task.id, task] as const));
  return indexes.map((index) => {
    const masterWave = master?.waves.find((wave) => wave.index === index);
    const completion = master !== undefined && index === master.completionWave.index;
    const tasks = plan.tasks.filter((task) => task.wave === index);
    const featureIds = masterWave?.featureIds ?? [...new Set(tasks.map((task) => task.featureId))];
    return {
      index,
      label: index === 0 ? "Phase 0" : completion ? "Completion wave" : `Wave ${String(index)}`,
      features: featureIds,
      status: masterWave?.status ?? (tasks.length > 0 ? "compiled" : "projected"),
      projectedTaskCount: masterWave?.projected?.taskCount ?? null,
      tasks: tasks.map((task) => ({
        number: task.number ?? null,
        id: task.id,
        title: task.title,
        ...(taskFileOf.get(task.id) !== undefined ? { taskFile: taskFileOf.get(task.id) } : {}),
        ...(task.dependsOn.length > 0 ? { dependsOn: taskDependencies(task, byId) } : {}),
      })),
    };
  });
}

function phase0Facts(
  plan: AssembledPlan,
  master: GoldPlanInput["masterPlan"],
  taskFileOf: ReadonlyMap<string, string>,
): Record<string, unknown> | null {
  const tasks = plan.tasks.filter((task) => task.type === "phase0");
  if (master === undefined && tasks.length === 0) return null;
  return {
    ...(master === undefined
      ? {}
      : {
          capabilities: master.capabilities,
          recipes: master.phase0.map((recipe) => ({
            id: recipe.id,
            title: recipe.title,
            stage: recipe.stage,
            dependsOn: recipe.dependsOn,
            level: recipe.level,
            writeScope: recipe.writeScope,
            steps: recipe.steps,
            expectedOutputs: recipe.expectedOutputs,
            refs: recipe.refs,
          })),
          omitted: master.omittedPhase0,
        }),
    tasks: tasks.map((task) => taskSummary(task, taskFileOf.get(task.id))),
  };
}

interface RootPaths {
  readonly architecture: string;
  readonly plan: string;
  readonly taskIndex: string;
  readonly decisions: string;
  readonly schema: string;
  readonly features: Record<string, string>;
  readonly tasks: Record<string, string>;
  readonly diagrams: Record<string, string>;
}

function rootPaths(
  plan: AssembledPlan,
  diagrams: readonly Record<string, unknown>[],
  taskFileOf: ReadonlyMap<string, string>,
): RootPaths {
  return {
    architecture: "ARCHITECTURE.md",
    plan: "master-plan.md",
    taskIndex: "IMPLEMENTATION_TASKS.md",
    decisions: "DECISIONS.md",
    schema: "schema.sql",
    features: Object.fromEntries(
      plan.features.map((feature) => [feature.id, `features/${feature.id}.md`]),
    ),
    tasks: Object.fromEntries(
      plan.tasks.map((task) => [task.id, taskFileOf.get(task.id) ?? `tasks/${task.id}.md`]),
    ),
    diagrams: Object.fromEntries(
      diagrams.map((diagram) => [String(diagram.slug), `diagrams/${String(diagram.slug)}.mmd`]),
    ),
  };
}

function featurePaths(
  plan: AssembledPlan,
  feature: GoldFeature,
  featureTasks: readonly GoldTask[],
  diagrams: readonly Record<string, unknown>[],
  taskFileOf: ReadonlyMap<string, string>,
): RootPaths & { readonly self: string } {
  return {
    architecture: "../ARCHITECTURE.md",
    plan: "../master-plan.md",
    taskIndex: "../IMPLEMENTATION_TASKS.md",
    decisions: "../DECISIONS.md",
    schema: "../schema.sql",
    self: `${feature.id}.md`,
    features: Object.fromEntries(plan.features.map((item) => [item.id, `${item.id}.md`])),
    tasks: Object.fromEntries(
      featureTasks.map((task) => [
        task.id,
        `../${taskFileOf.get(task.id) ?? `tasks/${task.id}.md`}`,
      ]),
    ),
    diagrams: Object.fromEntries(
      diagrams.map((diagram) => [String(diagram.slug), `../diagrams/${String(diagram.slug)}.mmd`]),
    ),
  };
}

/** As much of the design as fits beside the instruction, so the architecture document never has to guess at it. */
const ARCHITECTURE_FACT_CHARS = 9000;

function designFacts(plan: AssembledPlan, input: GoldPlanInput, titles: ReadonlyMap<string, string>): Record<string, unknown> {
  const product = input.product?.plan;
  const line = (value: string): string => value.replace(/\s+/g, " ").slice(0, 200);
  const parts: [string, unknown][] = [
    ["versionOneDoes", product?.capabilities.filter((item) => inVersionOne(item.priority)).map((item) => line(`${item.title}: ${item.story}`)) ?? []],
    ["users", product?.actors.map((item) => line(`${item.name}: ${item.wants}`)) ?? []],
    ["features", plan.features.map((feature) => line(`${titles.get(feature.id) ?? feature.id}: ${plan.tasks.filter((task) => task.featureId === feature.id).map((task) => task.title).join("; ")}`))],
    ["screens", plan.architect.screens.map((screen) => line(`${screen.route}: ${screen.purpose}`))],
    ["addresses", plan.contracts.filter((contract) => contract.route !== undefined).map((contract) => line(`${contract.method ?? ""} ${contract.route ?? ""}`.trim()))],
    ["tables", plan.entities.map((entity) => entity.table)],
    ["decisions", plan.decisions.filter((decision) => !isBoilerplateDecision(decision)).map((decision) => line(`${decision.title}: ${decision.text}`))],
  ];
  const facts: Record<string, unknown> = {};
  let size = 0;
  for (const [key, value] of parts) {
    if (Array.isArray(value) && value.length === 0) continue;
    size += JSON.stringify(value).length;
    if (size > ARCHITECTURE_FACT_CHARS) break;
    facts[key] = value;
  }
  return facts;
}

function ownNames(plan: AssembledPlan): string[] {
  const routes = [...plan.architect.screens.map((screen) => screen.route), ...plan.contracts.map((contract) => contract.route ?? "")];
  return [...new Set([...routes.filter((route) => route.length > 1), ...plan.entities.map((entity) => entity.table)])];
}

/**
 * Build the common brief and one document spec per architecture, feature and plan file.
 * The plan is the same assembled plan the rich renderer writes, so the prose and the task links agree.
 */
export function buildDesignDocumentBundle(
  input: GoldPlanInput,
  options: DesignDocumentOptions = {},
): DesignDocumentBundle {
  const plan = assembleGoldPlan(input);
  const draft = draftWithNodes(input);
  const projectTitle = projectTitleOf(input, options);
  const shortTitle = conciseProjectTitle(projectTitle);
  const width = taskNumberWidth(plan.tasks.length);
  const taskFileOf = new Map(
    plan.tasks.map(
      (task) => [task.id, `tasks/${taskFileName(task.number ?? 0, task.id, width)}`] as const,
    ),
  );
  const diagrams = diagramFacts(plan);
  const taskById = new Map(plan.tasks.map((item) => [item.id, item] as const));
  const detailLimit = options.maxTasksPerFeature ?? 12;
  const purposeDecision = findPurposeDecision(plan.decisions);
  const audienceDecision = findAudienceDecision(plan.decisions);
  const briefDecision = plan.decisions.find((decision) =>
    /original user product brief/i.test(decision.title),
  );
  const draftProduct = isRecord(draft.product) ? draft.product : {};
  const product = {
    problem: plan.architect.product?.problem ?? textOf(draftProduct.problem),
    users: plan.architect.product?.users ?? textOf(draftProduct.users),
    nonGoals: plan.architect.product?.nonGoals ?? listOfText(draftProduct.non_goals),
  };
  const research = researchFactsOf(input, options);
  const featureTitles = new Map(
    plan.features.map((feature) => [feature.id, featureTitleOf(feature, input)] as const),
  );
  const featureTasks = new Map(
    plan.features.map(
      (feature) =>
        [feature.id, plan.tasks.filter((task) => task.featureId === feature.id)] as const,
    ),
  );

  const shared: Record<string, unknown> = {
    project: {
      title: projectTitle,
      shortTitle,
      brief: readableBrief(briefDecision?.text ?? projectTitle),
      purpose: purposeDecision?.text ?? "",
      audience: audienceDecision?.text ?? "",
      product,
      stack: plan.stack,
      topology: plan.topology,
      conventions: plan.conventions,
      errorEnvelope: plan.errorEnvelope,
      env: plan.env,
      components: arrayOf(draft.components),
      auth: isRecord(draft.auth) ? draft.auth : null,
      seams: arrayOf(draft.seams),
      events: arrayOf(draft.events),
      businessRules: arrayOf(draft.rules),
      responseConvention: textOf(draft.response_convention),
      operations: plan.architect.operations ?? null,
      ...(plan.overWifi ? { reachedBy: SERVES_WIFI } : {}),
    },
    counts: {
      features: plan.features.length,
      tasks: plan.tasks.length,
      entities: plan.entities.length,
      contracts: plan.contracts.length,
    },
    features: plan.features.map((feature) => {
      const node = featureNodeOf(input, feature.id);
      return {
        id: feature.id,
        title: featureTitles.get(feature.id) ?? feature.id,
        dependsOn: feature.dependsOn,
        journey: feature.journey,
        names: node.names,
        owns: node.owns,
        taskCount: featureTasks.get(feature.id)?.length ?? 0,
        tasks: (featureTasks.get(feature.id) ?? []).map((task) => taskSummary(task)),
      };
    }),
    flows: plan.flows,
    entities: plan.entities,
    contracts: plan.contracts,
    decisions: plan.decisions.filter((decision) => !isBoilerplateDecision(decision)),
    adrs: plan.adrs,
    risks: plan.risks,
    qualityTargets: plan.architect.qualityTargets,
    screens: plan.architect.screens,
    openQuestions: plan.architect.openQuestions,
    diagrams,
    research,
    process: processFacts(),
  };

  const documents: DesignDocumentSpec[] = [];
  const root = rootPaths(plan, diagrams, taskFileOf);
  // The architecture document lists no tasks.
  const archRootPaths = Object.fromEntries(Object.entries(root).filter(([key]) => key !== "tasks"));
  documents.push({
    id: "architecture",
    kind: "architecture",
    path: "ARCHITECTURE.md",
    title: `${shortTitle} architecture`,
    facts: { paths: archRootPaths, ...designFacts(plan, input, featureTitles) },
    names: ownNames(plan),
  });

  for (const feature of plan.features) {
    const tasks = featureTasks.get(feature.id) ?? [];
    const ownedContracts = plan.contracts.filter((contract) => contract.producer === feature.id);
    const consumedContracts = plan.contracts.filter((contract) =>
      contract.consumers.includes(feature.id),
    );
    const ownedEntities = plan.entities.filter((entity) => entity.owner === feature.id);
    const ownedIds = new Set(ownedContracts.map((contract) => contract.id));
    const ownedEntityIds = new Set(ownedEntities.map((entity) => entity.id));
    const node = featureNodeOf(input, feature.id);
    const title = featureTitles.get(feature.id) ?? feature.id;
    const paths = featurePaths(plan, feature, tasks, diagrams, taskFileOf);
    const featureDocs = (id: string): string | undefined => paths.features[id];
    documents.push({
      id: `feature:${feature.id}`,
      kind: "feature",
      path: `features/${feature.id}.md`,
      title,
      featureId: feature.id,
      facts: {
        feature: {
          id: feature.id,
          title,
          dependsOn: feature.dependsOn.map((id) => ({
            id,
            title: featureTitles.get(id) ?? id,
            docPath: featureDocs(id),
          })),
          dependents: plan.features
            .filter((item) => item.dependsOn.includes(feature.id))
            .map((item) => ({
              id: item.id,
              title: featureTitles.get(item.id) ?? item.id,
              docPath: featureDocs(item.id),
            })),
          journey: feature.journey,
          names: node.names,
          owns: node.owns,
        },
        tasks: tasks.map((task, idx) =>
          taskFacts(
            task,
            paths.tasks[task.id] ?? "",
            taskById,
            idx < detailLimit || task.type === "feature_integration",
          ),
        ),
        contracts: { owned: ownedContracts, consumed: consumedContracts },
        entities: ownedEntities,
        screens: plan.architect.screens.filter((screen) => screen.owner === feature.id),
        flows: plan.flows.filter((flow) =>
          flowTouchesFeature(flow, feature.id, ownedIds, ownedEntityIds),
        ),
        risks: plan.risks.filter((risk) => risk.ownerFeature === feature.id),
        seams: arrayOf(draft.seams).filter(
          (seam) => isRecord(seam) && (seam.from === feature.id || seam.to === feature.id),
        ),
        events: arrayOf(draft.events).filter(
          (event) => isRecord(event) && event.owner === feature.id,
        ),
        paths,
      },
    });
  }

  documents.push({
    id: "plan",
    kind: "plan",
    path: "master-plan.md",
    title: `${shortTitle} implementation plan`,
    facts: {
      paths: root,
      masterPlan:
        input.masterPlan === undefined
          ? null
          : {
              planId: input.masterPlan.planId,
              projectKind: input.masterPlan.projectKind,
              currency: input.masterPlan.currency,
              currencyCode: input.masterPlan.currencyCode,
              walkingSkeletonFeatureId: input.masterPlan.walkingSkeletonFeatureId,
              completionWaveIndex: input.masterPlan.completionWave.index,
            },
      budget: costFacts(input.masterPlan),
      waves: wavesFacts(plan, input.masterPlan, taskFileOf),
      phase0: phase0Facts(plan, input.masterPlan, taskFileOf),
      tasks: plan.tasks.map((task) => ({
        ...taskSummary(task, taskFileOf.get(task.id)),
        ...(task.dependsOn.length > 0 ? { dependsOn: taskDependencies(task, taskById) } : {}),
      })),
      criticalPath: criticalPathOf(plan),
      completionTask:
        plan.tasks.find((task) => task.type === "completion") === undefined
          ? null
          : taskSummary(
              plan.tasks.find((task) => task.type === "completion")!,
              taskFileOf.get(plan.tasks.find((task) => task.type === "completion")!.id),
            ),
    },
  });

  return { shared, documents };
}
