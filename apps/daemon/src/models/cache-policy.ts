import type { CachePolicy } from "@ef-harness/worker-loop";

/** Gateway roles, repeated here as a union so this module does not import the gateway. */
type RoleName = string;

/**
 * Roles whose calls are separated by a person thinking (discovery questions, the planner's steering
 * chat). Their next call can come minutes later, so they ask for the long cache lifetime.
 */
const THINKING_TIME_ROLES: ReadonlySet<RoleName> = new Set(["discoveryPrimary", "discoveryStrongerReviewer", "planner"]);

/** Roles that plan and write the plan pack: back-to-back calls over one large shared prefix. */
const PLANNING_ROLES: ReadonlySet<RoleName> = new Set(["architect", "featurePlanner", "taskAuthor", "narrativeWriter"]);

/** The default cache key: every call a role makes inside one project shares it. */
export function defaultLineageKey(projectId: string, role: RoleName): string {
  return `${projectId}:${role}`;
}

/**
 * The cache policy for one gateway call.
 *
 * - Anthropic: breakpoints are always on. Roles that wait on a person ask for the 1-hour lifetime
 *   (it costs twice the base input price to write, so it is not used for tight loops). Everything
 *   else keeps the 5-minute default.
 * - OpenAI: a lineage key routes related calls to one cache, and discovery and planning ask for 24h
 *   retention (OpenAI charges nothing extra for it).
 * - DeepSeek and everything else: nothing goes in the body. The cache is automatic and only needs
 *   a stable prefix.
 */
export function cachePolicyFor(input: {
  readonly provider: string;
  readonly role: RoleName;
  readonly projectId: string;
  readonly lineageKey?: string;
}): CachePolicy {
  const lineageKey = input.lineageKey ?? defaultLineageKey(input.projectId, input.role);
  if (input.provider === "anthropic") {
    return THINKING_TIME_ROLES.has(input.role) ? { mode: "auto", ttl: "1h", lineageKey } : { mode: "auto", lineageKey };
  }
  if (input.provider === "openai") {
    return THINKING_TIME_ROLES.has(input.role) || PLANNING_ROLES.has(input.role)
      ? { mode: "auto", ttl: "24h", lineageKey }
      : { mode: "auto", lineageKey };
  }
  return { mode: "auto", lineageKey };
}
