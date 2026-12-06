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

/**
 * Roles that read the same project conversation (discovery, its reviewer, the planner's chat). They
 * share one lineage key, so a provider that routes by key keeps them on one machine and they find
 * the project's T0 and T1 prefix already cached by each other.
 */
const CONVERSATION_ROLES: ReadonlySet<RoleName> = new Set(["discoveryPrimary", "discoveryStrongerReviewer", "planner"]);

/** The key every conversation role of one project shares. */
export function conversationLineageKey(projectId: string): string {
  return `${projectId}:conversation`;
}

/** The key the parallel workers of one wave share (OpenCode's rule: children share the parent's key). */
export function waveLineageKey(projectId: string, waveId: string): string {
  return `${projectId}:wave:${waveId}`;
}

/**
 * The default cache key for a call that has no session of its own: conversation roles share one key
 * per project, every other role keeps its own. Session calls pass `<projectId>:<root session id>`.
 */
export function defaultLineageKey(projectId: string, role: RoleName): string {
  return CONVERSATION_ROLES.has(role) ? conversationLineageKey(projectId) : `${projectId}:${role}`;
}

/**
 * How long this provider keeps a cached prefix, in milliseconds. A call made after that long finds
 * a cold cache, which is the moment a snapshot baseline can move forward for free. DeepSeek does not
 * publish a lifetime (hours to days); an hour is the cautious reading.
 */
export function cacheLifetimeMs(provider: string, policy: CachePolicy): number {
  if (policy.ttl === "24h") return 24 * 60 * 60_000;
  if (policy.ttl === "1h") return 60 * 60_000;
  if (provider === "deepseek") return 60 * 60_000;
  return 5 * 60_000;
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
