import { promptVersionId, type PromptEntry } from "@ef-harness/shared-contracts";
import { FEATURE_PLANNER_GUIDE_PROMPT, ORACLE_AUTHOR_GUIDE_PROMPT } from "./feature-planning.js";
import { FINAL_AUDIT_REVIEW_PROMPT } from "./final-audit.js";
import { ARCHITECTURE_WALK_PROMPT, TASK_WALK_PROMPT } from "./plan-review.js";
import { PRODUCT_OPEN_PAGES_PROMPT, PRODUCT_PLAN_PROMPT } from "./product-plan.js";
import { PRODUCT_RESEARCH_PAGES_PROMPT, PRODUCT_RESEARCH_PROMPT } from "./product-research.js";
import { ROLE_PROMPT_ENTRIES } from "./role-prompts.js";
import { DOMAIN_SPEC_PROMPT } from "./spec-expansion.js";
import { SYSTEM_ARCHITECT_PROMPT_ENTRY, SYSTEM_ARCHITECT_ZONE2_PROMPT } from "./system-architect.js";

/** Every prompt the daemon owns. Planner prompts are listed by `PLANNER_PROMPTS` in `@ef-harness/planner`. */
export const DAEMON_PROMPTS: readonly PromptEntry[] = [
  ...Object.values(ROLE_PROMPT_ENTRIES),
  FINAL_AUDIT_REVIEW_PROMPT,
  SYSTEM_ARCHITECT_PROMPT_ENTRY,
  SYSTEM_ARCHITECT_ZONE2_PROMPT,
  FEATURE_PLANNER_GUIDE_PROMPT,
  ORACLE_AUTHOR_GUIDE_PROMPT,
  DOMAIN_SPEC_PROMPT,
  PRODUCT_OPEN_PAGES_PROMPT, PRODUCT_PLAN_PROMPT,
  PRODUCT_RESEARCH_PROMPT,
  PRODUCT_RESEARCH_PAGES_PROMPT,
  ARCHITECTURE_WALK_PROMPT,
  TASK_WALK_PROMPT,
];

const BY_ID = new Map(DAEMON_PROMPTS.map((entry) => [entry.id, entry] as const));

export function getPrompt(id: string): PromptEntry {
  const entry = BY_ID.get(id);
  if (entry === undefined) throw new Error(`unknown prompt ${id}`);
  return entry;
}

/** `id@version` for a registered prompt, the value a model turn and a receipt carry. */
export function promptVersionOf(id: string): string {
  return promptVersionId(getPrompt(id));
}
