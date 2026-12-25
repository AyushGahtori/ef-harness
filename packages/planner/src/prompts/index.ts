import { definePrompt, type PromptEntry } from "@ef-harness/shared-contracts";
export { FEATURE_PLANNER_ERROR_LINES, FEATURE_PLANNER_RULES_TEXT } from "./feature-planner-rules.js";
import { SYSTEM_ARCHITECT_SCHEMA_GUIDE } from "../system-arch/synthesizer.js";
import { NARRATIVE_ROLE_PROMPT, NARRATIVE_SCHEMA_GUIDE, NARRATIVE_STAGE_GUIDE } from "../system-arch/narrative-prompt.js";
import { TASK_AUTHOR_ROLE_PROMPT, TASK_AUTHOR_SCHEMA_GUIDE, TASK_AUTHOR_STAGE_GUIDE } from "../task-author/prompt.js";
import { DESIGN_DOC_ROLE_PROMPT, DESIGN_DOC_STYLE_GUIDE } from "../design-docs/prompts.js";

/**
 * Every prompt the planner package owns, with a version. The text still lives next to the code that
 * builds it (several are assembled from limits); this list is what the hash guard test pins.
 * Change a text, bump its version, update `tests/prompts/prompt-hashes.json`.
 */
export const PLANNER_PROMPTS: readonly PromptEntry[] = [
  definePrompt({ id: "system-architect.schema-guide", version: "1.1.0", text: SYSTEM_ARCHITECT_SCHEMA_GUIDE }),
  definePrompt({ id: "task-author.role", version: "1.0.0", text: TASK_AUTHOR_ROLE_PROMPT }),
  definePrompt({ id: "task-author.schema-guide", version: "1.4.0", text: TASK_AUTHOR_SCHEMA_GUIDE }),
  definePrompt({ id: "task-author.stage-guide", version: "1.1.0", text: TASK_AUTHOR_STAGE_GUIDE }),
  definePrompt({ id: "narrative-writer.role", version: "1.0.0", text: NARRATIVE_ROLE_PROMPT }),
  definePrompt({ id: "narrative-writer.schema-guide", version: "1.0.0", text: NARRATIVE_SCHEMA_GUIDE }),
  definePrompt({ id: "narrative-writer.stage-guide", version: "1.0.0", text: NARRATIVE_STAGE_GUIDE }),
  definePrompt({ id: "design-doc.role", version: "1.0.0", text: DESIGN_DOC_ROLE_PROMPT }),
  definePrompt({ id: "design-doc.style-guide", version: "1.1.0", text: DESIGN_DOC_STYLE_GUIDE }),
];
