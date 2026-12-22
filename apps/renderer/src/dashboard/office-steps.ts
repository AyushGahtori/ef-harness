// The Office floor, built only from the saved activity history. Nothing here is guessed: no history, no steps.
import type { ActivityItem } from "@ef-harness/shared-contracts";
import { shortName, withTaskNames } from "./feed.js";
import type { OfficeRoomId } from "./types.js";

export interface OfficeStep {
  readonly id: number;
  readonly at: number;
  /** One avatar per task while building, otherwise one per stage. */
  readonly agentId: string;
  readonly agentName: string;
  readonly room: OfficeRoomId;
  readonly action: string;
  readonly stage: ActivityItem["stage"];
  readonly status: ActivityItem["status"];
  readonly model: string | null;
  readonly durationMs: number | null;
  readonly target: string | null;
}

const PLACE: Readonly<Record<ActivityItem["stage"], { room: OfficeRoomId; name: string }>> = {
  discovery: { room: "discovery", name: "Questions" },
  spec: { room: "research", name: "Specification" },
  research: { room: "research", name: "Research" },
  architecture: { room: "architecture", name: "Architecture" },
  planning: { room: "planning", name: "Planning" },
  coding: { room: "engineering", name: "Builder" },
  checking: { room: "qa", name: "Checker" },
  merging: { room: "integration", name: "Merger" },
  audit: { room: "qa", name: "Code review" },
  setup: { room: "engineering", name: "Setup" },
  system: { room: "break", name: "System" },
};

export function officeSteps(items: readonly ActivityItem[], names: ReadonlyMap<string, string> = new Map()): readonly OfficeStep[] {
  return items
    .filter((item) => !item.hidden && item.stage !== "system")
    .map((item) => {
      const place = PLACE[item.stage];
      const waiting = item.status === "waiting" || item.kind === "permission";
      const title = item.taskId ? names.get(item.taskId) : undefined;
      const taskName = title ? shortName(title) : null;
      return {
        id: item.id,
        at: item.at,
        agentId: item.taskId ? `task:${item.taskId}` : `stage:${item.stage}`,
        agentName: item.taskId ? (taskName ?? `Task ${item.taskId}`) : place.name,
        room: waiting ? "waiting" : place.room,
        action: withTaskNames(item.text, names),
        stage: item.stage,
        status: item.status,
        model: item.model ?? null,
        durationMs: item.durationMs ?? null,
        target: item.path ?? taskName ?? item.taskId ?? null,
      };
    });
}

/** Where each avatar is at this point of the history: its newest step. */
export function agentsAt(steps: readonly OfficeStep[], cursor: number): readonly OfficeStep[] {
  const newest = new Map<string, OfficeStep>();
  for (const step of steps.slice(0, cursor + 1)) newest.set(step.agentId, step);
  return [...newest.values()];
}
