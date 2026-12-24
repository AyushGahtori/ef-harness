import { FeaturePlanError } from "./errors.js";
import type { HiddenCheckPoolStore } from "./hidden-check-pool-store.js";
import {
  catalogFrom,
  focusRequirements,
  groupMapFrom,
  type RequirementGroupMember,
} from "./requirement-groups.js";
import { assertNoInternalIds } from "../task-author/internal-ids.js";
import type { FeaturePlanDocument, RequirementInput, WorkerBrief } from "./types.js";

const SEALED_ID_MARK = "sealed-";

export function compileWorkerBrief(input: {
  readonly plan: FeaturePlanDocument;
  readonly taskId: string;
  readonly requirements: readonly RequirementInput[];
  readonly store: HiddenCheckPoolStore;
  /** Member ids of each LEAFGROUP. Omit to use the groups remembered when the leaves were minted. */
  readonly memberIdsByGroupId?: ReadonlyMap<string, readonly string[]>;
  readonly members?: readonly RequirementGroupMember[];
}): WorkerBrief {
  const task = [...input.plan.tasks, input.plan.integration].find((item) => item.id === input.taskId);
  if (!task) {
    throw new FeaturePlanError("dangling_node", `Task ${input.taskId} is not in the feature plan`, {
      nodeId: input.taskId,
    });
  }
  const requirements = input.requirements.filter((requirement) => task.requirementIds.includes(requirement.id));
  const hidden = input.store.listForRequirements(task.requirementIds);
  const focused = focusRequirements(
    {
      featureId: input.plan.featureId,
      requirementIds: task.requirementIds,
      ...(task.delivers ? { delivers: task.delivers } : {}),
      entityIds: task.entityIds,
      touches: task.touches,
      exports: task.exports ?? [],
      goal: task.goal,
      files: task.files,
    },
    groupMapFrom(input.memberIdsByGroupId, input.plan.requirementGroups, input.plan.featureId),
    catalogFrom(
      [
        ...(input.members ?? []),
        ...input.requirements.filter((requirement) => !requirement.id.startsWith("LEAFGROUP-")).map((requirement) => ({
          id: requirement.id,
          text: requirement.ears,
          entityId: requirement.entityId,
          touches: requirement.touches,
          files: requirement.files,
          title: requirement.title,
        })),
      ],
      input.plan.requirementGroups,
      input.plan.featureId,
      task.requirementIds,
    ),
  );
  const must = focused.grouped
    ? focused.must
    : requirements.map((requirement) => ({ id: requirement.id, text: requirement.ears }));
  const brief: WorkerBrief = {
    schema: "task-packet@1",
    task: task.id,
    goal: task.goal,
    write_scope: task.writeScope,
    must,
    ...(focused.other !== null ? { other_requirements: focused.other } : {}),
    checks_visible: task.checks.map((check) => check.id),
    checks_visible_examples: task.checks.map((check) => ({
      id: check.id,
      entry_point: check.entryPoint,
      input: check.example.input,
      expected: check.example.expected,
      assertion: check.example.assertion,
    })),
    checks_hidden_count: hidden.length,
  };
  const blob = JSON.stringify(brief);
  if (blob.includes(SEALED_ID_MARK)) {
    throw new FeaturePlanError("worker_blind", "A sealed check id leaked into the worker brief", { taskId: task.id });
  }
  for (const row of hidden) {
    const content = row.contentJson;
    if (content.length > 0 && blob.includes(content)) {
      throw new FeaturePlanError("worker_blind", "Sealed check content leaked into the worker brief", {
        taskId: task.id,
      });
    }
  }
  assertNoInternalIds(JSON.stringify({ must: brief.must, other_requirements: brief.other_requirements ?? "" }));
  return brief;
}
