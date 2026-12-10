export { CONTRADICTION_TYPES, dtoFields, findContradictions, normalizeRoute } from "./contradictions.js";
export type { ArchitectureFacts, ContradictionIssue, ContradictionType } from "./contradictions.js";
export { fieldOf, globToPrefix, parseWriteScope, scopesOverlap } from "./parse.js";
export { readTaskFiles } from "./task-files.js";
export {
  GENERIC_PHRASE_BLOCKLIST,
  RUBRIC_CRITERIA,
  comparableLines,
  parseTaskMarkdown,
  scorePlan,
  scoreTask,
} from "./rubric.js";
export type { ParsedTask, PlanScore, RubricContext, RubricCriterion, TaskScore } from "./rubric.js";
