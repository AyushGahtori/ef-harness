/** Default RAM kept free for the OS, the daemon and the editor. Agents are queued rather than spawned past it. */
export const DEFAULT_RESERVE_RAM_MB = 4096;
/** Planning estimate for one coding agent (an OpenCode session plus its command), used to size the cap. */
export const DEFAULT_RAM_PER_AGENT_MB = 1024;

export interface AgentCapacityInput {
  /** Free physical RAM right now, in MB. */
  readonly freeRamMb: number;
  readonly reserveRamMb?: number;
  readonly perAgentRamMb?: number;
  /** Optional hard ceiling, for example the configured maximum parallel agents. */
  readonly maxAgents?: number;
}

/**
 * How many coding agents may run at once. Free RAM above the reserve, divided by the per-agent estimate, capped by
 * `maxAgents`. Always at least one, so a low-memory host still builds, one agent at a time. Callers queue the rest.
 */
export function agentSlotsFor(input: AgentCapacityInput): number {
  const reserve = input.reserveRamMb ?? DEFAULT_RESERVE_RAM_MB;
  const perAgent = input.perAgentRamMb ?? DEFAULT_RAM_PER_AGENT_MB;
  const fromRam = Math.floor((input.freeRamMb - reserve) / perAgent);
  const ceiling = input.maxAgents ?? Number.POSITIVE_INFINITY;
  return Math.max(1, Math.min(ceiling, fromRam));
}
