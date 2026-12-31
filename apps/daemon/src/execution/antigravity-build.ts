/**
 * Antigravity as a coding worker (`cli-antigravity-policy.ts`): one `agy` gets the whole task and edits the files
 * itself. A rejection goes back into the same conversation, and a refusal by Google ends its use for the build.
 */
import { isCliOptedIn } from "../connections/connections-hub-rpc.js";
import { clearAntigravityRefusal } from "../connections/cli-antigravity-policy.js";
import { resolveEffectiveRouteForRole } from "../connections/routing-settings.js";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";
import type { BuildCoordinator } from "./build-coordinator.js";

interface BuildState {
  /** Why Antigravity is not used again in this build. */
  refused: string | null;
  /** Ends every `agy` still running. */
  readonly abort: AbortController;
}

const builds = new WeakMap<BuildCoordinator, BuildState>();

export function antigravityBuild(self: BuildCoordinator): BuildState {
  let state = builds.get(self);
  if (!state) builds.set(self, (state = { refused: null, abort: new AbortController() }));
  return state;
}

/** A new run may try it again. */
export function resetAntigravityBuild(self: BuildCoordinator): void {
  builds.delete(self);
  clearAntigravityRefusal();
}

export function refuseAntigravity(self: BuildCoordinator, reason: string): void {
  const state = antigravityBuild(self);
  state.refused ??= reason;
  state.abort.abort();
}

/** Whether the owner selected Antigravity for Workers and turned it on. */
export function antigravityChosenForWorkers(self: BuildCoordinator): boolean {
  const broker = self.opts.getBroker();
  const route = broker ? resolveEffectiveRouteForRole(broker, "worker") : null;
  return broker !== null && route?.kind === "cli" && route.id === "antigravity" && isCliOptedIn({ broker }, "antigravity");
}

export interface AntigravityConversation {
  readonly id: string;
  readonly model: string;
}

const metaKey = (taskId: string): string => `antigravity_conversation:${taskId}`;

export function readAntigravityConversation(runtime: ActiveProjectRuntime, taskId: string): AntigravityConversation | null {
  try {
    const saved = JSON.parse(runtime.stateDb.getMeta(metaKey(taskId)) ?? "null") as AntigravityConversation | null;
    return saved?.id ? saved : null;
  } catch {
    return null;
  }
}

export function saveAntigravityConversation(runtime: ActiveProjectRuntime, taskId: string, conversation: AntigravityConversation | null): void {
  runtime.stateDb.setMeta(metaKey(taskId), JSON.stringify(conversation));
}

/** What the next message of a conversation says: only what the conversation does not have yet. */
export function antigravityFollowUp(feedback: string | undefined, carried: readonly string[] | undefined): string {
  const files = carried?.length
    ? `Your files from the last attempt are in the folder: ${carried.join(", ")}. Fix them.`
    : "The folder has been reset to the starting point, so write the complete change again.";
  const why = feedback ? `EF's checks rejected your work:\n${feedback.slice(0, 3_000)}` : "The work was interrupted before it was finished.";
  return `${why}\n${files}`;
}
