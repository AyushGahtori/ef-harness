import { holdsByAbsence } from "../../product-plan/requirements.js";
import { NODE_NEEDED } from "@ef-harness/shared-contracts";
import { withRouteUse } from "./route-use.js";
import { draftWithNodes } from "./draft-from-nodes.js";
import { menuFile, navLines, navPlan, navScreens, type NavPlan } from "../../system-arch/nav.js";
import { fileSides } from "../../task-author/sides.js";
import { ENVELOPE_MODULE, ROUTER_MODULE, buildingBlocks, sidesOf, usesStarterRoutes } from "../../phase0/handlers.js";
import { withOwnRisks } from "../../system-arch/risk-cover.js";
import { journeyEnd } from "./journey-end.js";
import { parseJourneySteps } from "../../feature-plan/journey-steps.js";
import { acceptanceProof } from "../../feature-plan/journey-coverage.js";
import { hosted, usedByOthers } from "../../product-plan/owner-pages.js";
import { inVersionOne } from "../../product-plan/parse.js";
import {
  authorAllDeterministic,
  buildTaskContextPacket,
  parseTaskDetail,
  validateTaskDetail,
  validationContextFor,
  type AuthorTask,
  type AuthorWorld,
  type TaskDetail,
} from "../../task-author/index.js";
import type { NarrativeSectionDoc } from "../../system-arch/narrative-writer.js";
import { narrativeOf } from "./narrative.js";
import { exportModules, resolveBareExport } from "../../feature-plan/journey-script.js";
import { isViteReactStack } from "../../phase0/foundation-files.js";
import type { GoldCheck, GoldColumn, GoldContract, GoldEntity, GoldFlow, GoldPlanInput, GoldStateMachine, GoldTask, GoldTaskType } from "./types.js";

/** What EF tells the architect, stored as decisions. None of it is a choice of the owner's, or of EF's for them. */
const ARCHITECT_NOTES: ReadonlySet<string> = new Set(["D-existing-features", "D-dev-context-bundle", "D-continuation-reconciliation"]);

export interface GoldFeature {
  readonly id: string;
  readonly title: string;
  readonly dependsOn: readonly string[];
  readonly journey: GoldCheck | null;
}

export interface GoldAdr {
  readonly id: string;
  readonly title: string;
  readonly choice: string;
  readonly otherOptions?: readonly { readonly option: string; readonly whyNot: string }[];
  readonly worse?: string;
  readonly rethinkWhen?: string;
}

/** The decision record as it was stored, by the architect's own key names. */
function recordOf(fields: Record<string, unknown>): Pick<GoldAdr, "otherOptions" | "worse" | "rethinkWhen"> {
  const options = arrayOf(fields.other_options).flatMap((item) =>
    isRecord(item) && typeof item.option === "string" && typeof item.why_not === "string" ? [{ option: item.option, whyNot: item.why_not }] : [],
  );
  return {
    ...(options.length > 0 ? { otherOptions: options } : {}),
    ...(typeof fields.worse === "string" ? { worse: fields.worse } : {}),
    ...(typeof fields.rethink_when === "string" ? { rethinkWhen: fields.rethink_when } : {}),
  };
}

export interface AssembledPlan {
  /** See GoldPlanInput.testCommand. */
  readonly testCommand?: string | null;
  readonly entities: readonly GoldEntity[];
  readonly contracts: readonly GoldContract[];
  readonly adrs: readonly GoldAdr[];
  readonly env: readonly { readonly name: string; readonly required: boolean; readonly description: string }[];
  readonly risks: readonly {
    readonly id: string;
    readonly text: string;
    readonly impact?: string;
    readonly mitigation?: string;
    readonly ownerFeature?: string;
    readonly covers?: readonly string[];
  }[];
  readonly flows: readonly GoldFlow[];
  readonly stack: readonly { readonly name: string; readonly version: string; readonly boundary: string }[];
  readonly topology: readonly string[];
  readonly diagrams: readonly { readonly slug: string; readonly source: string }[];
  readonly decisions: readonly { readonly id: string; readonly title: string; readonly text: string; readonly basis: string }[];
  readonly features: readonly GoldFeature[];
  readonly tasks: readonly GoldTask[];
  /** Shared pieces of the starter: its own section in ARCHITECTURE.md, and told to every writer of code. */
  readonly blocks: readonly string[];
  /** How people get from page to page; null where EF does not plan that. */
  readonly nav: NavPlan | null;
  /** Vite apps: which files of each feature run where. */
  readonly sides: readonly string[];
  readonly conventions: readonly string[];
  readonly errorEnvelope: string;
  /** Dependencies naming no task. Tests assert this is empty; the renderer prints an `unresolved:` marker. */
  readonly unresolved: readonly { readonly task: string; readonly dependency: string }[];
  /** Text behind every id an invariant can cite, so the renderer can print the full rule next to it. */
  readonly sources: ReadonlyMap<string, string>;
  /** What the task author may cite, kept so the daemon can run the model author on the same facts. */
  readonly world: AuthorWorld;
  /** Numbered narrative sections: the stored `doc_section` nodes, or the offline derivation. */
  readonly narrative: readonly NarrativeSectionDoc[];
  /** WP14 content the architect was asked for; each list is empty and `product`/`operations` absent when not given. */
  readonly architect: ArchitectKeys;
  /** Others open the app on their own devices over the Wi-Fi. */
  readonly overWifi?: boolean;
  /** Capabilities and rules of the product plan with the tasks that deliver them. Empty without one, and for older plans. */
  readonly asked?: readonly AskedFor[];
}

export interface AskedFor {
  readonly id: string;
  readonly title: string;
  readonly taskIds: readonly string[];
  /** A rule kept by building nothing of the kind: no task is missing for it. */
  readonly byAbsence?: boolean;
  /** Acceptance cases the journeys show, of how many. Absent for a rule. */
  readonly journey?: { readonly shown: number; readonly of: number };
}

export interface ArchitectKeys {
  readonly product?: { readonly problem: string; readonly users: string; readonly nonGoals: readonly string[] };
  readonly qualityTargets: readonly { readonly name: string; readonly value: string; readonly provedBy: string }[];
  readonly screens: readonly { readonly route: string; readonly purpose: string; readonly states: readonly string[]; readonly calls: readonly string[]; readonly owner: string }[];
  readonly operations?: { readonly environments: readonly string[]; readonly deploy: string; readonly logging: string; readonly backup: string; readonly rollback: string };
  /** The architect's questions, then one "Not decided yet" question per key it left out. */
  readonly openQuestions: readonly { readonly question: string; readonly default: string }[];
}

export function assembleGoldPlan(input: GoldPlanInput): AssembledPlan {
  const draft = draftWithNodes(input);
  const active = input.nodes.filter((node) => node.status === "active" || node.status === "draft");
  const entities = mergeEntities(active, draft.entities);
  const contracts = mergeContracts(active, draft.contracts);
  const adrs = mergeAdrs(active, draft.adrs);
  const env = mergeEnv(active, draft.env_manifest);
  const drafted = mergeRisks(active, draft.risks);
  // Others open the app over the Wi-Fi: what is said about running it is the start command, not the development server.
  const overWifi = input.product !== undefined && usedByOthers(input.product.plan) && !hosted(input.product.plan, Object.values(input.product.sources));
  const architect = overWifi ? forTheOwner(architectKeys(active)) : architectKeys(active);
  const stack = realStack(arrayOf(draft.stack).flatMap(stackRow), input.testCommand !== undefined);
  const topology = isRecord(draft.topology) && Array.isArray(draft.topology.directories)
    ? draft.topology.directories.filter((item): item is string => typeof item === "string")
    : [];
  const diagrams = active
    .filter((node) => node.fields.arch_role === "diagram")
    .map((node) => ({ slug: diagramSlug(node.id, String(node.fields.kind ?? node.title)), source: node.text }));
  const decisions = active
    .filter((node) => node.kind === "decision" && !ARCHITECT_NOTES.has(node.id))
    .map((node) => ({
      id: node.id,
      title: node.title,
      text: node.text,
      basis: typeof node.fields.basis === "string" ? node.fields.basis : "",
    }));
  const features: GoldFeature[] = featureIds(input).map((id) => {
    const planned = input.masterPlan?.features.find((feature) => feature.id === id);
    const raw = input.featurePlans.find((plan) => isRecord(plan) && plan.featureId === id);
    return {
      id,
      title: planned?.title ?? id,
      dependsOn: planned ? [...planned.dependsOn] : [],
      journey: isRecord(raw) ? (checkFrom(raw.journeyCheck)[0] ?? null) : null,
    };
  });
  // The starter's own router (see phase0/handlers.ts): only where the first setup writes it.
  const starterRoutes =
    input.masterPlan !== undefined &&
    usesStarterRoutes(input.masterPlan.projectKind, stack.map((item) => item.name).join(", ")) &&
    (input.masterPlan.phase0.find((recipe) => recipe.id === "P0.1")?.writeScope.includes(ROUTER_MODULE) ?? false);
  // With a product plan the risks no app may leave unsaid are there, in EF's words where the design has none.
  const risks = input.product === undefined ? drafted : withOwnRisks(
    {
      contracts: contracts.map((one) => ({ id: one.id, producer: one.producer, method: one.method ?? "", route: one.route, statuses: one.statuses ?? [] })),
      entities: entities.map((raw) => {
        const one = raw as unknown as Record<string, unknown>;
        return { id: String(one.id ?? ""), table: String(one.table ?? one.canonical_name ?? one.name ?? ""), owner: String(one.owner ?? ""), columns: arrayOf(one.columns ?? one.fields).flatMap((column) => (isRecord(column) && typeof column.name === "string" ? [column.name] : [])) };
      }),
      risks: drafted,
    },
    {
      dataFile: entities.length > 0 && input.masterPlan?.brownfield !== true && stack.some((item) => /sqlite/i.test(item.name)),
      overWifi,
      saveLimit: starterRoutes,
    },
  );
  const flows = mergeFlows(active);
  const rule =
    input.masterPlan === undefined || input.masterPlan.brownfield ? null : sidesOf(input.masterPlan.projectKind, stack.map((item) => item.name).join(", "));
  // A Vite app shows its pages and menu from one file, which no feature has: the wiring task's.
  const assembled = resolveTaskExports(assembleTasks(input, flows, entities.length > 0, starterRoutes, rule === "vite" ? menuFile(rule) : null));
  const { unresolved } = assembled;
  const conventions = arrayOf(draft.conventions).filter((item): item is string => typeof item === "string");
  const hasTables = entities.length > 0 && (input.masterPlan?.phase0.some((recipe) => recipe.id === "P0.2") ?? false);
  const passwords = rule !== null && entities.some((raw) => arrayOf((raw as unknown as Record<string, unknown>).columns ?? (raw as unknown as Record<string, unknown>).fields).some((column) => isRecord(column) && column.name === "password_hash"));
  const blocks = buildingBlocks({ database: hasTables, routes: starterRoutes, sides: rule, passwords });
  // How people get from page to page, from the screens of the design. An existing repository has its own menus.
  const nav = rule === null ? null : navPlan(navScreens(active.filter((node) => node.fields.arch_role === "screen").map((node) => node.fields)), contracts);
  const menu = nav === null || rule === null ? [] : navLines(nav, menuFile(rule));
  // With the starter's router there is one error shape, whatever was drafted.
  const errorEnvelope = starterRoutes ? "{ ok: false, error: { code: string; message: string } }" : typeof draft.error_envelope === "string" ? draft.error_envelope : "";
  const world = authorWorld({
    tasks: withMenu(assembled.tasks, menu),
    contracts,
    entities,
    adrs,
    decisions,
    flows,
    conventions: [...conventions, ...blocks, ...menu],
    handlers: starterRoutes,
    ownTests: input.testCommand !== undefined,
    browser: rule === "vite",
    errorEnvelope,
    stack,
    active,
    requirementGroups: requirementGroupsOf(input),
  });
  const tasks = withDetails(withMenu(assembled.tasks, menu), world, active);
  const sides = rule === "vite" ? sidesByFeature(tasks, features) : [];
  // What is printed names who really calls a route; the task author keeps the design's own words, so its texts stay.
  const used = withRouteUse(contracts, architect.screens, tasks);
  const sources = sourceTexts({ contracts, entities, adrs, decisions, world });
  const narrative = narrativeOf({ features, stack, conventions, decisions, adrs, flows, entities, contracts, world }, active);
  const asked = askedFor(input, tasks);
  return { ...(input.testCommand !== undefined ? { testCommand: input.testCommand } : {}), nav, sides, blocks, asked, entities, contracts: used, adrs, env, risks, flows, stack, topology, diagrams, decisions, features, tasks, conventions, errorEnvelope, unresolved, sources, world, narrative, architect, ...(overWifi ? { overWifi } : {}) };
}

function askedFor(input: GoldPlanInput, tasks: readonly GoldTask[]): AskedFor[] {
  const plan = input.product?.plan;
  if (!plan || !tasks.some((task) => task.delivers !== undefined)) return [];
  const capabilities = plan.capabilities.filter((item) => inVersionOne(item.priority));
  const proven = new Set(
    input.featurePlans.filter(isRecord).flatMap((feature) => acceptanceProof(capabilities, stringList(feature.proves), parseJourneySteps(feature.journey)).proven),
  );
  const row = (id: string, title: string): AskedFor => ({ id, title, taskIds: tasks.filter((task) => task.delivers?.includes(id) === true).map((task) => task.id) });
  return [
    ...capabilities.map((item) => ({
      ...row(item.id, item.title),
      journey: { shown: item.acceptance.filter((_, index) => proven.has(`${item.id}#${String(index + 1)}`)).length, of: item.acceptance.length },
    })),
    ...plan.rules.map((item) => ({ ...row(item.id, item.text), ...(holdsByAbsence(item) ? { byAbsence: true } : {}) })),
  ];
}

const TYPE_RANK: Record<GoldTaskType, number> = {
  phase0: 0,
  leaf: 1,
  wiring: 2,
  feature_integration: 3,
  completion: 4,
};

/**
 * A check whose entry point is a bare name that a task exports (`sessionContext`) becomes a module check: the exporting
 * task's module file with that export name. That keeps the gate (G5) and the journey script on the same footing.
 */
function resolveTaskExports(assembled: { tasks: GoldTask[]; unresolved: AssembledPlan["unresolved"] }): { tasks: GoldTask[]; unresolved: AssembledPlan["unresolved"] } {
  const modules = exportModules(assembled.tasks);
  const tasks = assembled.tasks.map((task) => ({
    ...task,
    checks: task.checks.map((check) => ({ ...check, ...resolveBareExport(check, modules) })),
  }));
  return { tasks, unresolved: assembled.unresolved };
}

/** Without this the finished app has code for its data, but no file and no tables: every request answers 500. */
const DATA_STORE =
  "The database is ready to use: getDatabase() from src/db/database.ts opens db/app.sqlite, or the file DATABASE_FILE names, and makes the tables of db/schema.sql. Call it once at start so that a problem shows at once, and open no second database; the app must work with no settings at all.";

function assembleTasks(
  input: GoldPlanInput,
  flows: readonly AssembledPlan["flows"][number][] = [],
  hasEntities = false,
  starterRoutes = false,
  pageFile: string | null = null,
): { tasks: GoldTask[]; unresolved: AssembledPlan["unresolved"] } {
  const master = input.masterPlan;
  // Only a new project gets its tables from Phase 0 (see phase0/worker.ts).
  const hasTables = hasEntities && (master?.phase0.some((recipe) => recipe.id === "P0.2") ?? false);
  const fromPlans = tasksFromPlans(input.featurePlans);
  const body: GoldTask[] =
    fromPlans.length > 0
      ? fromPlans
      : input.tasks.map((task) => ({
          id: task.id,
          title: task.title,
          featureId: task.featureId,
          level: task.level,
          writeScope: task.writeScope,
          dependsOn: task.dependsOn,
          goal: task.title,
          checks: [],
          wave: 1,
          type: "leaf" as GoldTaskType,
        }));
  const isPhase0 = (task: GoldTask): boolean => task.featureId === "phase0-foundation" || task.id.startsWith("P0");
  const featureTasks = body.filter((task) => !isPhase0(task));
  const phase0: GoldTask[] = master
    ? master.phase0.map((recipe) => ({
        id: recipe.id,
        title: recipe.title,
        featureId: "phase0-foundation",
        level: recipe.level,
        writeScope: recipe.writeScope,
        dependsOn: recipe.dependsOn,
        goal: recipe.title,
        checks: [],
        wave: 0,
        type: "phase0" as GoldTaskType,
        steps: recipe.steps,
        expectedOutputs: recipe.expectedOutputs,
      }))
    : body.filter(isPhase0).map((task) => ({ ...task, wave: 0, type: "phase0" as GoldTaskType }));

  const featureWave = new Map<string, number>();
  for (const wave of master?.waves ?? []) for (const featureId of wave.featureIds) featureWave.set(featureId, wave.index);
  const withWave = featureTasks.map((task) => ({ ...task, wave: featureWave.get(task.featureId) ?? 1 }));

  const integrationIds = withWave.filter((task) => task.type === "feature_integration").map((task) => task.id);
  const maxWave = withWave.reduce((max, task) => Math.max(max, task.wave), 1);
  const entryFiles = (master?.phase0.find((recipe) => recipe.id === "P0.1")?.expectedOutputs ?? []).filter(
    // The router and the answer shape stay the first setup's: the wiring only lists routes in the entry.
    (item) => /^src\/[^*]+\.[a-z]+$/.test(item) && item !== ROUTER_MODULE && item !== ENVELOPE_MODULE,
  );
  const primaryFlow = flows[0];
  const lastStep = primaryFlow?.steps[primaryFlow.steps.length - 1];
  const e2eInput = primaryFlow ? `user walks "${primaryFlow.title}"` : "user completes the primary end-to-end journey";
  const e2eExpected = lastStep?.action
    ? lastStep.action
    : primaryFlow
      ? `"${primaryFlow.title}" completes with visible result`
      : "the primary end-to-end journey completes with visible result";
  // The result the last steps of a feature's own journey show: the feature whose address ends the main flow first.
  const lastContract = [...(primaryFlow?.steps ?? [])].reverse().find((step) => step.contract !== undefined)?.contract;
  const ownerFirst = input.nodes.find((node) => node.id === lastContract)?.fields.producer;
  const end = [...input.featurePlans]
    .filter(isRecord)
    .sort((a, b) => Number(b.featureId === ownerFirst) - Number(a.featureId === ownerFirst))
    .map((feature) => journeyEnd(feature.journey))
    .find((found) => found !== null);
  const stackNames = arrayOf(draftWithNodes(input).stack).flatMap(stackRow).map((row) => `${row.name} ${row.version}`);
  // The starter's vite.config.ts already hands /api to this file (see phase0/foundation-files.ts).
  const servesApi = entryFiles.includes("src/server.ts") && isViteReactStack(stackNames.join(", "));
  const others =
    input.product?.plan !== undefined && usedByOthers(input.product.plan)
      ? " Other people use the app from their own devices, so the server listens on process.env.HOST, else 0.0.0.0, port 3000, and at start it prints the address to open for each network address of this computer (os.networkInterfaces())."
      : " It listens on 127.0.0.1 only.";
  const onlyBuilt = " It sends the built page files and /api only: never a file of the project folder, of db/ or of the source.";
  const pages = pageFile !== null && !withWave.some((task) => task.writeScope.includes(pageFile)) ? pageFile : null;
  const appFiles = [...entryFiles, ...(pages === null ? [] : [pages])];
  const completion: GoldTask = {
    id: "FI-APP",
    title: "Full-application wiring, seed verification, and end-to-end journey",
    featureId: "phase0-foundation",
    level: "Senior",
    writeScope: ["e2e/**", ...appFiles],
    // A file the setup wrote first is changed after it, never beside it.
    dependsOn: [...integrationIds, ...phase0.filter((task) => task.id === "P0.1" ? appFiles.length > 0 : task.writeScope.some((file) => appFiles.includes(file))).map((task) => task.id)],
    goal: `${starterRoutes
      ? `List every feature\'s handler in the routes table of src/server.ts, one entry { method, path, handler } each, where handler is that file\'s export named after the method (GET, POST and so on), imported under its own name, import each page from its own file (never from a feature's index.ts), and prepare the data store before the first request.${hasTables ? ` ${DATA_STORE}` : ""} ${servesApi ? "The app's dev server already sends every /api request to that file and serves the pages itself, so src/server.ts opens no port and starts no server." : `Start a server that hands every /api request to handleApi.${others}${onlyBuilt}`}`
      : servesApi
      ? `Connect every feature's API handlers in handleApi(request, response) in src/server.ts, by method and path, and prepare the data store before the first request.${hasTables ? ` ${DATA_STORE}` : ""} The app's dev server already sends every /api request to that function and serves the pages itself, so src/server.ts opens no port and starts no server.`
      : `Wire every feature route into the app entry, apply db/schema.sql, seed fixtures, and run the end-to-end journey.${hasTables ? ` ${DATA_STORE}` : ""}`}${pages === null ? "" : ` ${pages} is yours: it shows each page, imported from the page's own file.`}`,
    checks: [
      {
        id: "CHK-E2E",
        kind: "ui",
        entryPoint: "e2e/journey.spec.ts",
        exportName: "",
        input: end?.input ?? e2eInput,
        expected: end?.expected || e2eExpected,
        // Only a plan whose journeys show nothing keeps the look at the page; the plan check reports that.
        assertion: end?.assertion ?? "expect(page.getByRole('main')).toBeVisible()",
      },
    ],
    wave: master?.completionWave.index ?? maxWave + 1,
    type: "completion",
  };

  const pool: GoldTask[] = [
    ...phase0.map((task) => ({ ...task, type: "phase0" as GoldTaskType })),
    ...withWave.map((task) => ({ ...task, type: task.type ?? ("leaf" as GoldTaskType) })),
    completion,
  ];
  return numberTasks(pool);
}

/**
 * Orders by wave, then dependencies (a task is placed only after everything it depends on), then
 * leaf -> wiring -> feature_integration, then id. Numbers are assigned after sorting, so every
 * dependency number is lower than the task's own.
 */
function numberTasks(pool: readonly GoldTask[]): { tasks: GoldTask[]; unresolved: AssembledPlan["unresolved"] } {
  const known = new Set(pool.map((task) => task.id));
  const unresolved: { task: string; dependency: string }[] = [];
  for (const task of pool) {
    for (const dep of task.dependsOn) if (!known.has(dep)) unresolved.push({ task: task.id, dependency: dep });
  }
  const waveOfId = new Map(pool.map((task) => [task.id, task.wave]));
  // A task never sits in an earlier wave than something it depends on.
  let changed = true;
  while (changed) {
    changed = false;
    for (const task of pool) {
      for (const dep of task.dependsOn) {
        const depWave = waveOfId.get(dep);
        if (depWave !== undefined && depWave > (waveOfId.get(task.id) ?? 0)) {
          waveOfId.set(task.id, depWave);
          changed = true;
        }
      }
    }
  }
  const placed: GoldTask[] = [];
  const done = new Set<string>();
  const remaining = new Set(pool);
  const rank = (task: GoldTask): [number, number, string] => [
    waveOfId.get(task.id) ?? task.wave,
    TYPE_RANK[task.type ?? "leaf"],
    task.id,
  ];
  const compare = (a: GoldTask, b: GoldTask): number => {
    const left = rank(a);
    const right = rank(b);
    return left[0] - right[0] || left[1] - right[1] || left[2].localeCompare(right[2]);
  };
  while (remaining.size > 0) {
    const ready = [...remaining].filter((task) => task.dependsOn.every((dep) => done.has(dep) || !known.has(dep)));
    const candidates = ready.length > 0 ? ready : [...remaining]; // a cycle: place the best one anyway
    candidates.sort(compare);
    const next = candidates[0]!;
    remaining.delete(next);
    done.add(next.id);
    placed.push(next);
  }
  const numberOf = new Map(placed.map((task, index) => [task.id, index + 1]));
  const tasks = placed.map((task, index) => ({
    ...task,
    wave: waveOfId.get(task.id) ?? task.wave,
    number: index + 1,
    deps: task.dependsOn.map((id) => {
      const number = numberOf.get(id) ?? null;
      return { id, number: number !== null && number < index + 1 ? number : null };
    }),
  }));
  return { tasks, unresolved };
}

function tasksFromPlans(plans: readonly unknown[]): GoldTask[] {
  const tasks: GoldTask[] = [];
  for (const plan of plans) {
    if (!isRecord(plan)) continue;
    const featureId = typeof plan.featureId === "string" ? plan.featureId : "";
    const integration = isRecord(plan.integration) ? plan.integration : null;
    const rows = [...arrayOf(plan.tasks), ...(integration ? [integration] : [])];
    for (const row of rows) {
      if (!isRecord(row) || typeof row.id !== "string") continue;
      const taskType: GoldTaskType =
        row === integration || row.taskType === "feature_integration"
          ? "feature_integration"
          : row.taskType === "wiring"
            ? "wiring"
            : "leaf";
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
        type: taskType,
        files: stringList(row.files),
        behaviors: stringList(row.behaviors),
        contractIds: stringList(row.contractIds),
        entityIds: stringList(row.entityIds),
        requirementIds: stringList(row.requirementIds),
        ...(stringList(row.delivers).length > 0 ? { delivers: stringList(row.delivers) } : {}),
        ...(typeof row.reviewNote === "string" ? { reviewNote: row.reviewNote } : {}),
        touches: stringList(row.touches),
        exports: stringList(row.exports),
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
    ...(fields.append_only === true ? { appendOnly: true } : {}),
    ...(Array.isArray(fields.indexes) ? { indexes: arrayOf(fields.indexes).flatMap(indexFrom) } : {}),
    ...(Array.isArray(fields.unique_together) ? { uniqueTogether: arrayOf(fields.unique_together).map(stringList) } : {}),
    ...machineFrom(fields.state_machine),
  };
}

function indexFrom(value: unknown): { columns: string[]; unique?: boolean }[] {
  if (!isRecord(value)) return [];
  const columns = stringList(value.columns);
  return columns.length === 0 ? [] : [{ columns, ...(value.unique === true ? { unique: true } : {}) }];
}

function machineFrom(value: unknown): { stateMachine: GoldStateMachine } | Record<string, never> {
  if (!isRecord(value) || typeof value.column !== "string") return {};
  const states = stateNames(value.states);
  const transitions = arrayOf(value.transitions).flatMap((item) => {
    if (!isRecord(item) || typeof item.from !== "string" || typeof item.to !== "string") return [];
    return [{
      from: item.from,
      to: item.to,
      trigger: typeof item.trigger === "string" ? item.trigger : "",
      ...(typeof item.guard === "string" ? { guard: item.guard } : {}),
    }];
  });
  return states.length < 2 ? {} : { stateMachine: { column: value.column, states, transitions } };
}

const NOT_ASKED_QUESTIONS = {
  product: "What problem does the product solve, who uses it, and what is out of scope?",
  quality_targets: "Which measurable quality targets apply, and how is each one proved?",
  screens: "Which screens does a user see, and which contracts does each screen call?",
  operations: "Where does the product run, and how is it deployed, logged, backed up and rolled back?",
} as const;

/**
 * Reads the WP14 nodes persisted by persist-skeleton.ts. A key the architect left out has no node, so it
 * gets a "Not decided yet" open question here; the renderer prints the same fallback in its section.
 */
export const SERVES_WIFI = "The start command serves the app on the Wi-Fi: others open it on their own devices at the address it prints.";

function forTheOwner(keys: ArchitectKeys): ArchitectKeys {
  if (keys.operations === undefined) return keys;
  const kept = (text: string): string => text.split(/(?<=[.!?])\s+/).filter((sentence) => !/\bdev(?:elopment)? server\b/i.test(sentence)).join(" ");
  const { environments, deploy, logging, backup, rollback } = keys.operations;
  return { ...keys, operations: { environments: environments.map(kept).filter(Boolean), deploy: kept(deploy) || SERVES_WIFI, logging: kept(logging), backup: kept(backup), rollback: kept(rollback) } };
}

function architectKeys(nodes: GoldPlanInput["nodes"]): ArchitectKeys {
  const byRole = (role: string): GoldPlanInput["nodes"] => nodes.filter((node) => node.fields.arch_role === role);
  const productNode = byRole("product")[0];
  const operationsNode = byRole("operations")[0];
  const product =
    productNode === undefined
      ? undefined
      : { problem: textOf(productNode.fields.problem), users: textOf(productNode.fields.users), nonGoals: stringList(productNode.fields.non_goals) };
  const operations =
    operationsNode === undefined
      ? undefined
      : {
          environments: stringList(operationsNode.fields.environments),
          deploy: textOf(operationsNode.fields.deploy),
          logging: textOf(operationsNode.fields.logging),
          backup: textOf(operationsNode.fields.backup),
          rollback: textOf(operationsNode.fields.rollback),
        };
  const qualityTargets = byRole("quality_target").map((node) => ({
    name: node.title,
    value: textOf(node.fields.value),
    provedBy: textOf(node.fields.proved_by),
  }));
  const screens = byRole("screen").map((node) => ({
    route: textOf(node.fields.route),
    purpose: textOf(node.fields.purpose),
    states: stringList(node.fields.states),
    calls: stringList(node.fields.calls),
    owner: textOf(node.fields.screen_owner),
  }));
  const asked = byRole("open_question").map((node) => ({
    question: textOf(node.fields.question),
    default: textOf(node.fields.default),
  }));
  const notDecided = [
    ...(product === undefined || product.nonGoals.length === 0 ? [NOT_ASKED_QUESTIONS.product] : []),
    ...(qualityTargets.length === 0 ? [NOT_ASKED_QUESTIONS.quality_targets] : []),
    ...(screens.length === 0 ? [NOT_ASKED_QUESTIONS.screens] : []),
    ...(operations === undefined || operations.environments.length === 0 ? [NOT_ASKED_QUESTIONS.operations] : []),
  ].map((question) => ({ question, default: "Not decided yet" }));
  return {
    ...(product !== undefined ? { product } : {}),
    qualityTargets,
    screens,
    ...(operations !== undefined ? { operations } : {}),
    openQuestions: [...asked, ...notDecided],
  };
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function mergeFlows(nodes: GoldPlanInput["nodes"]): GoldFlow[] {
  return nodes.filter((node) => node.fields.arch_role === "flow").map((node) => ({
    id: node.id,
    title: node.title,
    steps: arrayOf(node.fields.steps).flatMap((item) => {
      if (!isRecord(item) || typeof item.actor !== "string" || typeof item.action !== "string") return [];
      return [{
        actor: item.actor,
        action: item.action,
        ...(typeof item.contract === "string" ? { contract: item.contract } : {}),
        ...(typeof item.entity === "string" ? { entity: item.entity } : {}),
      }];
    }),
    failureModes: stringList(node.fields.failure_modes),
  }));
}

function columnFrom(value: unknown): GoldColumn[] {
  if (!isRecord(value) || typeof value.name !== "string") return [];
  const ref = value.references;
  const references =
    isRecord(ref) && typeof ref.table === "string"
      ? {
          table: ref.table,
          column: typeof ref.column === "string" ? ref.column : "id",
          ...(typeof ref.on_delete === "string" ? { onDelete: ref.on_delete } : {}),
        }
      : undefined;
  const enumValues = stringList(value.enum);
  return [{
    name: value.name,
    type: typeof value.type === "string" ? value.type : "TEXT",
    nullable: value.nullable !== false,
    ...(value.unique === true ? { unique: true } : {}),
    ...(typeof value.default === "string" ? { default: value.default } : {}),
    ...(enumValues.length > 0 ? { enum: enumValues } : {}),
    ...(references !== undefined ? { references } : {}),
    ...(Number.isInteger(value.max_length) && (value.max_length as number) > 0 ? { max_length: value.max_length as number } : {}),
  }];
}

function mergeContracts(nodes: GoldPlanInput["nodes"], raw: unknown): GoldContract[] {
  const fromNodes = nodes.filter((node) => node.kind === "contract").map((node) => ({
    id: node.id,
    producer:
      typeof node.fields.owner === "string"
        ? node.fields.owner
        : typeof node.fields.producer === "string"
          ? node.fields.producer
          : "",
    consumers: stringList(node.fields.consumers),
    schema: typeof node.fields.schema_text === "string" && node.fields.schema_text.length > 0 ? node.fields.schema_text : node.text,
    route: typeof node.fields.route === "string" ? node.fields.route : "",
    ...(typeof node.fields.method === "string" ? { method: node.fields.method } : {}),
    ...(typeof node.fields.request_type === "string" ? { requestType: node.fields.request_type } : {}),
    ...(typeof node.fields.response_type === "string" ? { responseType: node.fields.response_type } : {}),
    ...(Array.isArray(node.fields.statuses)
      ? {
          statuses: arrayOf(node.fields.statuses).flatMap((item) => {
            if (!isRecord(item) || typeof item.code !== "number") return [];
            return [{
              code: item.code,
              ...(typeof item.error_code === "string" ? { errorCode: item.error_code } : {}),
              when: typeof item.when === "string" ? item.when : "",
            }];
          }),
        }
      : {}),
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
    ...recordOf(node.fields),
  }));
  if (fromNodes.length > 0) return fromNodes;
  return arrayOf(raw).flatMap((item) => {
    if (!isRecord(item) || typeof item.id !== "string") return [];
    return [{ id: item.id, title: typeof item.title === "string" ? item.title : item.id, choice: typeof item.choice === "string" ? item.choice : "", ...recordOf(item) }];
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
  const read = (item: unknown): AssembledPlan["risks"] => {
    if (!isRecord(item) || typeof item.id !== "string") return [];
    return [{
      id: item.id,
      text: typeof item.text === "string" ? item.text : "",
      ...(typeof item.impact === "string" ? { impact: item.impact } : {}),
      ...(typeof item.mitigation === "string" ? { mitigation: item.mitigation } : {}),
      ...(typeof item.owner_feature === "string" ? { ownerFeature: item.owner_feature } : {}),
      ...(Array.isArray(item.covers) ? { covers: stringList(item.covers) } : {}),
    }];
  };
  const draft = arrayOf(raw).flatMap(read);
  if (draft.length > 0) return draft;
  const node = nodes.find((item) => item.id === "arch:risks");
  return arrayOf(node?.fields.risks).flatMap(read);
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

function stackRow(value: unknown): AssembledPlan["stack"] {
  if (!isRecord(value) || typeof value.name !== "string") return [];
  return [{ name: value.name, version: typeof value.version === "string" ? value.version : "", boundary: typeof value.boundary === "string" ? value.boundary : "" }];
}

const OTHER_TEST_TOOL = /^(?:vitest|jest|mocha|jasmine|ava|playwright|cypress)\b/i;
const NODE = /^node(?:\.?js)?$/i;

/**
 * For a new app the stack says what EF really uses, whatever was drafted: the Node version a build demands, and one
 * test runner, Node's own. An existing repository keeps its own.
 */
function realStack(stack: AssembledPlan["stack"], existing: boolean): AssembledPlan["stack"] {
  if (existing) return stack;
  const [major, minor] = NODE_NEEDED;
  const out = stack.flatMap((row) => {
    if (OTHER_TEST_TOOL.test(row.name)) return [];
    if (!NODE.test(row.name)) return [row];
    const [asked = 0, part = 0] = row.version.split(".").map((item) => Number.parseInt(item, 10) || 0);
    return asked > major || (asked === major && part >= minor) ? [row] : [{ ...row, version: `${String(major)}.${String(minor)} or newer` }];
  });
  if (out.length === stack.length) return out;
  return [...out, { name: "node:test", version: "part of Node.js", boundary: "The tests, started with tests/ef-run.cjs" }];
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

/** A state is a name, or an object carrying its name in `name`, `state` or `id`. */
function stateNames(value: unknown): string[] {
  return arrayOf(value).flatMap((item) => {
    if (typeof item === "string") return item.length > 0 ? [item] : [];
    if (!isRecord(item)) return [];
    const name = [item.name, item.state, item.id].find((candidate) => typeof candidate === "string" && candidate.length > 0);
    return typeof name === "string" ? [name] : [];
  });
}

function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}


/** Common directory of a feature's files: its root. Falls back to `src/<slug>`. */
function commonRoot(files: readonly string[], featureId: string): string {
  const dirs = files.filter((file) => file.includes("/")).map((file) => file.replace(/\/\*\*.*$/, "").split("/").slice(0, -1));
  const first = dirs[0];
  if (first === undefined) return `src/${featureId.replace(/^F-/, "").toLowerCase()}`;
  let length = first.length;
  for (const dir of dirs.slice(1)) {
    let shared = 0;
    while (shared < length && shared < dir.length && dir[shared] === first[shared]) shared += 1;
    length = shared;
  }
  const root = first.slice(0, Math.max(length, 1)).join("/");
  return root === "" ? `src/${featureId.replace(/^F-/, "").toLowerCase()}` : root;
}

function requirementGroupsOf(input: GoldPlanInput): ReturnType<typeof readRequirementGroups> {
  const fromPlans = input.featurePlans.flatMap((plan) => (isRecord(plan) ? readRequirementGroups(plan.requirementGroups) : []));
  const explicit = readRequirementGroups(input.requirementGroups);
  const byId = new Map<string, ReturnType<typeof readRequirementGroups>[number]>();
  for (const group of [...fromPlans, ...explicit]) byId.set(group.groupId, group);
  return [...byId.values()];
}

function readRequirementGroups(value: unknown): {
  featureId: string;
  groupId: string;
  members: { id: string; text: string; entityId?: string | null; touches?: string[]; files?: string[]; title?: string }[];
}[] {
  if (!Array.isArray(value)) return [];
  const groups: ReturnType<typeof readRequirementGroups> = [];
  for (const item of value) {
    if (!isRecord(item) || typeof item.groupId !== "string" || item.groupId.length === 0) continue;
    if (!Array.isArray(item.members)) continue;
    const members = item.members.flatMap((member) => {
      if (!isRecord(member) || typeof member.id !== "string" || member.id.length === 0) return [];
      if (typeof member.text !== "string" || member.text.length === 0) return [];
      return [{
        id: member.id,
        text: member.text,
        ...(typeof member.entityId === "string" || member.entityId === null ? { entityId: member.entityId } : {}),
        ...(Array.isArray(member.touches) ? { touches: member.touches.filter((tag): tag is string => typeof tag === "string") } : {}),
        ...(Array.isArray(member.files) ? { files: member.files.filter((file): file is string => typeof file === "string") } : {}),
        ...(typeof member.title === "string" ? { title: member.title } : {}),
      }];
    });
    if (members.length === 0) continue;
    groups.push({
      featureId: typeof item.featureId === "string" ? item.featureId : "",
      groupId: item.groupId,
      members,
    });
  }
  return groups;
}

function authorWorld(input: {
  readonly browser: boolean;
  readonly handlers: boolean;
  readonly ownTests: boolean;
  readonly tasks: readonly GoldTask[];
  readonly contracts: readonly GoldContract[];
  readonly entities: readonly GoldEntity[];
  readonly adrs: AssembledPlan["adrs"];
  readonly decisions: AssembledPlan["decisions"];
  readonly flows: readonly GoldFlow[];
  readonly conventions: readonly string[];
  readonly errorEnvelope: string;
  readonly stack: AssembledPlan["stack"];
  readonly active: GoldPlanInput["nodes"];
  readonly requirementGroups: ReturnType<typeof readRequirementGroups>;
}): AuthorWorld {
  const tasks: AuthorTask[] = input.tasks.map((task) => ({
    id: task.id,
    title: task.title,
    featureId: task.featureId,
    level: task.level,
    type: task.type ?? "leaf",
    goal: task.goal,
    writeScope: task.writeScope,
    files: task.files ?? [],
    dependsOn: task.dependsOn,
    checks: task.checks.map((check) => ({ id: check.id, kind: check.kind, ...(check.exportName ? { exportName: check.exportName } : {}), entryPoint: check.entryPoint, input: check.input, expected: check.expected, assertion: check.assertion })),
    behaviors: task.behaviors ?? [],
    contractIds: task.contractIds ?? [],
    entityIds: task.entityIds ?? [],
    requirementIds: task.requirementIds ?? [],
    ...(task.delivers ? { delivers: task.delivers } : {}),
    touches: task.touches ?? [],
    exports: task.exports ?? [],
    seedSteps: task.steps ?? [],
    expectedOutputs: task.expectedOutputs ?? [],
  }));
  const rootCache = new Map<string, string>();
  const featureRootOf = (featureId: string): string => {
    const cached = rootCache.get(featureId);
    if (cached !== undefined) return cached;
    const files = tasks.filter((task) => task.featureId === featureId && task.type !== "phase0" && task.type !== "completion").flatMap((task) => (task.files.length > 0 ? task.files : task.writeScope));
    const root = commonRoot(files, featureId);
    rootCache.set(featureId, root);
    return root;
  };
  const rules = input.active
    // A "=> not_applicable" row says what does not apply. A model that quotes it has its answer rejected.
    .filter((node) => node.kind === "rule" && node.fields.system_rule === true && !/=>\s*(?:not_applicable|open_[a-z_]+)\b/i.test(node.text))
    .map((node) => {
      const scope = isRecord(node.fields.scope_predicate) ? node.fields.scope_predicate : {};
      return { id: node.id, text: node.text, touches: [...stringList(scope.any), ...stringList(scope.all)] };
    });
  return {
    tasks,
    contracts: input.contracts.map((contract) => ({
      id: contract.id,
      producer: contract.producer,
      consumers: contract.consumers,
      schema: contract.schema,
      route: contract.route,
      ...(contract.method !== undefined ? { method: contract.method } : {}),
      ...(contract.requestType !== undefined ? { requestType: contract.requestType } : {}),
      ...(contract.responseType !== undefined ? { responseType: contract.responseType } : {}),
      ...(contract.statuses !== undefined ? { statuses: contract.statuses } : {}),
    })),
    entities: input.entities.map((entity) => ({
      id: entity.id,
      table: entity.table,
      owner: entity.owner,
      columns: entity.columns.map((column) => ({
        name: column.name,
        type: column.type,
        nullable: column.nullable,
        ...(column.unique === true ? { unique: true } : {}),
        ...(column.enum !== undefined ? { enum: column.enum } : {}),
        ...(column.references !== undefined ? { references: { table: column.references.table, column: column.references.column } } : {}),
      })),
      ...(entity.appendOnly === true ? { appendOnly: true } : {}),
      ...(entity.uniqueTogether !== undefined ? { uniqueTogether: entity.uniqueTogether } : {}),
      ...(entity.stateMachine !== undefined ? { stateMachine: entity.stateMachine } : {}),
    })),
    rules,
    adrs: input.adrs,
    decisions: input.decisions.map((decision) => ({ id: decision.id, title: decision.title, text: decision.text })),
    flows: input.flows.map((flow) => ({ id: flow.id, title: flow.title, steps: flow.steps, failureModes: flow.failureModes })),
    conventions: input.conventions,
    ...(input.handlers ? { handlers: true } : {}),
    ...(input.browser ? { browser: true } : {}),
    ...(input.ownTests ? { efRunner: false } : {}),
    errorEnvelope: input.errorEnvelope,
    finalChecks: input.active.flatMap((node) => {
      const steps = node.kind === "check" && node.fields.gate === "feature_journey" ? parseJourneySteps(node.fields.journey_steps) : [];
      return steps.length === 0 ? [] : [{ feature: String(node.fields.feature ?? ""), steps }];
    }),
    stack: input.stack,
    featureRootOf,
    ...(input.requirementGroups.length === 0
      ? {}
      : {
          memberIdsByGroupId: new Map(input.requirementGroups.map((group) => [group.groupId, group.members.map((member) => member.id)] as const)),
          requirementMembers: input.requirementGroups.flatMap((group) => group.members),
        }),
  };
}

/**
 * Attaches `detail` to every task: the stored one (`task.fields.detail`) when it parses and passes the lint,
 * else the deterministic author's. The completion task also gets every flow.
 */
function withDetails(tasks: readonly GoldTask[], world: AuthorWorld, active: GoldPlanInput["nodes"]): GoldTask[] {
  const derived = authorAllDeterministic(world);
  const byId = new Map(active.map((node) => [node.id, node] as const));
  return tasks.map((task) => {
    const stored = byId.get(task.id)?.fields.detail;
    let detail: TaskDetail | undefined;
    if (stored !== undefined) {
      const parsed = parseTaskDetail(stored);
      if (parsed.detail !== null && validateTaskDetail(parsed.detail, validationContextFor(world, task.id)).length === 0) detail = parsed.detail;
    }
    const chosen = detail ?? derived.get(task.id);
    return chosen === undefined ? task : { ...task, detail: chosen };
  });
}

/** The wiring task draws the menu and a page task draws the links inside its page: said in their goals. */
function withMenu(tasks: readonly GoldTask[], menu: readonly string[]): GoldTask[] {
  if (menu.length === 0) return [...tasks];
  return tasks.map((task) => {
    if (task.id === "FI-APP") return { ...task, goal: `${task.goal} Draw the menu and every link with exactly these words. ${menu.join(" ")}` };
    const own = menu.filter((line) => {
      const from = /^The page (\/\S*) has a link/.exec(line)?.[1];
      return from !== undefined && task.writeScope.some((file) => /\.[jt]sx$/.test(file)) && new RegExp(`(?:^|\\s)${from}(?=[\\s.,]|$)`).test(task.goal);
    });
    return own.length === 0 ? task : { ...task, goal: `${task.goal} It must: ${own.join(" ")}` };
  });
}

/** One line per feature: its files by where they run. */
function sidesByFeature(tasks: readonly GoldTask[], features: readonly GoldFeature[]): string[] {
  const planned = tasks.map((task) => ({ id: task.id, writeScope: task.writeScope, dependsOn: task.dependsOn, exports: task.exports ?? [] }));
  const signatures = new Map(tasks.map((task) => [task.id, (task.detail?.exports ?? []).map((item) => item.signature)] as const));
  const sides = fileSides(planned, (id) => signatures.get(id) ?? []);
  return features.flatMap((feature) => {
    const files = [...new Set(tasks.filter((task) => task.featureId === feature.id).flatMap((task) => task.writeScope))].filter((file) => sides.has(file));
    const parts = (["browser", "server", "shared"] as const).flatMap((side) => {
      const own = files.filter((file) => sides.get(file) === side);
      return own.length === 0 ? [] : [`${side}: ${own.map((file) => `\`${file}\``).join(", ")}`];
    });
    return parts.length === 0 ? [] : [`${feature.title} -- ${parts.join("; ")}`];
  });
}

function sourceTexts(input: {
  readonly contracts: readonly GoldContract[];
  readonly entities: readonly GoldEntity[];
  readonly adrs: AssembledPlan["adrs"];
  readonly decisions: AssembledPlan["decisions"];
  readonly world: AuthorWorld;
}): Map<string, string> {
  const out = new Map<string, string>();
  for (const task of input.world.tasks) {
    const packet = buildTaskContextPacket(input.world, task.id);
    for (const rule of packet.task.rules) out.set(rule.id, rule.text);
  }
  for (const rule of input.world.rules) out.set(rule.id, rule.text);
  for (const adr of input.adrs) out.set(adr.id, `${adr.title}: ${adr.choice}`);
  for (const decision of input.decisions) out.set(decision.id, `${decision.title}: ${decision.text}`);
  for (const contract of input.contracts) out.set(contract.id, `${contract.method ?? ""} ${contract.route}`.trim());
  for (const entity of input.entities) out.set(entity.id, `table ${entity.table}`);
  return out;
}
