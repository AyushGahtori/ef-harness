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
  })
  .strict();
export type WorkSnapshotSection = z.infer<typeof WorkSnapshotSectionSchema>;
