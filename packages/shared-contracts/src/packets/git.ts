import { z } from "zod";

/**
 * Snapshot section `sections.git`: the project folder's real git state. `null` in a snapshot means harnessd could not
 * check (no open project, or git is missing), which is different from `repo: false` (checked: not a repository).
 */
export const GitSnapshotSectionSchema = z
  .object({
    repo: z.boolean(),
    /** Branch name, or "detached at <hash>"; null when there is no repository. */
    branch: z.string().max(400).nullable(),
    /** Files that differ from the last commit, untracked included. */
    changedFiles: z.number().int().nonnegative().nullable(),
    /** Null when there is no commit yet. */
    lastCommit: z
      .object({ hash: z.string().max(64), subject: z.string().max(400), atMs: z.number().int().nonnegative() })
      .strict()
      .nullable(),
  })
  .strict();
export type GitSnapshotSection = z.infer<typeof GitSnapshotSectionSchema>;
