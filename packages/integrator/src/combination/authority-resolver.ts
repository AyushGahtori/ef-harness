import type { AuthorityResolutionResult } from "./types.js";

export const AUTHORITY_ORDER = [
  {
    rank: 1,
    label: "EXECUTABLE_SCHEMA_AND_DEEP_REVIEW",
    sources: ["schema/*.sql", "schema/schema-test.js", "architecture-deep-review.md"],
  },
  {
    rank: 2,
    label: "DATED_DESIGN_DECISIONS",
    sources: ["database-design.md", "kernel-schema-and-protocol.md", "open-design-questions.md"],
  },
  {
    rank: 3,
    label: "LOCKED_REVIEW_DECISIONS",
    sources: ["architecture-audit-response.md", "architecture-review-decisions.md", "decisions_table"],
  },
  {
    rank: 4,
    label: "DOMAIN_ARCH_SPECS_AND_DIAGRAMS",
    sources: ["settled_nodes", "docs/*.md", "diagrams/*.mmd"],
  },
  {
    rank: 5,
    label: "RESEARCH_SKILLS_AND_BENCHMARKS",
    sources: ["research/*.md", "skills/*/SKILL.md", "benchmarks/*.json"],
  },
  {
    rank: 6,
    label: "TASK_ASSIGNMENT_BRIEFS",
    sources: ["tasks_table", "IMPLEMENTATION_TASKS.md"],
  },
  {
    rank: 7,
    label: "WORKER_HANDOFF_CLAIMS",
    sources: [".agent-handoffs/*.md", "untrusted_claims"],
  },
  {
    rank: 8,
    label: "BRANCH_DISK_CODE",
    sources: ["worktrees", "task_branches"],
  },
] as const;

export interface AuthorityClaimInput {
  readonly unitId: string;
  readonly rank: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
  readonly claim: string;
  readonly citation: string;
  readonly path: string;
  readonly excerpt: string;
}

export class AuthorityOrderResolver {
  resolve(input: {
    readonly findingId: string;
    readonly claims: readonly AuthorityClaimInput[];
  }): AuthorityResolutionResult {
    if (input.claims.length === 0) {
      throw new Error(`AuthorityOrderResolver requires at least one claim for ${input.findingId}`);
    }

    const sorted = [...input.claims].sort((a, b) => a.rank - b.rank);
    const highest = sorted[0]!;
    const sameHighestRank = sorted.filter((c) => c.rank === highest.rank);

    const distinctClaimsAtTop = new Map<string, AuthorityClaimInput>();
    for (const c of sameHighestRank) {
      const normalized = c.claim.trim();
      if (!distinctClaimsAtTop.has(normalized)) {
        distinctClaimsAtTop.set(normalized, c);
      }
    }

    if (highest.rank <= 5 && distinctClaimsAtTop.size >= 2) {
      const [first, second] = [...distinctClaimsAtTop.values()];
      if (first && second) {
        return {
          findingId: input.findingId,
          resolvedByRank: highest.rank,
          authoritativeCitation: `${first.citation} vs ${second.citation}`,
          canonicalClaim: first.claim,
          overriddenSides: sorted
            .filter((c) => c.claim.trim() !== first.claim.trim())
            .map((c) => ({ unitId: c.unitId, conflictingClaim: c.claim, rank: c.rank })),
          isUnresolvableBlocker: true,
          blockerDetail: {
            sourceA: { path: first.path, citation: first.citation, excerpt: first.excerpt },
            sourceB: { path: second.path, citation: second.citation, excerpt: second.excerpt },
            conflictingClaim: `${first.claim} !== ${second.claim}`,
          },
        };
      }
    }

    const canonical = highest.claim.trim();
    const overriddenSides = sorted
      .filter((c) => c.claim.trim() !== canonical)
      .map((c) => ({
        unitId: c.unitId,
        conflictingClaim: c.claim,
        rank: c.rank,
      }));

    return {
      findingId: input.findingId,
      resolvedByRank: highest.rank,
      authoritativeCitation: highest.citation,
      canonicalClaim: highest.claim,
      overriddenSides,
      isUnresolvableBlocker: false,
    };
  }

  resolveAll(
    inputs: readonly { readonly findingId: string; readonly claims: readonly AuthorityClaimInput[] }[],
  ): readonly AuthorityResolutionResult[] {
    return inputs.map((item) => this.resolve(item));
  }
}
