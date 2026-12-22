import { GovernorSectionSchema, NeedsSectionSchema, type NeedsSection } from "@ef-harness/shared-contracts/packets/needs.js";

import type { InboxItem, PressureSnapshot, RuntimeSnapshotSection, WorkerView } from "./types.js";

/** `undefined` keeps what the screen has; `null` means harnessd cleared it. */
export function parseNeeds(value: unknown): NeedsSection | null | undefined {
  if (value === null) return null;
  const parsed = NeedsSectionSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/** One "waiting for you" line per permission request and per open question. */
export function needsItems(needs: NeedsSection | null): InboxItem[] {
  if (!needs) return [];
  return [
    ...needs.permissions.map((card) => ({
      id: `permission:${card.requestId}`,
      bucket: "needs-you" as const,
      title: `Allow ${card.tool} for task ${card.taskId}?`,
      unread: true,
    })),
    ...needs.questions.map((item) => ({
      id: item.id,
      bucket: "needs-you" as const,
      title: item.question,
      unread: true,
    })),
  ];
}

/** No reading means no claim: outside a build the load is unknown, never green. */
export const NO_LOAD_READING: PressureSnapshot = { level: "UNKNOWN", driver: "Idle" };

export function governorView(value: unknown): PressureSnapshot | undefined {
  const parsed = GovernorSectionSchema.safeParse(value);
  if (!parsed.success) return undefined;
  const { level, executionCap } = parsed.data;
  if (level === null) return NO_LOAD_READING;
  return { level, driver: executionCap === null ? "" : `${String(executionCap)} tasks at once` };
}

/** The workers on screen are the coding sessions harnessd says are running. */
export function workersFrom(runtime: RuntimeSnapshotSection | null, seq: number): WorkerView[] {
  return (runtime?.activeSessions ?? []).map((session) => ({
    id: session.attemptId,
    status: session.status,
    detail: session.taskId,
    updatedSeq: seq,
  }));
}

export function parseRevisions(value: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (typeof value !== "object" || value === null) return out;
  for (const [section, rev] of Object.entries(value)) if (typeof rev === "number") out[section] = rev;
  return out;
}
