import { navScreens } from "./nav.js";
import { type DraftCleanups, normalizeArchitectDraft } from "./draft-normalize.js";
import {
  type ArchitectureViolation,
  type OpenQuestionSpec,
  type OperationsSpec,
  type ProductSpec,
  type QualityTargetSpec,
  type ScreenSpec,
  type SystemSkeleton,
  violation,
  WORD_BUDGET,
} from "./types.js";

export const TOUCHES_TAGS = [
  "personal_data",
  "credentials",
  "money",
  "user_content",
  "authn",
  "authz",
  "session",
  "scheduling",
  "time_display",
  "file_upload",
  "file_download",
  "external_api",
  "inbound_webhook",
  "outbound_message",
  "background_job",
  "realtime",
  "destructive_write",
  "bulk_write",
  "migration",
  "search",
  "form_input",
  "route",
  "interactive_ui",
  "logging",
  "config_env",
  "caching",
  "rate_limited",
  "concurrent_edit",
] as const;

const TOUCHES = new Set<string>(TOUCHES_TAGS);

export type ArchitectParse =
  | { readonly kind: "skeleton"; readonly skeleton: SystemSkeleton; readonly cleanups?: DraftCleanups }
  | { readonly kind: "blocked"; readonly violations: readonly ArchitectureViolation[] }
  | { readonly kind: "invalid"; readonly violations: readonly ArchitectureViolation[] };

export function parseArchitectOutput(raw: string): ArchitectParse {
  const extracted = extractJson(raw);
  if (!extracted.ok) {
    return { kind: "invalid", violations: [violation("schema_invalid", extracted.message)] };
  }
  let value: unknown;
  try {
    value = JSON.parse(extracted.json) as unknown;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { kind: "invalid", violations: [violation("schema_invalid", message)] };
  }
  if (!isRecord(value)) {
    return { kind: "invalid", violations: [violation("schema_invalid", "system-architect@1 output must be an object")] };
  }
  if (value.blocked === true) {
    return parseBlocked(value);
  }
  const errors: string[] = [];
  const cleaned = normalizeArchitectDraft(value);
  const skeleton = readSkeleton(cleaned.value, errors);
  if (!skeleton || errors.length > 0) {
    return {
      kind: "invalid",
      violations: [violation("schema_invalid", errors.join("; ") || "system-architect@1 output is invalid")],
    };
  }
  return { kind: "skeleton", skeleton, cleanups: cleaned.cleanups };
}

export function countSkeletonWords(skeleton: SystemSkeleton): number {
  const chunks: string[] = [];
  collectStrings(skeleton, chunks);
  return chunks.join(" ").split(/\s+/).filter((word) => word.length > 0).length;
}

export function wordBudgetViolation(skeleton: SystemSkeleton): ArchitectureViolation | null {
  const count = countSkeletonWords(skeleton);
  if (count <= WORD_BUDGET) return null;
  return violation(
    "over_word_budget",
    `Skeleton is ${count} words; the upfront skeleton must stay within ${WORD_BUDGET} words.`,
  );
}

function extractJson(raw: string): { ok: true; json: string } | { ok: false; message: string } {
  const trimmed = raw.trim();
  const fences = [...trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)];
  if (fences.length > 1) {
    return { ok: false, message: "system-architect@1 output contains more than one JSON fence" };
  }
  const first = fences[0];
  if (first) {
    return { ok: true, json: (first[1] ?? "").trim() };
  }
  return { ok: true, json: trimmed };
}

function parseBlocked(value: Record<string, unknown>): ArchitectParse {
  const errors: string[] = [];
  exactKeys(value, ["blocked", "reason", "missing_ids"], "blocked", errors);
  const reason = readText(value.reason, "blocked.reason", errors);
  const missing = value.missing_ids === undefined ? [] : readIdList(value.missing_ids, "blocked.missing_ids", errors);
  if (!reason || errors.length > 0) {
    return { kind: "invalid", violations: [violation("schema_invalid", errors.join("; "))] };
  }
  return {
    kind: "blocked",
    violations: [violation("blocked", reason, missing ?? [])],
  };
}

function readSkeleton(value: Record<string, unknown>, errors: string[]): SystemSkeleton | null {
  exactKeys(
    value,
    [
      "components",
      "entities",
      "contracts",
      "rules",
      "conventions",
      "env_manifest",
      "risks",
      "topology",
      "stack",
      "auth",
      "feature_map",
      "seams",
      "diagrams",
      "adrs",
      "events",
      "routes",
      "error_envelope",
      "response_convention",
      "rewrites",
      "flows",
      "product",
      "quality_targets",
      "screens",
      "operations",
      "open_questions",
    ],
    "skeleton",
    errors,
  );
  const components = readArray(value.components, "components", errors, readComponent);
  const entities = readArray(value.entities, "entities", errors, readEntity);
  const contracts = readArray(value.contracts, "contracts", errors, readContract);
  const rules = readArray(value.rules, "rules", errors, readRule);
  const conventions = readTextList(value.conventions, "conventions", errors);
  const envManifest = readArray(value.env_manifest, "env_manifest", errors, readEnv);
  const risks = readArray(value.risks, "risks", errors, readRisk);
  const topology = readTopology(value.topology, errors);
  const stack = readArray(value.stack, "stack", errors, readStack);
  const auth = readAuth(value.auth, errors);
  const featureMap = readArray(value.feature_map, "feature_map", errors, readFeature);
  const seams = readArray(value.seams, "seams", errors, readSeam);
  const diagrams = readArray(value.diagrams, "diagrams", errors, readDiagram);
  const adrs = readArray(value.adrs, "adrs", errors, readAdr);
  const events = readArray(value.events, "events", errors, readEvent);
  const routes = readArray(value.routes, "routes", errors, readRoute);
  const errorEnvelope = readText(value.error_envelope, "error_envelope", errors);
  const responseConvention = readText(value.response_convention, "response_convention", errors);
  const rewrites = value.rewrites === undefined ? [] : readIdList(value.rewrites, "rewrites", errors);
  const flows = value.flows === undefined ? undefined : readArray(value.flows, "flows", errors, readFlow);
  // WP14 keys are optional here, so a draft without them still loads; the synthesizer asks for them.
  const product = value.product === undefined ? undefined : readProduct(value.product, "product", errors);
  const qualityTargets =
    value.quality_targets === undefined ? undefined : readArray(value.quality_targets, "quality_targets", errors, readQualityTarget);
  const screens = value.screens === undefined ? undefined : readArray(value.screens, "screens", errors, readScreen);
  const operations = value.operations === undefined ? undefined : readOperations(value.operations, "operations", errors);
  const openQuestions =
    value.open_questions === undefined ? undefined : readArray(value.open_questions, "open_questions", errors, readOpenQuestion);
  if (
    !components ||
    !entities ||
    !contracts ||
    !rules ||
    !conventions ||
    !envManifest ||
    !risks ||
    !topology ||
    !stack ||
    !auth ||
    !featureMap ||
    !seams ||
    !diagrams ||
    !adrs ||
    !events ||
    !routes ||
    !errorEnvelope ||
    !responseConvention ||
    !rewrites ||
    flows === null
  ) {
    return null;
  }
  if (featureMap.length === 0) errors.push("feature_map must name at least one feature");
  if (stack.length === 0) errors.push("stack must name at least one runtime");
  if (topology.directories.length === 0) errors.push("topology.directories must not be empty");
  const kinds = new Set(diagrams.map((diagram) => diagram.kind));
  if (!kinds.has("context") || !kinds.has("data_flow")) {
    errors.push("diagrams must include context and data_flow");
  }
  if (errors.length > 0) return null;
  return {
    components,
    entities,
    contracts,
    rules,
    conventions,
    env_manifest: envManifest,
    risks,
    topology,
    stack,
    auth,
    feature_map: featureMap,
    seams,
    diagrams,
    adrs,
    events,
    routes,
    error_envelope: errorEnvelope,
    response_convention: responseConvention,
    rewrites,
    ...(flows !== undefined ? { flows } : {}),
    ...(product !== undefined && product !== null ? { product } : {}),
    ...(qualityTargets !== undefined && qualityTargets !== null ? { quality_targets: qualityTargets } : {}),
    ...(screens !== undefined && screens !== null ? { screens } : {}),
    ...(operations !== undefined && operations !== null ? { operations } : {}),
    ...(openQuestions !== undefined && openQuestions !== null ? { open_questions: openQuestions } : {}),
  };
}

function readProduct(value: unknown, path: string, errors: string[]): ProductSpec | null {
  const record = expectRecord(value, path, errors);
  if (!record) return null;
  exactKeys(record, ["problem", "users", "non_goals"], path, errors);
  const problem = readText(record.problem, `${path}.problem`, errors);
  const users = readText(record.users, `${path}.users`, errors);
  const nonGoals = readTextList(record.non_goals, `${path}.non_goals`, errors);
  if (!problem || !users || !nonGoals) return null;
  return { problem, users, non_goals: nonGoals };
}

function readQualityTarget(value: unknown, path: string, errors: string[]): QualityTargetSpec | null {
  const record = expectRecord(value, path, errors);
  if (!record) return null;
  exactKeys(record, ["name", "value", "proved_by"], path, errors);
  const name = readText(record.name, `${path}.name`, errors);
  const targetValue = readText(record.value, `${path}.value`, errors);
  const provedBy = readText(record.proved_by, `${path}.proved_by`, errors);
  if (!name || !targetValue || !provedBy) return null;
  return { name, value: targetValue, proved_by: provedBy };
}

function readScreen(value: unknown, path: string, errors: string[]): ScreenSpec | null {
  const record = expectRecord(value, path, errors);
  if (!record) return null;
  exactKeys(record, ["route", "purpose", "states", "calls", "owner", "signed_in", "reached_from", "title"], path, errors);
  const route = readText(record.route, `${path}.route`, errors);
  const purpose = readText(record.purpose, `${path}.purpose`, errors);
  const states = readTextList(record.states, `${path}.states`, errors);
  const calls = record.calls === undefined ? [] : readIdList(record.calls, `${path}.calls`, errors);
  const owner = readId(record.owner, `${path}.owner`, errors);
  if (!route || !purpose || !states || !calls || !owner) return null;
  // Optional, and never a reason to refuse a draft: what cannot be read is left out.
  const [links] = navScreens([record]);
  return { route, purpose, states, calls, owner, ...(links?.signed_in !== undefined ? { signed_in: links.signed_in } : {}), ...(links?.reached_from ? { reached_from: links.reached_from } : {}), ...(links?.title !== undefined ? { title: links.title } : {}) };
}

function readOperations(value: unknown, path: string, errors: string[]): OperationsSpec | null {
  const record = expectRecord(value, path, errors);
  if (!record) return null;
  exactKeys(record, ["environments", "deploy", "logging", "backup", "rollback"], path, errors);
  const environments = readTextList(record.environments, `${path}.environments`, errors);
  const deploy = readText(record.deploy, `${path}.deploy`, errors);
  const logging = readText(record.logging, `${path}.logging`, errors);
  const backup = readText(record.backup, `${path}.backup`, errors);
  const rollback = readText(record.rollback, `${path}.rollback`, errors);
  if (!environments || !deploy || !logging || !backup || !rollback) return null;
  return { environments, deploy, logging, backup, rollback };
}

function readOpenQuestion(value: unknown, path: string, errors: string[]): OpenQuestionSpec | null {
  const record = expectRecord(value, path, errors);
  if (!record) return null;
  exactKeys(record, ["question", "default"], path, errors);
  const question = readText(record.question, `${path}.question`, errors);
  const fallback = readText(record.default, `${path}.default`, errors);
  if (!question || !fallback) return null;
  return { question, default: fallback };
}

function readComponent(value: unknown, path: string, errors: string[]) {
  const record = expectRecord(value, path, errors);
  if (!record) return null;
  exactKeys(record, ["id", "name", "boundary", "action"], path, errors);
  const id = readId(record.id, `${path}.id`, errors);
  const name = readText(record.name, `${path}.name`, errors);
  const boundary = readText(record.boundary, `${path}.boundary`, errors);
  const action = record.action === undefined ? "keep" : readEnum(record.action, `${path}.action`, ["keep", "rewrite"], errors);
  if (!id || !name || !boundary || !action) return null;
  return { id, name, boundary, action };
}

function readEntity(value: unknown, path: string, errors: string[]) {
  const record = expectRecord(value, path, errors);
  if (!record) return null;
  exactKeys(
    record,
    ["id", "table", "fields", "relations", "owner", "indexes", "unique_together", "append_only", "state_machine", "first_row"],
    path,
    errors,
  );
  const id = readId(record.id, `${path}.id`, errors);
  const table = readId(record.table, `${path}.table`, errors);
  const fields = readArray(record.fields, `${path}.fields`, errors, readField);
  const relations = readArray(record.relations, `${path}.relations`, errors, readRelation);
  const owner = readId(record.owner, `${path}.owner`, errors);
  const indexes = record.indexes === undefined ? undefined : readArray(record.indexes, `${path}.indexes`, errors, readIndex);
  const uniqueTogether =
    record.unique_together === undefined
      ? undefined
      : readArray(record.unique_together, `${path}.unique_together`, errors, (item, itemPath, errs) =>
          readIdList(item, itemPath, errs),
        );
  const appendOnly = record.append_only === undefined ? undefined : readBoolean(record.append_only, `${path}.append_only`, errors);
  const stateMachine =
    record.state_machine === undefined ? undefined : readStateMachine(record.state_machine, `${path}.state_machine`, errors);
  if (!id || !table || !fields || !relations || !owner) return null;
  if (indexes === null || uniqueTogether === null || appendOnly === null || stateMachine === null) return null;
  return {
    id,
    table,
    fields,
    relations,
    owner,
    ...(indexes !== undefined ? { indexes } : {}),
    ...(uniqueTogether !== undefined ? { unique_together: uniqueTogether } : {}),
    ...(appendOnly !== undefined ? { append_only: appendOnly } : {}),
    // A wrong one is asked for again by the check of the design, it never spoils the whole answer.
    ...(typeof record.first_row === "string" && record.first_row.trim() !== "" ? { first_row: record.first_row.trim() } : {}),
    ...(stateMachine !== undefined ? { state_machine: stateMachine } : {}),
  };
}

function readIndex(value: unknown, path: string, errors: string[]) {
  const record = expectRecord(value, path, errors);
  if (!record) return null;
  exactKeys(record, ["columns", "unique"], path, errors);
  const columns = readIdList(record.columns, `${path}.columns`, errors);
  const unique = record.unique === undefined ? undefined : readBoolean(record.unique, `${path}.unique`, errors);
  if (!columns || unique === null) return null;
  if (columns.length === 0) errors.push(`${path}.columns must name at least one column`);
  return { columns, ...(unique !== undefined ? { unique } : {}) };
}

function readStateMachine(value: unknown, path: string, errors: string[]) {
  const record = expectRecord(value, path, errors);
  if (!record) return null;
  exactKeys(record, ["column", "states", "transitions"], path, errors);
  const column = readId(record.column, `${path}.column`, errors);
  const states = readTextList(record.states, `${path}.states`, errors);
  const transitions = readArray(record.transitions, `${path}.transitions`, errors, readTransition);
  if (!column || !states || !transitions) return null;
  if (states.length < 2) errors.push(`${path}.states must list at least two states`);
  for (const [index, transition] of transitions.entries()) {
    if (!states.includes(transition.from)) errors.push(`${path}.transitions[${String(index)}].from is not a listed state`);
    if (!states.includes(transition.to)) errors.push(`${path}.transitions[${String(index)}].to is not a listed state`);
  }
  return { column, states, transitions };
}

function readTransition(value: unknown, path: string, errors: string[]) {
  const record = expectRecord(value, path, errors);
  if (!record) return null;
  exactKeys(record, ["from", "to", "trigger", "guard"], path, errors);
  const from = readText(record.from, `${path}.from`, errors);
  const to = readText(record.to, `${path}.to`, errors);
  const trigger = readText(record.trigger, `${path}.trigger`, errors);
  const guard = record.guard === undefined ? undefined : readText(record.guard, `${path}.guard`, errors);
  if (!from || !to || !trigger || guard === null) return null;
  return { from, to, trigger, ...(guard !== undefined ? { guard } : {}) };
}

function readField(value: unknown, path: string, errors: string[]) {
  const record = expectRecord(value, path, errors);
  if (!record) return null;
  exactKeys(record, ["name", "type", "nullable", "unique", "default", "enum", "references", "max_length"], path, errors);
  const name = readId(record.name, `${path}.name`, errors);
  const type = readText(record.type, `${path}.type`, errors);
  const nullable = record.nullable === undefined ? false : readBoolean(record.nullable, `${path}.nullable`, errors);
  const unique = record.unique === undefined ? undefined : readBoolean(record.unique, `${path}.unique`, errors);
  const defaultValue = record.default === undefined ? undefined : readScalarText(record.default, `${path}.default`, errors);
  const enumValues = record.enum === undefined ? undefined : readTextList(record.enum, `${path}.enum`, errors);
  const references = record.references === undefined ? undefined : readReference(record.references, `${path}.references`, errors);
  // A limit that is no count is left out; the check then asks for it.
  const maxLength = Number.isInteger(record.max_length) && (record.max_length as number) > 0 ? (record.max_length as number) : undefined;
  if (!name || !type || nullable === null) return null;
  if (unique === null || defaultValue === null || enumValues === null || references === null) return null;
  if (enumValues !== undefined && enumValues.length === 0) errors.push(`${path}.enum must list at least one value`);
  return {
    name,
    type,
    nullable,
    ...(unique !== undefined ? { unique } : {}),
    ...(defaultValue !== undefined ? { default: defaultValue } : {}),
    ...(enumValues !== undefined ? { enum: enumValues } : {}),
    ...(references !== undefined ? { references } : {}),
    ...(maxLength !== undefined ? { max_length: maxLength } : {}),
  };
}

function readReference(value: unknown, path: string, errors: string[]) {
  const record = expectRecord(value, path, errors);
  if (!record) return null;
  exactKeys(record, ["table", "column", "on_delete"], path, errors);
  const table = readId(record.table, `${path}.table`, errors);
  const column = readId(record.column, `${path}.column`, errors);
  const onDelete = record.on_delete === undefined ? undefined : readText(record.on_delete, `${path}.on_delete`, errors);
  if (!table || !column || onDelete === null) return null;
  return { table, column, ...(onDelete !== undefined ? { on_delete: onDelete } : {}) };
}

/** A default may be written as a string, number or boolean; it is kept as text. */
function readScalarText(value: unknown, path: string, errors: string[]): string | null {
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return readText(value, path, errors);
}

function readRelation(value: unknown, path: string, errors: string[]) {
  const record = expectRecord(value, path, errors);
  if (!record) return null;
  exactKeys(record, ["target", "kind"], path, errors);
  const target = readId(record.target, `${path}.target`, errors);
  const kind = readText(record.kind, `${path}.kind`, errors);
  if (!target || !kind) return null;
  return { target, kind };
}

function readContract(value: unknown, path: string, errors: string[]) {
  const record = expectRecord(value, path, errors);
  if (!record) return null;
  exactKeys(
    record,
    ["id", "producer", "consumers", "schema", "method", "route", "request_type", "response_type", "statuses"],
    path,
    errors,
  );
  const id = readId(record.id, `${path}.id`, errors);
  const producer = readId(record.producer, `${path}.producer`, errors);
  const consumers = readIdList(record.consumers, `${path}.consumers`, errors);
  const schema = readText(record.schema, `${path}.schema`, errors);
  const method =
    record.method === undefined ? undefined : readEnum(record.method, `${path}.method`, ["GET", "POST", "PUT", "PATCH", "DELETE"], errors);
  const route = record.route === undefined ? undefined : readId(record.route, `${path}.route`, errors);
  const requestType = record.request_type === undefined ? undefined : readText(record.request_type, `${path}.request_type`, errors);
  const responseType = record.response_type === undefined ? undefined : readText(record.response_type, `${path}.response_type`, errors);
  const statuses = record.statuses === undefined ? undefined : readArray(record.statuses, `${path}.statuses`, errors, readStatus);
  if (!id || !producer || !consumers || !schema) return null;
  if (method === null || route === null || requestType === null || responseType === null || statuses === null) return null;
  if (consumers.length === 0) errors.push(`${path}.consumers must include at least one feature`);
  return {
    id,
    producer,
    consumers,
    schema,
    ...(method !== undefined ? { method } : {}),
    ...(route !== undefined ? { route } : {}),
    ...(requestType !== undefined ? { request_type: requestType } : {}),
    ...(responseType !== undefined ? { response_type: responseType } : {}),
    ...(statuses !== undefined ? { statuses } : {}),
  };
}

function readStatus(value: unknown, path: string, errors: string[]) {
  const record = expectRecord(value, path, errors);
  if (!record) return null;
  exactKeys(record, ["code", "error_code", "when"], path, errors);
  const code = record.code;
  if (typeof code !== "number" || !Number.isInteger(code) || code < 100 || code > 599) {
    errors.push(`${path}.code must be an HTTP status code`);
    return null;
  }
  const errorCode = record.error_code === undefined ? undefined : readId(record.error_code, `${path}.error_code`, errors);
  const when = readText(record.when, `${path}.when`, errors);
  if (!when || errorCode === null) return null;
  return { code, ...(errorCode !== undefined ? { error_code: errorCode } : {}), when };
}

function readFlow(value: unknown, path: string, errors: string[]) {
  const record = expectRecord(value, path, errors);
  if (!record) return null;
  exactKeys(record, ["id", "title", "steps", "failure_modes"], path, errors);
  const id = readId(record.id, `${path}.id`, errors);
  const title = readText(record.title, `${path}.title`, errors);
  const steps = readArray(record.steps, `${path}.steps`, errors, readFlowStep);
  const failureModes = record.failure_modes === undefined ? [] : readTextList(record.failure_modes, `${path}.failure_modes`, errors);
  if (!id || !title || !steps || !failureModes) return null;
  if (steps.length === 0) errors.push(`${path}.steps must list at least one step`);
  return { id, title, steps, failure_modes: failureModes };
}

function readFlowStep(value: unknown, path: string, errors: string[]) {
  const record = expectRecord(value, path, errors);
  if (!record) return null;
  exactKeys(record, ["actor", "action", "contract", "entity"], path, errors);
  const actor = readText(record.actor, `${path}.actor`, errors);
  const action = readText(record.action, `${path}.action`, errors);
  const contract = record.contract === undefined ? undefined : readId(record.contract, `${path}.contract`, errors);
  const entity = record.entity === undefined ? undefined : readId(record.entity, `${path}.entity`, errors);
  if (!actor || !action || contract === null || entity === null) return null;
  return { actor, action, ...(contract !== undefined ? { contract } : {}), ...(entity !== undefined ? { entity } : {}) };
}

function readRule(value: unknown, path: string, errors: string[]) {
  const record = expectRecord(value, path, errors);
  if (!record) return null;
  exactKeys(record, ["id", "text", "scope_predicate", "check_kind"], path, errors);
  const id = readId(record.id, `${path}.id`, errors);
  const text = readText(record.text, `${path}.text`, errors);
  const scope = readScope(record.scope_predicate, `${path}.scope_predicate`, errors);
  const checkKind = readText(record.check_kind, `${path}.check_kind`, errors);
  if (!id || !text || !scope || !checkKind) return null;
  return { id, text, scope_predicate: scope, check_kind: checkKind };
}

const HAS_DEFAULT = /(?:^|_)(?:PATH|DIR|FILE|PORT|TTL|HOURS|MINUTES|SECONDS|DAYS|MS|TIMEOUT|LIMIT|LEVEL)$/i;
/** Names that point at something only the owner has, whatever they end in. */
const OWNERS_OWN = /KEY|SECRET|TOKEN|PASSWORD|CREDENTIAL|CERT|SERVICE_ACCOUNT|IMPORT|SOURCE|SEED/i;
/** A file or folder may be the owner's alone: it has a default only when it is the app's own storage, or said to. */
const PLACE = /(?:^|_)(?:PATH|DIR|FILE)$/i;
const APP_STORAGE = /(?:^|_)(?:DATABASE|DB|SQLITE|DATA|UPLOADS?|STORAGE|CACHE|LOGS?|TMP|TEMP|BACKUPS?|STATIC|PUBLIC|MEDIA|OUTPUT|EXPORTS?)(?:_|$)/i;

function readEnv(value: unknown, path: string, errors: string[]) {
  const record = expectRecord(value, path, errors);
  if (!record) return null;
  exactKeys(record, ["name", "required", "description"], path, errors);
  const name = readId(record.name, `${path}.name`, errors);
  const required = readBoolean(record.required, `${path}.required`, errors);
  const description = readText(record.description, `${path}.description`, errors);
  if (!name || required === null || !description) return null;
  // The app must start without these: a path, a port or a lifetime has a default, and nobody has to give it.
  if (required && HAS_DEFAULT.test(name) && !OWNERS_OWN.test(name) && (!PLACE.test(name) || APP_STORAGE.test(name) || /\bdefaults? (?:to|is)\b|\bhas a default\b/i.test(description))) {
    return { name, required: false, description: /default/i.test(description) ? description : `${description} (optional: the app has a default)` };
  }
  return { name, required, description };
}

function readRisk(value: unknown, path: string, errors: string[]) {
  const record = expectRecord(value, path, errors);
  if (!record) return null;
  exactKeys(record, ["id", "text", "impact", "mitigation", "owner_feature", "covers"], path, errors);
  const id = readId(record.id, `${path}.id`, errors);
  const text = readText(record.text, `${path}.text`, errors);
  const impact = record.impact === undefined ? undefined : readText(record.impact, `${path}.impact`, errors);
  const mitigation = record.mitigation === undefined ? undefined : readText(record.mitigation, `${path}.mitigation`, errors);
  const owner = record.owner_feature === undefined ? undefined : readId(record.owner_feature, `${path}.owner_feature`, errors);
  if (!id || !text || impact === null || mitigation === null || owner === null) return null;
  return {
    id,
    text,
    ...(impact !== undefined ? { impact } : {}),
    ...(mitigation !== undefined ? { mitigation } : {}),
    ...(owner !== undefined ? { owner_feature: owner } : {}),
    ...(Array.isArray(record.covers) ? { covers: record.covers.filter((one: unknown): one is string => typeof one === "string") } : {}),
  };
}

function readTopology(value: unknown, errors: string[]) {
  const record = expectRecord(value, "topology", errors);
  if (!record) return null;
  exactKeys(record, ["directories", "packages"], "topology", errors);
  const directories = readTextList(record.directories, "topology.directories", errors);
  const packages = readArray(record.packages, "topology.packages", errors, readPackage);
  if (!directories || !packages) return null;
  return { directories, packages };
}

function readPackage(value: unknown, path: string, errors: string[]) {
  const record = expectRecord(value, path, errors);
  if (!record) return null;
  exactKeys(record, ["name", "path", "runtime"], path, errors);
  const name = readId(record.name, `${path}.name`, errors);
  const packagePath = readText(record.path, `${path}.path`, errors);
  const runtime = readText(record.runtime, `${path}.runtime`, errors);
  if (!name || !packagePath || !runtime) return null;
  return { name, path: packagePath, runtime };
}

function readStack(value: unknown, path: string, errors: string[]) {
  const record = expectRecord(value, path, errors);
  if (!record) return null;
  exactKeys(record, ["name", "version", "boundary"], path, errors);
  const name = readText(record.name, `${path}.name`, errors);
  const version = readText(record.version, `${path}.version`, errors);
  const boundary = readText(record.boundary, `${path}.boundary`, errors);
  if (!name || !version || !boundary) return null;
  return { name, version, boundary };
}

function readAuth(value: unknown, errors: string[]) {
  const record = expectRecord(value, "auth", errors);
  if (!record) return null;
  // Nobody signs in: a reason is all there is to say, and no contract.
  if (record.model === "none") {
    const why = [record.reason, record.session].find((value): value is string => typeof value === "string" && value.trim() !== "");
    return { model: "none", tenant: "none", session: why?.trim() ?? "Nobody signs in.", contract_id: "" };
  }
  exactKeys(record, ["model", "tenant", "session", "contract_id"], "auth", errors);
  const model = readText(record.model, "auth.model", errors);
  const tenant = readText(record.tenant, "auth.tenant", errors);
  const session = readText(record.session, "auth.session", errors);
  const contractId = readId(record.contract_id, "auth.contract_id", errors);
  if (!model || !tenant || !session || !contractId) return null;
  return { model, tenant, session, contract_id: contractId };
}

function readFeature(value: unknown, path: string, errors: string[]) {
  const record = expectRecord(value, path, errors);
  if (!record) return null;
  exactKeys(record, ["id", "title", "depends_on", "requirements", "owns"], path, errors);
  const id = readId(record.id, `${path}.id`, errors);
  const title = readText(record.title, `${path}.title`, errors);
  const dependsOn = readIdList(record.depends_on, `${path}.depends_on`, errors);
  const requirements = readIdList(record.requirements, `${path}.requirements`, errors);
  const owns = record.owns === undefined ? [] : readIdList(record.owns, `${path}.owns`, errors);
  if (!id || !title || !dependsOn || !requirements || !owns) return null;
  return { id, title, depends_on: dependsOn, requirements, owns };
}

function readSeam(value: unknown, path: string, errors: string[]) {
  const record = expectRecord(value, path, errors);
  if (!record) return null;
  exactKeys(record, ["id", "from", "to", "contract_id"], path, errors);
  const id = readId(record.id, `${path}.id`, errors);
  const from = readId(record.from, `${path}.from`, errors);
  const to = readId(record.to, `${path}.to`, errors);
  const contractId = readId(record.contract_id, `${path}.contract_id`, errors);
  if (!id || !from || !to || !contractId) return null;
  return { id, from, to, contract_id: contractId };
}

function readDiagram(value: unknown, path: string, errors: string[]) {
  const record = expectRecord(value, path, errors);
  if (!record) return null;
  exactKeys(record, ["id", "kind", "source"], path, errors);
  const id = readId(record.id, `${path}.id`, errors);
  const kind = readEnum(record.kind, `${path}.kind`, ["context", "data_flow", "sequence", "state"], errors);
  const source = readText(record.source, `${path}.source`, errors);
  if (!id || !kind || !source) return null;
  return { id, kind, source };
}

function readAdr(value: unknown, path: string, errors: string[]) {
  const record = expectRecord(value, path, errors);
  if (!record) return null;
  exactKeys(record, ["id", "title", "choice", "justified_by", "other_options", "worse", "rethink_when"], path, errors);
  const id = readId(record.id, `${path}.id`, errors);
  const title = readText(record.title, `${path}.title`, errors);
  const choice = readText(record.choice, `${path}.choice`, errors);
  const justifiedBy = readIdList(record.justified_by, `${path}.justified_by`, errors);
  if (!id || !title || !choice || !justifiedBy) return null;
  if (justifiedBy.length === 0) errors.push(`${path}.justified_by must cite a decision or research fact`);
  // The record never refuses a draft: what cannot be read is left out, and the synthesizer asks for it.
  const said = (item: unknown): string => (typeof item === "string" ? item.trim() : "");
  const options = (Array.isArray(record.other_options) ? record.other_options : []).flatMap((item: unknown) => {
    const one = (item ?? {}) as { option?: unknown; why_not?: unknown };
    return said(one.option) && said(one.why_not) ? [{ option: said(one.option), why_not: said(one.why_not) }] : [];
  });
  return {
    id,
    title,
    choice,
    justified_by: justifiedBy,
    ...(options.length > 0 ? { other_options: options } : {}),
    ...(said(record.worse) ? { worse: said(record.worse) } : {}),
    ...(said(record.rethink_when) ? { rethink_when: said(record.rethink_when) } : {}),
  };
}

function readEvent(value: unknown, path: string, errors: string[]) {
  const record = expectRecord(value, path, errors);
  if (!record) return null;
  exactKeys(record, ["id", "name", "owner"], path, errors);
  const id = readId(record.id, `${path}.id`, errors);
  const name = readId(record.name, `${path}.name`, errors);
  const owner = readId(record.owner, `${path}.owner`, errors);
  if (!id || !name || !owner) return null;
  return { id, name, owner };
}

function readRoute(value: unknown, path: string, errors: string[]) {
  const record = expectRecord(value, path, errors);
  if (!record) return null;
  exactKeys(record, ["kind", "value", "owner"], path, errors);
  const kind = readEnum(record.kind, `${path}.kind`, ["http_route", "page_route"], errors);
  const routeValue = readText(record.value, `${path}.value`, errors);
  const owner = readId(record.owner, `${path}.owner`, errors);
  if (!kind || !routeValue || !owner) return null;
  return { kind, value: routeValue, owner };
}

function readScope(value: unknown, path: string, errors: string[]) {
  const record = expectRecord(value, path, errors);
  if (!record) return null;
  exactKeys(record, ["any", "all"], path, errors);
  const any = record.any === undefined ? [] : readTagList(record.any, `${path}.any`, errors);
  const all = record.all === undefined ? [] : readTagList(record.all, `${path}.all`, errors);
  if (!any || !all) return null;
  if (any.length + all.length === 0) errors.push(`${path} must list at least one tag in any or all`);
  return { any, all };
}

function readArray<T>(
  value: unknown,
  path: string,
  errors: string[],
  readItem: (item: unknown, itemPath: string, errors: string[]) => T | null,
): T[] | null {
  if (!Array.isArray(value)) {
    errors.push(`${path} must be an array`);
    return null;
  }
  const items: T[] = [];
  value.forEach((item, index) => {
    const parsed = readItem(item, `${path}[${index}]`, errors);
    if (parsed) items.push(parsed);
  });
  return items;
}

function readIdList(value: unknown, path: string, errors: string[]): string[] | null {
  if (!Array.isArray(value)) {
    errors.push(`${path} must be an array`);
    return null;
  }
  const ids: string[] = [];
  value.forEach((item, index) => {
    const id = readId(item, `${path}[${index}]`, errors);
    if (id) ids.push(id);
  });
  return ids;
}

function readTextList(value: unknown, path: string, errors: string[]): string[] | null {
  if (!Array.isArray(value)) {
    errors.push(`${path} must be an array`);
    return null;
  }
  const texts: string[] = [];
  value.forEach((item, index) => {
    const text = readText(item, `${path}[${index}]`, errors);
    if (text) texts.push(text);
  });
  return texts;
}

function readTagList(value: unknown, path: string, errors: string[]): string[] | null {
  const tags = readTextList(value, path, errors);
  if (!tags) return null;
  tags.forEach((tag, index) => {
    if (!TOUCHES.has(tag)) errors.push(`${path}[${index}] is not a touches tag`);
  });
  return tags;
}

function readId(value: unknown, path: string, errors: string[]): string | null {
  const text = readText(value, path, errors);
  if (!text) return null;
  if (/\s/.test(text)) {
    errors.push(`${path} must not contain whitespace`);
    return null;
  }
  return text;
}

function readText(value: unknown, path: string, errors: string[]): string | null {
  if (typeof value !== "string" || value.trim().length === 0) {
    errors.push(`${path} must be non-blank text`);
    return null;
  }
  return value.trim();
}

function readBoolean(value: unknown, path: string, errors: string[]): boolean | null {
  if (typeof value !== "boolean") {
    errors.push(`${path} must be a boolean`);
    return null;
  }
  return value;
}

function readEnum<T extends string>(value: unknown, path: string, allowed: readonly T[], errors: string[]): T | null {
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    errors.push(`${path} must be one of ${allowed.join(", ")}`);
    return null;
  }
  return value as T;
}

function expectRecord(value: unknown, path: string, errors: string[]): Record<string, unknown> | null {
  if (!isRecord(value)) {
    errors.push(`${path} must be an object`);
    return null;
  }
  return value;
}

function exactKeys(value: Record<string, unknown>, allowed: readonly string[], path: string, errors: string[]): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) errors.push(`${path}.${key} is not allowed`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function collectStrings(value: unknown, chunks: string[]): void {
  if (typeof value === "string") {
    chunks.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, chunks);
    return;
  }
  if (isRecord(value)) {
    for (const inner of Object.values(value)) collectStrings(inner, chunks);
  }
}
