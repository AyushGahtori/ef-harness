import { z } from "zod";

/**
 * The board document (`sections.board` and `board.snapshot`), built by harnessd and read by every board screen.
 * A value harnessd does not know is null; screens show "—" for it, never a made-up number.
 */
const text = z.string();
const count = z.number().int().nonnegative();
const unknownable = count.nullable();

export const BoardRowSchema = z.object({
  task: text,
  feature: text,
  state: text,
  level: text,
  title: text,
  holder_attempt: text.nullable(),
  holds: z.array(z.object({ reason: text, source: text, summary: text })),
  open_inbox_item: text.nullable(),
  inbox_need: text.nullable(),
  inbox_subject: text.nullable().optional(),
  inbox_blocked_tasks: z.array(text),
  blocked_by: z.array(z.object({ task: text, title: text })),
  /** Attempt number of the newest attempt, from 1; null before the first. */
  attempt: unknownable.optional(),
  model: text.nullable().optional(),
  spend_micro_usd: unknownable.optional(),
});

export const BoardCapacitySchema = z.object({
  thinkingUsed: count,
  thinkingCapacity: unknownable,
  runSlotsUsed: count,
  runSlotsCapacity: unknownable,
  verifierRunSlots: count,
  workerRunSlots: count,
  runSlotQueueDepth: count,
  mergeQueueIdle: z.boolean(),
  mergeQueueDetail: text,
});

export const BoardDocumentSchema = z.object({
  revision: z.number(),
  tasks: z.array(BoardRowSchema),
  capacity: BoardCapacitySchema,
});
export type BoardDocument = z.infer<typeof BoardDocumentSchema>;
