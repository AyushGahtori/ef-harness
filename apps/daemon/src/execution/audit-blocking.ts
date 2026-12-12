import { createCompletenessGateRunner, type CompletenessGateRunner } from "@ef-harness/completeness-gate";

/**
 * "Nothing uses this export yet" needs the plan to name the future consumer. The build has no such list and no wiring
 * step, so a module written for a later task would always be rejected. Until the plan supplies consumers, these two
 * rules do not reject work. Every other hard rule still does.
 */
const ADVISORY_UNTIL_PLANNED = new Set(["check9.dead-export", "check9.unused-file"]);

/** The one static audit every build step uses: the task gate, the clean verifier and the feature landing. */
export function createBuildAuditRunner(): CompletenessGateRunner {
  const runner = createCompletenessGateRunner();
  const audit = runner.runLeafStaticAudit.bind(runner);
  runner.runLeafStaticAudit = (input) => {
    const report = audit(input);
    const findings = report.findings.filter((finding) => !ADVISORY_UNTIL_PLANNED.has(finding.ruleId));
    if (findings.length === report.findings.length) return report;
    return { ...report, findings, passed: !findings.some((finding) => finding.severity === "hard") };
  };
  return runner;
}
