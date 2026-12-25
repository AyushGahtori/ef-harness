export {
  ALWAYS_CITABLE,
  buildTaskContextPacket,
  knownSourceIds,
  type AuthorCheck,
  type AuthorColumn,
  type AuthorContract,
  type AuthorEntity,
  type AuthorFlow,
  type AuthorRule,
  type AuthorTask,
  type AuthorWorld,
  type TaskContextPacket,
} from "./context-packet.js";
export {
  MAX_TASK_AUTHOR_REPAIRS,
  authorTasks,
  featurePart,
  featureRecordsOf,
  type FeatureRecords,
  taskDetailHash,
  taskPart,
  type AuthoredTask,
  type AuthorTasksInput,
  type StoredTaskDetail,
  type TaskAuthorCallMeta,
  type TaskAuthorNode,
  type TaskAuthorPort,
} from "./author.js";
export {
  TASK_AUTHOR_PROMPT_VERSION,
  TASK_AUTHOR_ROLE_PROMPT,
  TASK_AUTHOR_SCHEMA_GUIDE,
  TASK_AUTHOR_STAGE_GUIDE,
} from "./prompt.js";
export { callOf, checkMisfits, fitCheck, misfits, parseSignature, signatureFor, type FitCheck, type FittedCheck, type Signature } from "./check-fit.js";
export { settleSignatures } from "./settle-signatures.js";
export { deterministicTaskDetail } from "./deterministic.js";
export {
  TASK_DETAIL_LIMITS,
  TASK_DETAIL_SCHEMA,
  parseTaskDetail,
  type EdgeCaseItem,
  type ExportItem,
  type HandoffItem,
  type InvariantItem,
  type ParsedTaskDetail,
  type ScopeStep,
  type TaskDetail,
} from "./schema.js";
export { AUTHOR_BLOCKLIST, asksForTests, correctTestSteps, validateTaskDetail, validationContextFor, type ValidateContext } from "./validate.js";

import { buildTaskContextPacket, type AuthorWorld } from "./context-packet.js";
import { deterministicTaskDetail } from "./deterministic.js";
import type { TaskDetail } from "./schema.js";

/** Runs the deterministic author for every task of the world. */
export function authorAllDeterministic(world: AuthorWorld): Map<string, TaskDetail> {
  const out = new Map<string, TaskDetail>();
  for (const task of world.tasks) out.set(task.id, deterministicTaskDetail(buildTaskContextPacket(world, task.id)));
  return out;
}
