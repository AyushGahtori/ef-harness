import type {
  CombinationPlan,
  PlanValidationCheckResult,
  PlanValidationReport,
} from "./types.js";

const REQUIRED_TOP_HEADINGS = [
  "# Goal",
  "## Sources read",
  "## Inventory",
  "## Contract atlas",
  "## Seam register",
  "## Wave plan",
  "## Tasks",
] as const;

const REQUIRED_TASK_SUBHEADINGS = [
  "Architecture.",
  "Land.",
  "Freeze.",
  "Seams.",
  "Local defects.",
  "Shared files.",
  "Do not.",
  "Done when.",
  "Stop.",
] as const;

const FORBIDDEN_VAGUE_PATTERNS: readonly RegExp[] = [
  /\bmerge and fix conflicts\b/i,
  /\balign the APIs\b/i,
  /\bmatch task\b/i,
  /\bmatch the other task\b/i,
  /\bclean up as needed\b/i,
  /\binvestigate\b/i,
  /\buse your judgment\b/i,
  /\bas defined above\b/i,
  /\bsee the atlas\b/i,
];

export class CombinationPlanValidator {
  validate(
    plan: CombinationPlan,
    options: {
      readonly baselineDirtyFiles?: readonly string[];
      readonly integrationClean?: boolean;
    } = {},
  ): PlanValidationReport {
    const checks: PlanValidationCheckResult[] = [];

    checks.push(this.check1StructureOrder(plan.renderedMarkdown));
    checks.push(this.check2SequentialIdsAndBounds(plan));
    checks.push(this.check3BranchCoverage(plan));
    checks.push(this.check4DirtyPatchCoverage(plan));
    checks.push(this.check5FindingCoverage(plan));
    checks.push(this.check6ForbiddenPhrases(plan.renderedMarkdown));
    checks.push(this.check7DagAndWaveBarriers(plan));
    checks.push(this.check8SandboxCleanliness(options));

    return {
      valid: checks.every((c) => c.passed),
      checks,
    };
  }

  private check1StructureOrder(md: string): PlanValidationCheckResult {
    let lastIdx = -1;
    for (const heading of REQUIRED_TOP_HEADINGS) {
      const idx = md.indexOf(heading);
      if (idx < 0 || idx <= lastIdx) {
        return {
          checkNumber: 1,
          name: "Top-Level Structure & Order",
          passed: false,
          details: `Missing or out-of-order heading: ${heading}`,
        };
      }
      lastIdx = idx;
    }
    return { checkNumber: 1, name: "Top-Level Structure & Order", passed: true, details: "All 7 top-level headings in order." };
  }

  private check2SequentialIdsAndBounds(plan: CombinationPlan): PlanValidationCheckResult {
    if (plan.tasks.length === 0) {
      return { checkNumber: 2, name: "Sequential Task IDs, Subheadings & Bounded Size", passed: false, details: "Plan has 0 tasks." };
    }
    const minLines = plan.sizingTier === "L" ? 40 : plan.sizingTier === "M" ? 30 : 20;
    const maxLines = plan.sizingTier === "L" ? 50 : plan.sizingTier === "M" ? 50 : 38;

    const taskSections = plan.renderedMarkdown.split(/^### (C\d+)\s+—/m);
    for (let i = 0; i < plan.tasks.length; i += 1) {
      const expectedId = `C${String(i + 1).padStart(2, "0")}`;
      const task = plan.tasks[i]!;
      if (task.id !== expectedId) {
        return {
          checkNumber: 2,
          name: "Sequential Task IDs, Subheadings & Bounded Size",
          passed: false,
          details: `Expected sequential ID ${expectedId} but found ${task.id}`,
        };
      }
      const idIdx = taskSections.indexOf(expectedId);
      const body = idIdx >= 0 ? (taskSections[idIdx + 1] ?? "") : "";
      let lastSubIdx = -1;
      for (const sub of REQUIRED_TASK_SUBHEADINGS) {
        const subIdx = body.indexOf(sub);
        if (subIdx < 0 || subIdx <= lastSubIdx) {
          return {
            checkNumber: 2,
            name: "Sequential Task IDs, Subheadings & Bounded Size",
            passed: false,
            details: `${expectedId} missing or out-of-order subheading: ${sub}`,
          };
        }
        lastSubIdx = subIdx;
      }
      const nonBlankCount = (`### ${expectedId} —${body}`)
        .split(/\r?\n/)
        .filter((l) => l.trim().length > 0).length;
      if (nonBlankCount < minLines || nonBlankCount > maxLines) {
        return {
          checkNumber: 2,
          name: "Sequential Task IDs, Subheadings & Bounded Size",
          passed: false,
          details: `${expectedId} has ${nonBlankCount} non-blank lines (expected ${minLines}..${maxLines})`,
        };
      }
    }
    return {
      checkNumber: 2,
      name: "Sequential Task IDs, Subheadings & Bounded Size",
      passed: true,
      details: `${plan.tasks.length} sequential tasks within bounds (${minLines}..${maxLines} lines).`,
    };
  }

  private check3BranchCoverage(plan: CombinationPlan): PlanValidationCheckResult {
    const seen = new Map<string, string>();
    for (const task of plan.tasks) {
      for (const u of task.unitBranches) {
        if (seen.has(u.branch)) {
          return {
            checkNumber: 3,
            name: "100% Active + Excluded Branch Coverage",
            passed: false,
            details: `Duplicate branch assignment for ${u.branch} (${seen.get(u.branch)} and ${task.id})`,
          };
        }
        seen.set(u.branch, task.id);
      }
    }
    const excluded = new Set(plan.inventory.exclusions.map((e) => e.branch));
    for (const unit of plan.inventory.units) {
      if (unit.classification === "superseded_empty") {
        if (!excluded.has(unit.branch)) {
          return {
            checkNumber: 3,
            name: "100% Active + Excluded Branch Coverage",
            passed: false,
            details: `Superseded branch ${unit.branch} missing from Exclusions`,
          };
        }
      } else if (!seen.has(unit.branch)) {
        return {
          checkNumber: 3,
          name: "100% Active + Excluded Branch Coverage",
          passed: false,
          details: `Active branch ${unit.branch} not mapped in any Cxx Land. block`,
        };
      }
    }
    return {
      checkNumber: 3,
      name: "100% Active + Excluded Branch Coverage",
      passed: true,
      details: `Mapped ${seen.size} active + ${excluded.size} excluded = ${plan.inventory.units.length} total branches.`,
    };
  }

  private check4DirtyPatchCoverage(plan: CombinationPlan): PlanValidationCheckResult {
    const bound = new Set<string>();
    for (const task of plan.tasks) {
      for (const u of task.unitBranches) {
        for (const pid of u.dirtyPatchIds) {
          bound.add(pid);
        }
      }
    }
    for (const patch of plan.inventory.patches) {
      if (!bound.has(patch.id)) {
        return {
          checkNumber: 4,
          name: "100% Dirty Worktree Delta Coverage",
          passed: false,
          details: `Dirty patch ${patch.id} (${patch.branch}) is not bound to any Cxx task`,
        };
      }
    }
    return {
      checkNumber: 4,
      name: "100% Dirty Worktree Delta Coverage",
      passed: true,
      details: `All ${plan.inventory.patches.length} dirty worktree patch(es) bound.`,
    };
  }

  private check5FindingCoverage(plan: CombinationPlan): PlanValidationCheckResult {
    const unverified = plan.seamRegister.filter((f) => f.status === "UNVERIFIED");
    if (unverified.length > 0) {
      return {
        checkNumber: 5,
        name: "100% Confirmed Finding Coverage",
        passed: false,
        details: `${unverified.length} UNVERIFIED finding(s) present: ${unverified.map((f) => f.id).join(", ")}`,
      };
    }
    const mappedInTasks = new Set<string>();
    for (const task of plan.tasks) {
      for (const s of task.seamFixes) mappedInTasks.add(s.findingId);
      for (const l of task.localDefects) mappedInTasks.add(l.findingId);
    }
    for (const f of plan.seamRegister) {
      if (f.status === "CONFIRMED" && !mappedInTasks.has(f.id)) {
        return {
          checkNumber: 5,
          name: "100% Confirmed Finding Coverage",
          passed: false,
          details: `Confirmed finding ${f.id} is not assigned to any Cxx Seams. or Local defects.`,
        };
      }
    }
    return {
      checkNumber: 5,
      name: "100% Confirmed Finding Coverage",
      passed: true,
      details: `0 UNVERIFIED findings; 100% of ${mappedInTasks.size} CONFIRMED findings mapped.`,
    };
  }

  private check6ForbiddenPhrases(md: string): PlanValidationCheckResult {
    for (const re of FORBIDDEN_VAGUE_PATTERNS) {
      const m = re.exec(md);
      if (m) {
        return {
          checkNumber: 6,
          name: "Zero Vague Forbidden Phrases",
          passed: false,
          details: `Forbidden vague phrase matched: "${m[0]}"`,
        };
      }
    }
    return { checkNumber: 6, name: "Zero Vague Forbidden Phrases", passed: true, details: "0 forbidden vague phrases found." };
  }

  private check7DagAndWaveBarriers(plan: CombinationPlan): PlanValidationCheckResult {
    const taskWave = new Map<string, number>();
    const findingTaskOrder = new Map<string, number>();

    plan.tasks.forEach((t, idx) => {
      taskWave.set(t.id, t.waveIndex);
      for (const s of t.seamFixes) findingTaskOrder.set(s.findingId, idx);
      for (const l of t.localDefects) findingTaskOrder.set(l.findingId, idx);
    });

    for (const f of plan.seamRegister) {
      const consumerIdx = findingTaskOrder.get(f.id);
      if (consumerIdx === undefined) continue;
      for (const depId of f.dependsOnFindingIds ?? []) {
        const producerIdx = findingTaskOrder.get(depId);
        if (producerIdx !== undefined && producerIdx > consumerIdx) {
          return {
            checkNumber: 7,
            name: "DAG Acyclicity & Wave-Barrier Integrity",
            passed: false,
            details: `Finding ${f.id} (index ${consumerIdx}) precedes prerequisite ${depId} (index ${producerIdx})`,
          };
        }
      }
    }

    for (const wave of plan.waves) {
      const waveTasks = plan.tasks.filter((t) => t.waveIndex === wave.waveIndex);
      let sawMilestone = false;
      for (const t of waveTasks) {
        if (sawMilestone && !t.isMilestoneGate) {
          return {
            checkNumber: 7,
            name: "DAG Acyclicity & Wave-Barrier Integrity",
            passed: false,
            details: `Non-milestone task ${t.id} scheduled after milestone gate in ${wave.waveLabel}`,
          };
        }
        if (t.isMilestoneGate) sawMilestone = true;
      }
    }

    return { checkNumber: 7, name: "DAG Acyclicity & Wave-Barrier Integrity", passed: true, details: "DAG acyclic and milestone barriers intact." };
  }

  private check8SandboxCleanliness(options: {
    readonly baselineDirtyFiles?: readonly string[];
    readonly integrationClean?: boolean;
  }): PlanValidationCheckResult {
    const dirty = options.baselineDirtyFiles ?? [];
    if (dirty.length > 0) {
      return {
        checkNumber: 8,
        name: "Sandbox & Baseline Cleanliness",
        passed: false,
        details: `Baseline checkout has modified tracked files: ${dirty.join(", ")}`,
      };
    }
    if (options.integrationClean === false) {
      return {
        checkNumber: 8,
        name: "Sandbox & Baseline Cleanliness",
        passed: false,
        details: "Integration checkout is not clean prior to C01.",
      };
    }
    return { checkNumber: 8, name: "Sandbox & Baseline Cleanliness", passed: true, details: "Baseline and integration checkouts clean." };
  }
}
