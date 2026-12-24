import { FeaturePlanError } from "./errors.js";
import { MAX_LEAF_FILES, MIN_LEAF_FILES, type EndpointInput, type PlannedTask } from "./types.js";

export function normalizePath(value: string): string {
  return value.replaceAll("\\", "/").replace(/^\.\//, "").toLowerCase();
}

export function assertTaskBounds(task: PlannedTask): void {
  if (task.files.length < MIN_LEAF_FILES || task.files.length > MAX_LEAF_FILES) {
    throw new FeaturePlanError(
      "oversized_task",
      `Task ${task.id} touches ${task.files.length} files, which is outside the ${MIN_LEAF_FILES}-${MAX_LEAF_FILES} file bound`,
      { taskId: task.id, fileCount: task.files.length, files: task.files },
    );
  }
  if (task.writeScope.length === 0) {
    throw new FeaturePlanError("oversized_task", `Task ${task.id} has an empty write scope`, { taskId: task.id });
  }
  for (const pattern of task.writeScope) {
    if (normalizePath(pattern).includes("**")) {
      throw new FeaturePlanError(
        "oversized_task",
        `Task ${task.id} declares unbounded write scope ${pattern}; slice the task so each leaf owns 1-5 concrete files`,
        { taskId: task.id, pattern },
      );
    }
  }
  for (const file of task.files) {
    const matched = task.writeScope.some((pattern) => globMatches(pattern, file));
    if (!matched) {
      throw new FeaturePlanError(
        "oversized_task",
        `Task ${task.id} file ${file} is outside its write scope`,
        { taskId: task.id, file },
      );
    }
  }
}

export function assertDisjointWriteScopes(tasks: readonly PlannedTask[]): void {
  for (let left = 0; left < tasks.length; left += 1) {
    for (let right = left + 1; right < tasks.length; right += 1) {
      const a = tasks[left];
      const b = tasks[right];
      if (!a || !b) continue;
      if (scopesOverlap(a, b)) {
        throw new FeaturePlanError(
          "write_scope_overlap",
          `Tasks ${a.id} and ${b.id} have overlapping write scopes`,
          { left: a.id, right: b.id, leftScope: a.writeScope, rightScope: b.writeScope },
        );
      }
    }
  }
}

export function scopesOverlap(left: PlannedTask, right: PlannedTask): boolean {
  const leftFiles = left.files.map(normalizePath);
  const rightFiles = right.files.map(normalizePath);
  for (const file of leftFiles) {
    if (rightFiles.includes(file)) return true;
  }
  for (const pattern of left.writeScope) {
    if (rightFiles.some((file) => globMatches(pattern, file))) return true;
    for (const other of right.writeScope) {
      if (normalizePath(pattern) === normalizePath(other)) return true;
      if (globMatches(pattern, sample(other)) || globMatches(other, sample(pattern))) return true;
    }
  }
  for (const pattern of right.writeScope) {
    if (leftFiles.some((file) => globMatches(pattern, file))) return true;
  }
  return false;
}

export function globMatches(pattern: string, file: string): boolean {
  const expression = globToRegExp(pattern);
  return expression.test(normalizePath(file));
}

function sample(pattern: string): string {
  return normalizePath(pattern).replaceAll("**", "sample").replaceAll("*", "sample");
}

function globToRegExp(pattern: string): RegExp {
  const normalized = normalizePath(pattern);
  let source = "";
  for (let index = 0; index < normalized.length; index += 1) {
    const char = normalized[index];
    const next = normalized[index + 1];
    if (char === "*" && next === "*") {
      source += ".*";
      index += 1;
      if (normalized[index + 1] === "/") index += 1;
      continue;
    }
    if (char === "*") {
      source += "[^/]*";
      continue;
    }
    if (char && ".+?^${}()|[]\\".includes(char)) {
      source += `\\${char}`;
      continue;
    }
    source += char ?? "";
  }
  return new RegExp(`^${source}$`, "i");
}

/** A feature task may not write schema or migration files; Phase 0 owns them. */
export function assertNoPhase0OwnedWrites(task: PlannedTask): void {
  for (const file of task.files) {
    if (PHASE0_OWNED_GLOBS.some((pattern) => globMatches(pattern, file))) {
      throw new FeaturePlanError(
        "phase0_owned_file",
        `Task ${task.id} writes ${file}; only Phase 0 writes db/ schema and migrations. Remove it from this task and read db/schema.sql instead.`,
        { taskId: task.id, file },
      );
    }
  }
}

/** `src/features/deck` gives `deck`. */
export function featureSlugFromRoot(featureRoot: string): string {
  const parts = normalizePath(featureRoot).split("/").filter((part) => part.length > 0);
  return parts[parts.length - 1] ?? "feature";
}

/**
 * Every file a task writes lives under the feature's one root, or under `tests/<slug>/`.
 * The message names the offending file and the allowed roots so the repair patch can fix it.
 */
/** Next.js (WP15): feature tasks may also write their own pages and API routes under the App Router. */
export const NEXT_APP_FILE_GLOBS = ["src/app/**/page.tsx", "src/app/api/**/route.ts"] as const;

/** Only Phase 0 writes the database schema and migrations (WP15 item 3). */
export const PHASE0_OWNED_GLOBS = ["db/**"] as const;

export function assertWithinFeatureRoot(
  task: PlannedTask,
  featureRoot: string,
  extraAllowed: readonly string[] = [],
): void {
  const root = normalizePath(featureRoot).replace(/\/+$/, "");
  const tests = `tests/${featureSlugFromRoot(root)}`;
  const outside = task.files.filter((file) => {
    const normalized = normalizePath(file);
    if (normalized.startsWith(`${root}/`) || normalized.startsWith(`${tests}/`)) return false;
    return !extraAllowed.some((pattern) => globMatches(pattern, normalized));
  });
  if (outside.length === 0) return;
  throw new FeaturePlanError(
    "file_outside_feature_root",
    `Task ${task.id} writes ${outside.join(", ")}, which is outside ${featureRoot}/ and ${tests}/; move it under ${featureRoot}/`,
    { taskId: task.id, file: outside[0], featureRoot },
  );
}

/** Turns `/api/orders/:id` and `/api/orders/{id}` into segments where `:` marks a parameter. */
function routeSegments(route: string): string[] {
  const path = route.split(/[?#]/)[0] ?? "";
  return path
    .split("/")
    .filter((part) => part.length > 0)
    .map((part) => (part.startsWith(":") || (part.startsWith("{") && part.endsWith("}")) ? ":" : part.toLowerCase()));
}

/** True when `actual` (a concrete or templated path) is the endpoint described by `pattern`. */
export function routeMatches(pattern: string, actual: string): boolean {
  const left = routeSegments(pattern);
  const right = routeSegments(actual);
  // `/api/private/*` covers everything under that path.
  if (left.at(-1) === "*") left.pop();
  else if (left.length !== right.length) return false;
  if (right.length < left.length || (pattern.endsWith("*") && right.length === left.length)) return false;
  return left.every((part, index) => part === ":" || right[index] === ":" || part === right[index]);
}

const ROUTE_IN_TEXT = /(?<![\w./-])(\/(?:[A-Za-z0-9_:{}-]+(?:\/[A-Za-z0-9_:{}.-]+)*)?)(?=[\s"'`)?#,;]|$)/g;

/** Routes a check calls. File paths (a dot in the last segment, or a source extension) are not routes. */
export function routesInText(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(ROUTE_IN_TEXT)) {
    const route = match[1] ?? "";
    if (route === "/" || /\.[A-Za-z0-9]{1,5}$/.test(route)) continue;
    if (/^\/(?:src|tests|node_modules|packages|apps)(?:\/|$)/.test(route)) continue;
    found.push(route);
  }
  return found;
}

export function describeEndpoints(endpoints: readonly EndpointInput[]): string {
  return endpoints.length === 0
    ? "none"
    : endpoints.map((endpoint) => `${endpoint.method === undefined ? "" : `${endpoint.method} `}${endpoint.route}`).join(", ");
}
