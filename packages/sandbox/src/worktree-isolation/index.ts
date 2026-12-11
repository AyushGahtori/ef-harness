export { describeIsolation } from "./policy.js";
export type { HardeningTier, IsolationDescription, IsolationGuard } from "./policy.js";
export { WorktreeIsolationSelector, isSealedWithGuard } from "./selector.js";
export type { IsolationResolver, WorktreeIsolationOptions } from "./selector.js";
export { agentSlotsFor, DEFAULT_RAM_PER_AGENT_MB, DEFAULT_RESERVE_RAM_MB } from "./agent-capacity.js";
export type { AgentCapacityInput } from "./agent-capacity.js";
