import { z } from "zod";

/** Sections harnessd can send on their own, so the screen changes without a reload. */
export const PATCH_SECTIONS = [
  "project",
  "plan",
  "planPreview",
  "board",
  "work",
  "runtime",
  "governor",
  "inbox",
  "models",
  "steering",
  "combination",
  "git",
  "xray",
  "assumptions",
  "auditProof",
] as const;
export type PatchSection = (typeof PATCH_SECTIONS)[number];

export const STATE_PATCH_EVENT = "state.patch";

/**
 * One changed section of one project. Broadcast only, never stored. `rev` rises per project and section; a full
 * snapshot carries the revisions it was built at, so a page drops a patch that is older than what it already has.
 */
export const StatePatchSchema = z.object({
  projectId: z.string(),
  section: z.enum(PATCH_SECTIONS),
  rev: z.number().int().nonnegative(),
  value: z.unknown(),
});
export type StatePatch = z.infer<typeof StatePatchSchema>;
