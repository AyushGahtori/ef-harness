import { createCompletenessGateRunner, type CompletenessGateRunner } from "@ef-harness/completeness-gate";

/**
 * "Nothing uses this export yet" needs the plan to name the future consumer. The build has no such list and no wiring
 * step, so a module written for a later task would always be rejected. Until the plan supplies consumers, these two
 * rules do not reject work. Every other hard rule still does.
 */
const ADVISORY_UNTIL_PLANNED = new Set(["check9.dead-export", "check9.unused-file"]);

/**
 * Rules that compare a file with one task's plan: which names and fixed data it may add, what it may touch, who uses its
 * exports. Each
 * task was held to them before it was merged. The finished app is no one task, so there they would call every file EF or
 * a worker made for the first time a fault. A project that existed before EF has a list of its names, and keeps that rule.
 */
const NEEDS_A_TASK = /^check(6\.hardcoded-records|7\.protected-path|9\.|11\.out-of-scope)/;
const NEEDS_KNOWN_NAMES = /^check10\./;

/** The static audit of the finished app. */
export function createFinalAuditRunner(knownNames: boolean): CompletenessGateRunner {
  return withoutRules(createCompletenessGateRunner(), (ruleId) => NEEDS_A_TASK.test(ruleId) || (!knownNames && NEEDS_KNOWN_NAMES.test(ruleId)));
}

/** The one static audit every build step uses: the task gate, the clean verifier and the feature landing. */
export function createBuildAuditRunner(): CompletenessGateRunner {
  return withoutRules(createCompletenessGateRunner(), (ruleId) => ADVISORY_UNTIL_PLANNED.has(ruleId));
}

function withoutRules(runner: CompletenessGateRunner, dropped: (ruleId: string) => boolean): CompletenessGateRunner {
  const leaf = runner.runLeafStaticAudit.bind(runner);
  const feature = runner.runFeatureStaticAudit.bind(runner);
  const keep = (report: ReturnType<typeof leaf>): ReturnType<typeof leaf> => {
    const findings = report.findings.filter((finding) => !dropped(finding.ruleId));
    if (findings.length === report.findings.length) return report;
    return { ...report, findings, passed: !findings.some((finding) => finding.severity === "hard") };
  };
  runner.runLeafStaticAudit = (input) => keep(leaf(input));
  runner.runFeatureStaticAudit = (input) => keep(feature(input));
  return runner;
}
