import { z } from "zod";

/** A question the run is waiting on the owner to answer. */
export const NeedsQuestionSchema = z.object({
  id: z.string(),
  /** The number the owner types in `/answer <number>`. */
  number: z.number().int(),
  kind: z.string(),
  question: z.string(),
});
export type NeedsQuestion = z.infer<typeof NeedsQuestionSchema>;

/** A coding tool waiting for permission to do something. */
export const NeedsPermissionSchema = z.object({
  attemptId: z.string(),
  taskId: z.string(),
  requestId: z.string(),
  tool: z.string(),
  detail: z.string().nullable(),
  requestedAt: z.number(),
});
export type NeedsPermission = z.infer<typeof NeedsPermissionSchema>;

/** Everything waiting for the owner: snapshot section and patch `inbox`. */
export const NeedsSectionSchema = z.object({
  questions: z.array(NeedsQuestionSchema),
  permissions: z.array(NeedsPermissionSchema),
});
export type NeedsSection = z.infer<typeof NeedsSectionSchema>;

/** Computer load while a build runs. All null outside a build: there is no reading to show. */
export const GovernorSectionSchema = z.object({
  level: z.enum(["GREEN", "YELLOW", "ORANGE", "RED"]).nullable(),
  thinkingCap: z.number().nullable(),
  executionCap: z.number().nullable(),
});
export type GovernorSection = z.infer<typeof GovernorSectionSchema>;
