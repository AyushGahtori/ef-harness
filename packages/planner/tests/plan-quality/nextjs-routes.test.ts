// covers: AREA-PLAN — WP15: the plan-quality root check allows Next.js App Router files only when the architecture says so
import { describe, expect, it } from "vitest";
import { findContradictions, type ArchitectureFacts } from "../../src/plan-quality/index.js";

function task(scope: string): string {
  return [
    "## Task 001 Title",
    "- Task ID & Wave: Task 001 / wave 1 (F-Deck-T001)",
    "- Depends On: none",
    "- Owned Write Scope: `" + scope + "`",
    "#### Scope And Implementation Requirements",
    "- [ ] Do work.",
  ].join("\n");
}

const base: ArchitectureFacts = { contracts: [], featureRoots: { "F-Deck": "src/features/deck" } };

describe("file_outside_feature_root with the Next.js App Router", () => {
  it("allows src/app pages when nextAppRouter is set", () => {
    const issues = findContradictions(task("src/app/deck/page.tsx"), { ...base, nextAppRouter: true });
    expect(issues.map((issue) => issue.type)).not.toContain("file_outside_feature_root");
  });

  it("still flags a src/app page when the stack is not Next.js", () => {
    const issues = findContradictions(task("src/app/deck/page.tsx"), base);
    expect(issues.map((issue) => issue.type)).toContain("file_outside_feature_root");
  });

  it("still flags a file outside src/app even when nextAppRouter is set", () => {
    const issues = findContradictions(task("src/lib/other.ts"), { ...base, nextAppRouter: true });
    expect(issues.map((issue) => issue.type)).toContain("file_outside_feature_root");
  });
});
