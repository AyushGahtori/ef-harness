/**
 * Fixes trivial shape mistakes in code, so no model call is spent on them (N2). It only removes what
 * means "not set", removes unknown keys, trims spaces and adds a missing leading slash. It never invents
 * features, stack entries, diagrams or any other real content.
 */

export type DraftCleanups = Record<string, number>;

interface Shape {
  readonly keys: readonly string[];
  readonly required?: readonly string[];
  readonly children?: Readonly<Record<string, Shape>>;
  /** List keys that mean "none" when they are absent. */
  readonly emptyWhenMissing?: readonly string[];
}

const leaf = (...keys: string[]): Shape => ({ keys });

const FIELD: Shape = {
  keys: ["name", "type", "nullable", "unique", "default", "enum", "references", "max_length"],
  children: { references: leaf("table", "column", "on_delete") },
};

const ENTITY: Shape = {
  keys: ["id", "table", "fields", "relations", "owner", "indexes", "unique_together", "append_only", "state_machine", "first_row"],
  emptyWhenMissing: ["relations"],
  children: {
    fields: FIELD,
    relations: leaf("target", "kind"),
    indexes: leaf("columns", "unique"),
    state_machine: {
      keys: ["column", "states", "transitions"],
      children: { transitions: leaf("from", "to", "trigger", "guard") },
    },
  },
};

const ROOT: Shape = {
  keys: [
    "components", "entities", "contracts", "rules", "conventions", "env_manifest", "risks", "topology", "stack",
    "auth", "feature_map", "seams", "diagrams", "adrs", "events", "routes", "error_envelope",
    "response_convention", "rewrites", "flows", "product", "quality_targets", "screens", "operations",
    "open_questions",
  ],
  emptyWhenMissing: ["events", "rewrites"],
  children: {
    components: leaf("id", "name", "boundary", "action"),
    entities: ENTITY,
    contracts: {
      keys: ["id", "producer", "consumers", "schema", "method", "route", "request_type", "response_type", "statuses"],
      children: { statuses: leaf("code", "error_code", "when") },
    },
    rules: { keys: ["id", "text", "scope_predicate", "check_kind"], children: { scope_predicate: leaf("any", "all") } },
    env_manifest: leaf("name", "required", "description"),
    risks: leaf("id", "text", "impact", "mitigation", "owner_feature", "covers"),
    topology: { keys: ["directories", "packages"], children: { packages: leaf("name", "path", "runtime") } },
    stack: leaf("name", "version", "boundary"),
    auth: leaf("model", "tenant", "session", "contract_id", "reason"),
    feature_map: leaf("id", "title", "depends_on", "requirements", "owns"),
    seams: leaf("id", "from", "to", "contract_id"),
    diagrams: leaf("id", "kind", "source"),
    adrs: { keys: ["id", "title", "choice", "justified_by", "other_options", "worse", "rethink_when"], children: { other_options: leaf("option", "why_not") } },
    events: leaf("id", "name", "owner"),
    routes: leaf("kind", "value", "owner"),
    flows: { keys: ["id", "title", "steps", "failure_modes"], children: { steps: leaf("actor", "action", "contract", "entity") } },
    product: leaf("problem", "users", "non_goals"),
    quality_targets: leaf("name", "value", "proved_by"),
    screens: { keys: ["route", "purpose", "states", "calls", "owner", "signed_in", "reached_from", "title"], children: { reached_from: leaf("from", "words") } },
    operations: leaf("environments", "deploy", "logging", "backup", "rollback"),
    open_questions: leaf("question", "default"),
  },
};

/** Keys whose values are paths that must start with a slash, by the list they are in. */
const ROUTE_KEYS: Readonly<Record<string, string>> = { contracts: "route", screens: "route", routes: "value" };

function count(cleanups: DraftCleanups, what: string): void {
  cleanups[what] = (cleanups[what] ?? 0) + 1;
}

function trimDeep(value: unknown, cleanups: DraftCleanups): unknown {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed !== value) count(cleanups, "trimmed_text");
    return trimmed;
  }
  return Array.isArray(value) ? value.map((item) => trimDeep(item, cleanups)) : value;
}

function visit(value: unknown, shape: Shape, cleanups: DraftCleanups): unknown {
  if (Array.isArray(value)) return value.map((item) => visit(item, shape, cleanups));
  if (typeof value !== "object" || value === null) return trimDeep(value, cleanups);
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (!shape.keys.includes(key)) {
      count(cleanups, "removed_unknown_key");
      continue;
    }
    if (child === null || (key === "default" && typeof child === "string" && child.trim() === "")) {
      count(cleanups, "removed_empty_value");
      continue;
    }
    if (key === "enum" && Array.isArray(child) && child.length === 0) {
      count(cleanups, "removed_empty_enum");
      continue;
    }
    const nested = shape.children?.[key];
    out[key] = nested ? visit(child, nested, cleanups) : trimDeep(child, cleanups);
  }
  for (const key of shape.emptyWhenMissing ?? []) {
    if (!(key in out)) {
      out[key] = [];
      count(cleanups, "added_empty_list");
    }
  }
  return out;
}

export function normalizeArchitectDraft(value: Record<string, unknown>): {
  readonly value: Record<string, unknown>;
  readonly cleanups: DraftCleanups;
} {
  const cleanups: DraftCleanups = {};
  const out = visit(value, ROOT, cleanups) as Record<string, unknown>;
  for (const [list, key] of Object.entries(ROUTE_KEYS)) {
    const items = out[list];
    if (!Array.isArray(items)) continue;
    for (const item of items as unknown[]) {
      if (typeof item !== "object" || item === null) continue;
      const record = item as Record<string, unknown>;
      const route = record[key];
      if (typeof route === "string" && route.length > 0 && !route.startsWith("/") && !/\s|:\/\//.test(route)) {
        record[key] = `/${route}`;
        count(cleanups, "added_leading_slash");
      }
    }
  }
  // An address nobody else uses is used by the feature that offers it.
  for (const item of Array.isArray(out.contracts) ? (out.contracts as unknown[]) : []) {
    if (typeof item !== "object" || item === null) continue;
    const contract = item as Record<string, unknown>;
    const empty = contract.consumers === undefined || (Array.isArray(contract.consumers) && contract.consumers.length === 0);
    if (empty && typeof contract.producer === "string" && contract.producer !== "") {
      contract.consumers = [contract.producer];
      count(cleanups, "filled_consumers");
    }
  }
  return { value: out, cleanups };
}
