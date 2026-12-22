import { z } from "zod";

/** Snapshot section `sections.work`: what harnessd is running for this project right now. */
export const WorkSnapshotSectionSchema = z
  .object({
    planning: z.boolean(),
    building: z.boolean(),
    /** How the last build of this harnessd run ended; null when there was none. */
    lastBuild: z.enum(["completed", "paused", "stopped", "failed"]).nullable(),
  })
  .strict();
export type WorkSnapshotSection = z.infer<typeof WorkSnapshotSectionSchema>;
