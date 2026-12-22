import { z } from "zod";

export const ACTIVITY_STAGES = [
  "discovery",
  "spec",
  "research",
  "architecture",
  "planning",
  "coding",
  "checking",
  "merging",
  "audit",
  "setup",
  "system",
] as const;
export const ACTIVITY_KINDS = ["step", "model", "file", "task", "check", "merge", "permission", "problem"] as const;
export const ACTIVITY_STATUSES = ["started", "done", "failed", "rejected", "waiting", "info"] as const;

/** One line of what happened, already in plain words. */
export const ActivityItemSchema = z.object({
  id: z.number().int().positive(),
  at: z.number(),
  stage: z.enum(ACTIVITY_STAGES),
  kind: z.enum(ACTIVITY_KINDS),
  status: z.enum(ACTIVITY_STATUSES),
  text: z.string(),
  reason: z.string().optional(),
  taskId: z.string().optional(),
  attempt: z.number().int().optional(),
  step: z.object({ index: z.number().int(), total: z.number().int() }).optional(),
  path: z.string().optional(),
  model: z.string().optional(),
  durationMs: z.number().optional(),
  costMicroUsd: z.number().optional(),
  /** Longer text behind "details". */
  detail: z.string().optional(),
  /** A saved output (a check's), read in parts with `task.log`. */
  artifactId: z.string().optional(),
  /** An event with no sentence yet: kept, but not listed. */
  hidden: z.boolean().optional(),
});
export type ActivityItem = z.infer<typeof ActivityItemSchema>;
export type ActivityDraft = Omit<ActivityItem, "id" | "at">;

/** Live event carrying one new item. Broadcast only; the history is read with `activity.since`. */
export const ACTIVITY_ITEM_EVENT = "activity.item";
