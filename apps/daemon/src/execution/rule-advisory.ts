/**
 * The cross-cutting rules, run when a feature lands, on the whole merged tree. Advisory: a rule that applies to the
 * feature and has no passing check is reported and never refuses the work.
 */
import {
  ACCEPTANCE_CROSS_CUTTING_RULE_IDS,
  resolveRuleScope,
  scopeMatches,
} from "@ef-harness/verifier";
import { collectAcceptancePlan, type CheckSandbox } from "./acceptance-checks.js";
import { sqlAll, type PlannedTaskRow } from "./build-coordinator-support.js";
import type { BuildCoordinator } from "./build-coordinator.js";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";

export interface RuleAdvice {
  readonly ruleId: string;
  readonly problem: "no_check" | "check_failed";
  readonly checkIds: readonly string[];
}

const fieldsOf = (raw: unknown): Record<string, unknown> => {
  try {
    return (typeof raw === "string" ? JSON.parse(raw) : (raw ?? {})) as Record<string, unknown>;
  } catch {
    return {};
  }
};
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

export async function adviseCrossCuttingRules(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  sandbox: CheckSandbox,
  slot: string,
  featureId: string,
  featureTasks: readonly PlannedTaskRow[],
): Promise<RuleAdvice[]> {
  const tags = new Set<string>();
  for (const row of sqlAll(runtime.stateDb, "SELECT fields FROM nodes WHERE kind = 'task' AND status = 'active'")) {
    const fields = fieldsOf(row.fields);
    if (fields.feature === featureId) for (const tag of strings(fields.touches)) tags.add(tag);
  }
  if (tags.size === 0) return [];
  const ruleNodes = new Map(
    sqlAll(runtime.stateDb, "SELECT id, fields FROM nodes WHERE kind = 'rule' AND status = 'active'").map((row) => [String(row.id), fieldsOf(row.fields)]),
  );
  const applies = [...new Set<string>([...ACCEPTANCE_CROSS_CUTTING_RULE_IDS, ...ruleNodes.keys()])].filter((ruleId) => {
    const scope = resolveRuleScope(ruleId, ruleNodes.get(ruleId) ?? {});
    return scope !== null && scopeMatches(scope, tags);
  });
  if (applies.length === 0) return [];
  const checks = collectAcceptancePlan({
    stateDb: runtime.stateDb,
    taskId: featureTasks[0]!.taskId,
    featureId,
    requirementIds: [...new Set(featureTasks.flatMap((task) => task.implementsRequirementIds))],
  }).checks;
  const requirementRules = new Map(
    sqlAll(runtime.stateDb, "SELECT id, fields FROM nodes WHERE kind IN ('requirement','spec_item') AND status = 'active'").map((row) => [String(row.id), String(fieldsOf(row.fields).rule_id ?? "")]),
  );
  const advice: RuleAdvice[] = [];
  for (const ruleId of applies) {
    const named = new Set(strings(ruleNodes.get(ruleId)?.check_ids));
    const linked = checks.filter((check) => named.has(check.checkId) || requirementRules.get(check.requirementId) === ruleId);
    if (linked.length === 0) {
      advice.push({ ruleId, problem: "no_check", checkIds: [] });
      continue;
    }
    const failed: string[] = [];
    for (const spec of linked) {
      const run = await sandbox.runner.run({ attemptId: `rules-${featureId}`, checkoutPath: slot, spec });
      if (run.status !== "pass") failed.push(spec.checkId);
    }
    if (failed.length > 0) advice.push({ ruleId, problem: "check_failed", checkIds: failed });
  }
  if (advice.length > 0) self.emit([{ type: "build.rules_advisory", payload: { featureId, rules: advice } }]);
  return advice;
}
