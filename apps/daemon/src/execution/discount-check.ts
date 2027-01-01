/**
 * The final audit's discount check: every planned money example is run again with a growing discount. See
 * `totalRaisedByDiscount` in the verifier. It runs the app's code in the check sandbox, like the planned examples do.
 */
import fs from "node:fs";
import path from "node:path";
import type { ProjectStateDb } from "@ef-harness/db";
import { discountProbes, totalRaisedByDiscount } from "@ef-harness/verifier";
import { collectAcceptancePlan, type AcceptanceCheckSpec, type CheckSandbox } from "./acceptance-checks.js";
import { sqlAll } from "./build-coordinator-support.js";

/** More functions with a discount than this are not looked at: each costs three runs. */
const FUNCTIONS_PROBED = 4;

export interface DiscountProblem {
  readonly file: string;
  readonly problem: string;
}

function argumentsOf(spec: AcceptanceCheckSpec): readonly unknown[] | null {
  if (spec.args !== undefined) return spec.args;
  if (spec.input === undefined || spec.input === "") return null;
  try {
    const parsed = JSON.parse(spec.input) as unknown;
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return null;
  }
}

/** The planned examples of every feature that call a named function. */
function plannedExamples(stateDb: ProjectStateDb): AcceptanceCheckSpec[] {
  const features = new Map<string, string[]>();
  for (const row of sqlAll(stateDb, "SELECT id, fields FROM nodes WHERE kind IN ('requirement','spec_item') AND status = 'active'") as Array<{ id?: unknown; fields?: unknown }>) {
    const feature = /"feature"\s*:\s*"([^"]+)"/.exec(String(row.fields ?? ""))?.[1];
    if (typeof row.id !== "string" || feature === undefined) continue;
    features.set(feature, [...(features.get(feature) ?? []), row.id]);
  }
  return [...features].flatMap(([featureId, requirementIds]) =>
    collectAcceptancePlan({ stateDb, taskId: featureId, featureId, requirementIds, phase: "feature_landing" }).checks.filter(
      (spec) => spec.exportName !== undefined && spec.assertion !== "module_contract",
    ),
  );
}

export async function discountProblems(input: { readonly stateDb: ProjectStateDb; readonly checkoutPath: string; readonly sandbox: CheckSandbox }): Promise<DiscountProblem[]> {
  const problems: DiscountProblem[] = [];
  const seen = new Set<string>();
  for (const spec of plannedExamples(input.stateDb)) {
    const key = `${spec.entryPoint}#${spec.exportName ?? ""}`;
    const args = argumentsOf(spec);
    const file = path.join(input.checkoutPath, spec.entryPoint);
    if (seen.has(key) || args === null || !/\.[cm]?[jt]sx?$/i.test(spec.entryPoint) || !fs.existsSync(file)) continue;
    const probes = discountProbes(fs.readFileSync(file, "utf8"), args);
    if (probes.length === 0) continue;
    seen.add(key);
    if (seen.size > FUNCTIONS_PROBED) break;
    for (const probe of probes) {
      const answers: unknown[] = [];
      for (const [step, call] of probe.args.entries()) {
        const run = await input.sandbox.runner.run({
          attemptId: `discount-${String(seen.size)}-${probe.option}-${String(step)}`,
          checkoutPath: input.checkoutPath,
          spec: { ...spec, args: call, expected: null, assertion: "" },
        });
        answers.push(run.observed);
      }
      const raised = totalRaisedByDiscount(answers, spec.exportName!);
      if (raised === null) continue;
      problems.push({
        file: spec.entryPoint,
        problem: `${spec.exportName!} charges more the bigger the discount is: ${raised.name} was ${raised.values.join(", then ")} as ${probe.option} grew. A discount must lower what is owed.`,
      });
      break;
    }
  }
  return problems;
}
