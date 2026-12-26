import { checkAll, checkEach, FeaturePlanError } from "./errors.js";
import { fieldBindIssue, knownResponseFields } from "./field-bind.js";
import { classifyJourneyEntry } from "./journey-script.js";
import { lintOracleCase } from "./oracle-lint.js";
import type { PlanContext } from "./ports.js";
import {
  assertDisjointWriteScopes,
  assertTaskBounds,
  NEXT_APP_FILE_GLOBS,
  assertNoPhase0OwnedWrites,
  PHASE0_OWNED_GLOBS,
  assertWithinFeatureRoot,
  describeEndpoints,
  normalizePath,
  routeMatches,
  routesInText,
} from "./scope.js";
import { entryPointKind, expectsProse } from "../graph-compiler/plan-completeness-gate.js";
import { isNextStack } from "../stack-names.js";
import type { ArchitectureContext, EndpointInput, FeaturePlanDocument, PlannedCheck, PlannedTask } from "./types.js";

export interface FeaturePlanValidationOptions {
  /**
   * When true, a leaf that names no requirement is rejected (BUG-011). Default false keeps the
   * behaviour the daemon's repairRequirementLinks safety net relies on.
   */
  readonly requireLeafRequirements?: boolean;
  /** Ask that every capability and rule of this feature has a task that says it delivers it. */
  readonly checkDelivers?: boolean;
}

export function validateFeaturePlan(
  document: FeaturePlanDocument,
  context: PlanContext,
  options: FeaturePlanValidationOptions = {},
): void {
  if (document.integration.taskType !== "feature_integration" || document.integration.integrationSlot !== "096") {
    throw new FeaturePlanError("missing_integration_slot", "Feature plan is missing the Task 096 integration slot", {
      featureId: document.featureId,
    });
  }
  if (document.tasks.some((task) => task.taskType === "feature_integration")) {
    throw new FeaturePlanError("missing_integration_slot", "Feature integration slot must be a single dedicated task");
  }
  const all = [...document.tasks, document.integration];
  const ids = all.map((task) => task.id);
  assertUnique(ids, "Duplicate task id");
  checkAll([
    () => assertTasks(all, ids, context),
    () => assertDisjointWriteScopes(all),
    () => assertSlots(document, options),
    () => assertReferences(all, context),
    () => assertArchitectureRules(all, document, context),
    () => assertCheckIds(all, document),
    () => assertRequirementsCovered(document, context),
    ...(options.checkDelivers === true ? [() => assertDelivers(all, document, context)] : []),
  ]);
}

function assertTasks(all: readonly PlannedTask[], ids: readonly string[], context: PlanContext): void {
  checkEach(all, (task) => {
    checkAll([() => assertTaskBounds(task), () => assertTouches(task), () => assertVisibleChecks(task, context)]);
    if (task.dependsOn.includes(task.id)) {
      throw new FeaturePlanError("dangling_node", `Task ${task.id} depends on itself`, { nodeId: task.id });
    }
    for (const dependency of task.dependsOn) {
      if (!ids.includes(dependency)) {
        throw new FeaturePlanError("dangling_node", `Task ${task.id} depends on missing task ${dependency}`, {
          nodeId: dependency,
        });
      }
    }
  });
}

function assertSlots(document: FeaturePlanDocument, options: FeaturePlanValidationOptions): void {
  const leaves = document.tasks.filter((task) => task.taskType === "leaf");
  if (options.requireLeafRequirements === true) {
    for (const leaf of leaves) {
      if (leaf.requirementIds.length === 0) {
        throw new FeaturePlanError("invalid_model_output", `Leaf ${leaf.id} implements no requirement`, { taskId: leaf.id });
      }
    }
  }
  for (const leaf of leaves) {
    if (leaf.dependsOn.includes(document.integration.id)) {
      throw new FeaturePlanError("invalid_model_output", `Leaf ${leaf.id} cannot depend on the integration slot`);
    }
  }
  for (const leaf of leaves) {
    if (!document.integration.dependsOn.includes(leaf.id)) {
      throw new FeaturePlanError(
        "invalid_model_output",
        `Integration slot must depend on leaf ${leaf.id}`,
        { taskId: leaf.id },
      );
    }
  }
  if (!document.integration.checks.some((check) => check.id === document.journeyCheck.id)) {
    throw new FeaturePlanError("missing_visible_check", "Feature integration slot must carry the journey check");
  }
}

function assertReferences(all: readonly PlannedTask[], context: PlanContext): void {
  const requirementIds = new Set(context.requirements.map((requirement) => requirement.id));
  const contractIds = new Set(context.contracts.map((contract) => contract.id));
  const entityIds = new Set(context.entities.map((entity) => entity.id));
  checkEach(all, (task) => {
    for (const requirementId of task.requirementIds) {
      if (!requirementIds.has(requirementId)) {
        throw new FeaturePlanError(
          "dangling_node",
          `Task ${task.id} references ${requirementId} which does not exist`,
          { nodeId: requirementId },
        );
      }
    }
    for (const contractId of task.contractIds) {
      if (!contractIds.has(contractId)) {
        throw new FeaturePlanError("dangling_node", `Task ${task.id} consumes missing contract ${contractId}`, {
          nodeId: contractId,
        });
      }
    }
    for (const entityId of task.entityIds) {
      const entity = context.entities.find((item) => item.id === entityId);
      if (!entity || !entityIds.has(entityId)) {
        throw new FeaturePlanError("dangling_node", `Task ${task.id} touches missing entity ${entityId}`, {
          nodeId: entityId,
        });
      }
      for (const tag of entity.touches) {
        if (!task.touches.includes(tag)) {
          throw new FeaturePlanError(
            "closed_tag",
            `Task ${task.id} touches entity ${entityId} but omits inherited tag ${tag}`,
            { taskId: task.id, tag },
          );
        }
      }
    }
  });
}

function assertCheckIds(all: readonly PlannedTask[], document: FeaturePlanDocument): void {
  const seenChecks = new Set<string>();
  for (const task of all) {
    for (const check of task.checks) {
      if (seenChecks.has(check.id) && check.id !== document.journeyCheck.id) {
        throw new FeaturePlanError("invalid_model_output", `Duplicate check id ${check.id}`, { id: check.id });
      }
      seenChecks.add(check.id);
    }
  }
}

/**
 * With a product plan: every capability and rule of the feature is delivered by some task, and nothing unknown is
 * claimed. All of it is one fault, so one repair round can put it right.
 */
function assertDelivers(all: readonly PlannedTask[], document: FeaturePlanDocument, context: PlanContext): void {
  const product = context.architectureContext?.product;
  const items = product?.items ?? [];
  if (items.length === 0) return;
  const allowed = new Set(items.map((item) => item.id));
  const cases = new Set(product!.capabilities.flatMap((item) => item.acceptance.map((_, index) => `${item.id}#${String(index + 1)}`)));
  const unknown = all.flatMap((task) => (task.delivers ?? []).filter((id) => !allowed.has(id)).map((id) => `task ${task.id} delivers ${id}`));
  const claimed = (document.proves ?? []).filter((ref) => !cases.has(ref));
  const delivered = new Set(all.flatMap((task) => task.delivers ?? []));
  const missing = items.filter((item) => item.required && !delivered.has(item.id));
  const faults = [
    ...(unknown.length > 0 ? [`Unknown ids in delivers (${unknown.join("; ")}). Allowed ids: ${[...allowed].join(", ")}.`] : []),
    ...(missing.length > 0 ? [`Nothing delivers ${missing.map((item) => `${item.id} (${item.title})`).join(", ")}. Add each id to "delivers" of the task that builds it.`] : []),
    ...(claimed.length > 0 ? [`proves names unknown cases ${claimed.join(", ")}. Allowed: ${[...cases].join(", ")}.`] : []),
  ];
  if (faults.length > 0) throw new FeaturePlanError("uncovered_requirement", faults.join(" "), { missing: missing.map((item) => item.id) });
}

function assertRequirementsCovered(document: FeaturePlanDocument, context: PlanContext): void {
  const leaves = document.tasks.filter((task) => task.taskType === "leaf");
  checkEach(context.requirements, (requirement) => {
    const owners = leaves.filter((task) => task.requirementIds.includes(requirement.id));
    if (owners.length === 0) {
      throw new FeaturePlanError(
        "uncovered_requirement",
        `Requirement ${requirement.id} has no implementing leaf task`,
        { nodeId: requirement.id },
      );
    }
    const visible = owners.flatMap((task) =>
      task.checks.filter((check) => coversRequirement(check, requirement.id, task.exports ?? [])),
    );
    if (visible.length === 0) {
      throw new FeaturePlanError(
        "missing_visible_check",
        `Requirement ${requirement.id} has no visible check. On ${owners.map((task) => task.id).join(", ")}, add a check whose requirement_ids include ${requirement.id}. A visible entry point is a route (GET /api/items), a page (/items or /items role=button[name=Save]), or a name that task exports.`,
        { nodeId: requirement.id },
      );
    }
  });
}

/**
 * A check covers a requirement when it names that requirement and its entry point is visible:
 * a route (`GET /api/items`), a page (`/items`, `/items role=…`, or `role=…`), or a name that same
 * task exports. A task that owns no requirement is not asked for one.
 */
function coversRequirement(check: PlannedCheck, requirementId: string, taskExports: readonly string[]): boolean {
  if (!check.requirementIds.includes(requirementId)) return false;
  const entry = classifyJourneyEntry(check.entryPoint, check.exportName ?? null);
  if (entry.kind === "api" || entry.kind === "page") return true;
  return (
    taskExports.includes(check.entryPoint.trim()) ||
    (typeof check.exportName === "string" && taskExports.includes(check.exportName.trim()))
  );
}

function assertTouches(task: PlannedTask): void {
  if (task.touches.length === 0) {
    throw new FeaturePlanError("closed_tag", `Task ${task.id} declares no touches tags`, { taskId: task.id });
  }
}

function assertVisibleChecks(task: PlannedTask, context: PlanContext): void {
  checkEach(task.checks, (check) => {
    const known = knownResponseFields(
      {
        checkId: check.id,
        entryPoint: check.entryPoint,
        assertion: check.example.assertion,
        expected: check.example.expected,
      },
      context.contracts,
    );
    if (known) writeAssertion(check, dropUnknownResponseReads(check.example.assertion, known));
    const taskPublicPaths = [...new Set([...task.files, ...task.writeScope])];
    assertCheckClean(check, taskPublicPaths);
    const issue = fieldBindIssue(
      {
        checkId: check.id,
        entryPoint: check.entryPoint,
        assertion: check.example.assertion,
        expected: check.example.expected,
      },
      context.contracts,
    );
    if (issue) {
      throw new FeaturePlanError("response_field", issue, { checkId: check.id });
    }
  });
}

function assertCheckClean(check: PlannedCheck, publicPaths: readonly string[] = []): void {
  if (expectsProse(check.example.expected)) {
    throw new FeaturePlanError(
      "check_expected_prose",
      `Check ${check.id} expected is a prose sentence. expected is a value or shape ({ ok: true, orderId: string }, 200, [], throws BudgetError), never a sentence.`,
      { checkId: check.id },
    );
  }
  const issues = lintOracleCase(
    {
      assertion: check.example.assertion,
      input: check.example.input,
      expected: check.example.expected,
      entryPoint: check.entryPoint,
      kind: check.kind,
    },
    publicPaths,
  );
  if (issues.length > 0) {
    throw new FeaturePlanError("weak_visible_check", `Visible check ${check.id} was refused: ${issues.map((issue) => issue.message).join("; ")}`, {
      checkId: check.id,
      issues: issues.map((issue) => issue.code),
    });
  }
}

function assertUnique(ids: readonly string[], message: string): void {
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) {
      throw new FeaturePlanError("invalid_model_output", `${message} ${id}`, { id });
    }
    seen.add(id);
  }
}

const ENVELOPE_FIELDS = new Set(["data", "error", "code", "message", "details", "status", "ok", "length", "headers"]);

/**
 * Q04: only when the context carries an architecture. Every message names the file, route or field and
 * what is allowed, because the T07 patch repair uses it to write the fix.
 */
function assertArchitectureRules(all: readonly PlannedTask[], document: FeaturePlanDocument, context: PlanContext): void {
  const architecture = context.architectureContext;
  if (!architecture) return;
  checkAll([
    () => assertFilePlaces(all, architecture),
    () => assertRequiredRouteFiles(all, architecture),
    () => assertScreensAndData(document, context, architecture),
    () => assertEndpointChecks(all, document, context, architecture),
  ]);
}

function assertFilePlaces(all: readonly PlannedTask[], architecture: ArchitectureContext): void {
  if (!architecture.databaseExists) checkEach(all, assertNoPhase0OwnedWrites);
  const root = architecture.featureRoot;
  // Next.js widens the root only for App Router pages and API routes; every other stack keeps one root.
  const nextRoutes = [...(isNextStack(architecture.stack?.map((item) => item.name)) ? NEXT_APP_FILE_GLOBS : []), ...(architecture.databaseExists ? PHASE0_OWNED_GLOBS : [])];
  if (root !== undefined && root.length > 0) {
    checkEach(all, (task) => assertWithinFeatureRoot(task, root, nextRoutes));
  }
}

function assertEndpointChecks(all: readonly PlannedTask[], document: FeaturePlanDocument, context: PlanContext, architecture: ArchitectureContext): void {
  const endpoints: EndpointInput[] = [...(architecture.ownedEndpoints ?? []), ...(architecture.consumedEndpoints ?? [])];
  if (endpoints.length === 0) return;
  const responseTypes = new Map<string, string>();
  for (const contract of context.contracts) {
    if (contract.responseType !== undefined) responseTypes.set(contract.route, contract.responseType);
  }
  const checks = [...all.flatMap((task) => task.checks.map((check) => ({ task, check }))), { task: document.integration, check: document.journeyCheck }];
  checkEach(checks, ({ check }) => {
    if (check.kind !== "api") return;
    const routes = routesCalledBy(check);
    const unknown = routes.filter((route) => !endpoints.some((endpoint) => routeMatches(endpoint.route, route)));
    if (unknown.length > 0) {
      throw new FeaturePlanError(
        "check_route_not_owned",
        `Check ${check.id} calls ${unknown.join(", ")}, which is not an owned or consumed endpoint. Allowed: ${describeEndpoints(endpoints)}`,
        { checkId: check.id, routes: unknown },
      );
    }
    const called = endpoints.find((endpoint) => routes.some((route) => routeMatches(endpoint.route, route)));
    const responseType = called === undefined ? undefined : (called.responseType ?? responseTypes.get(called.route));
    const allowed = responseType === undefined ? [] : fieldsOfType(responseType);
    if (called === undefined || allowed.length === 0) return;
    writeAssertion(check, dropUnknownResponseReads(check.example.assertion, allowed));
    for (const field of fieldsRead(check.example.assertion)) {
      if (ENVELOPE_FIELDS.has(field) || allowed.includes(field)) continue;
      throw new FeaturePlanError(
        "check_field_not_in_response",
        `Check ${check.id} reads response field '${field}', which ${called.route} does not return. Response fields: ${allowed.join(", ")}`,
        { checkId: check.id, field },
      );
    }
  });
}

const UI_FILE = /\.(?:tsx|jsx|vue|svelte|html)$/i;

/**
 * Every page the architecture gives this feature is built by a task and used in the journey, and every table is read and
 * written by one. Without this a plan of pure functions and API handlers passed, and the finished app had nothing to look
 * at and saved nothing. All that is missing is said at once, so one repair can add it all.
 */
function assertScreensAndData(document: FeaturePlanDocument, context: PlanContext, architecture: ArchitectureContext): void {
  const found: { readonly code: string; readonly text: string }[] = [];
  // Next.js pages are asked for by file (`route_file_missing`).
  const screens = isNextStack(architecture.stack?.map((item) => item.name)) || architecture.requiredRouteFiles?.length ? [] : (architecture.screens ?? []);
  const missing = screens.filter(
    (screen) =>
      !document.tasks.some(
        (task) => task.files.some((file) => UI_FILE.test(file)) && (task.wiringNeeds ?? []).some((need) => need.kind === "route" && routeMatches(screen.route, need.path)),
      ),
  );
  if (missing.length > 0) {
    found.push({
      code: "screen_missing",
      text: `No task builds ${missing.map((screen) => `the page ${screen.route} (${screen.purpose})`).join(", ")}. For each page add a task that writes a component file (.tsx) under the feature root, which loads and changes its data through the endpoints, and give that task wiring_needs [{"kind":"route","path":"<the page address>","symbol":"<the component>"}].`,
    });
  }
  const opened = (document.journey ?? []).flatMap((step) => (step.do === "goto" ? [step.path.split(/[?#]/)[0] || "/"] : []));
  const untried = screens.filter((screen) => !opened.some((path) => routeMatches(screen.route, path)));
  if (untried.length > 0) {
    found.push({
      code: "screen_not_tried",
      text: `The journey never opens ${untried.map((screen) => screen.route).join(", ")}. Add {"do":"goto","path":"<the page address>"} for each ({id} in the address is the id of what was saved last), use what is on the page, and expect what it shows.`,
    });
  }
  const used = new Set(document.tasks.flatMap((task) => task.entityIds));
  const unused = context.entities.filter((entity) => !used.has(entity.id));
  if (unused.length > 0) {
    found.push({
      code: "entity_not_stored",
      text: `No task saves ${unused.map((entity) => entity.id).join(", ")}. Add a task (or widen one) whose code reads and writes that table in the app's database, whose entity_ids name it, and let the endpoints use it.`,
    });
  }
  if (found.length > 0) throw new FeaturePlanError(found[0]!.code, found.map((item) => item.text).join(" "), { codes: found.map((item) => item.code) });
}

function assertRequiredRouteFiles(all: readonly PlannedTask[], architecture: ArchitectureContext): void {
  checkEach(architecture.requiredRouteFiles ?? [], (required) => {
    const file = normalizePath(required.file);
    const written = all.some((task) => task.files.some((item) => normalizePath(item) === file));
    if (!written) {
      throw new FeaturePlanError(
        "route_file_missing",
        `Route ${required.route} needs a task that writes ${required.file} (a thin adapter that calls this feature's code). Add it to an existing task or add one task.`,
        { route: required.route, file: required.file },
      );
    }
  });
  const requiredFiles = (architecture.requiredRouteFiles ?? []).map((required) => required.file);
  if (requiredFiles.length === 0) return;
  checkEach(all, (task) => {
    if (taskHasRunnableCheck(task, requiredFiles)) return;
    throw new FeaturePlanError(
      "missing_visible_check",
      `Task ${task.id} needs a runnable check: a route or page check when it writes a required route file, otherwise a module check with a concrete expected.`,
      { taskId: task.id },
    );
  });
}

/**
 * A task that writes a required route file still needs a runnable check: a route or page check.
 * Tasks with no required route file are covered by the per-requirement visible-check rule.
 */
export function taskHasRunnableCheck(task: PlannedTask, requiredFiles: readonly string[]): boolean {
  const concrete = task.checks.filter((check) => {
    const expected = check.example.expected.trim();
    return expected.length > 0 && !expectsProse(expected);
  });
  const writesSurface = task.files.some((file) => requiredFiles.some((required) => normalizePath(required) === normalizePath(file)));
  if (writesSurface) {
    return concrete.some((check) => {
      const kind = entryPointKind(check.entryPoint);
      return kind === "route" || kind === "page";
    });
  }
  if (task.requirementIds.length === 0) return true;
  return concrete.length > 0;
}

/**
 * Routes a check calls: its entry point plus the routes in its request input and assertion. The expected
 * response and quoted data values (`"url":"/checkout"`, `.toBe("/cart")`) are data the endpoint returns,
 * not endpoints the check calls, so a path-looking string there must not trip check_route_not_owned.
 */
function routesCalledBy(check: PlannedCheck): string[] {
  const withoutData = (text: string): string =>
    text
      .replace(/(["'])\s*:\s*(["'])[^"']*\2/g, "$1:$2$2")
      .replace(/\.(toBe|toEqual|toStrictEqual|toContain|toMatch)\(\s*(["'`])[^"'`]*\2\s*\)/g, ".$1($2$2)");
  return routesInText([check.entryPoint, withoutData(check.example.input), withoutData(check.example.assertion)].join(" "));
}

/** Property names declared in a TypeScript object type, for example `{ id: string; items?: Card[] }`. */
export function fieldsOfType(typeText: string): string[] {
  const names = new Set<string>();
  for (const match of typeText.matchAll(/(?:^|[{;,\n])\s*(?:readonly\s+)?["']?([A-Za-z_][\w]*)["']?\??\s*:/g)) {
    if (match[1] !== undefined) names.add(match[1]);
  }
  return [...names];
}

/**
 * Drops response reads the route does not return, and keeps the status assertion.
 * A list check that guesses `products` on a route whose fields are `product, id, title`
 * becomes a status check instead of stopping planning.
 */
export function dropUnknownResponseReads(assertion: string, allowed: readonly string[]): string {
  const ok = new Set<string>([...allowed, ...ENVELOPE_FIELDS]);
  const illegal = fieldsRead(assertion).filter((field) => !ok.has(field));
  if (illegal.length === 0) return assertion;
  const kept = assertion
    .split(/\n+|(?<=;)\s*/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .filter((part) => !illegal.some((field) => new RegExp(`\\b${field}\\b`).test(part)));
  if (kept.length === 0) {
    const status = /\.toBe\(\s*([1-5]\d{2})\s*\)/.exec(assertion);
    return status?.[1] ? `expect(res.status).toBe(${status[1]})` : "expect(res.status).toBe(200)";
  }
  return kept.join("\n");
}

function writeAssertion(check: PlannedCheck, assertion: string): void {
  if (check.example.assertion === assertion) return;
  (check.example as { assertion: string }).assertion = assertion;
}

/** First-level fields an assertion reads off the response body: `body.x`, `body.data.x`, `json().x`. */
function fieldsRead(assertion: string): string[] {
  const names = new Set<string>();
  const patterns = [
    /\b(?:res|response|result|resp)\.body\.data\.([A-Za-z_]\w*)/g,
    /\b(?:res|response|result|resp)\.body\.([A-Za-z_]\w*)/g,
    /\bbody\.data\.([A-Za-z_]\w*)/g,
    /\.json\(\)\)?\.data\.([A-Za-z_]\w*)/g,
    /\.json\(\)\)?\.([A-Za-z_]\w*)/g,
  ];
  for (const pattern of patterns) {
    for (const match of assertion.matchAll(pattern)) {
      if (match[1] !== undefined) names.add(match[1]);
    }
  }
  return [...names];
}
