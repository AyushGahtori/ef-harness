import { z } from "zod";

/** Snapshot section `sections.work`: what harnessd is running for this project right now. */
export const WorkSnapshotSectionSchema = z
  .object({
    planning: z.boolean(),
    building: z.boolean(),
    /** How the last build of this harnessd run ended; null when there was none. */
    lastBuild: z.enum(["completed", "paused", "stopped", "failed"]).nullable(),
    /** Set while the last message asking for a change of a built app failed; absent otherwise. */
    lastChange: z.literal("failed").optional(),
    /** What may be said about the last finished build; absent when none is recorded. */
    app: z.enum(["ready", "untried", "issues"]).optional(),
  })
  .strict();
export type WorkSnapshotSection = z.infer<typeof WorkSnapshotSectionSchema>;
