import {
  TOUCHES_TAGS,
  countSkeletonWords,
  parseArchitectOutput,
  wordBudgetViolation,
} from "./architect-schema.js";
import { DeterministicArchConsistencyGate } from "./consistency-gate.js";
import { quoteSkeletonDiagrams } from "./mermaid-syntax.js";
import { skeletonDraft } from "./persist-skeleton.js";
import { fatalPrecheck, isFatal, sharedOwners } from "./precheck.js";
import { ArchitectureStore, openArchitectureStore, type NodeDraft } from "./state-db.js";
import {
  MAX_REPAIR_PASSES,
  PHASE0_FOUNDATION,
  type ArchitectModelPort,
  type ArchitectureViolation,
  type SynthesisInput,
  type SynthesisResult,
  type SystemSkeleton,
  isRepairable,
  violation,
} from "./types.js";

export interface SynthesizerOptions {
  readonly model: ArchitectModelPort;
  readonly store?: ArchitectureStore;
  readonly contradictions?: { activeConflictCount(store: ArchitectureStore): number };
  readonly now?: () => number;
}

export class SystemArchitectureSynthesizer {
  readonly store: ArchitectureStore;
  private readonly model: ArchitectModelPort;
  private readonly contradictions: { activeConflictCount(store: ArchitectureStore): number };
  private readonly now: () => number;
  private readonly gate = new DeterministicArchConsistencyGate();

  constructor(options: SynthesizerOptions) {
    this.model = options.model;
    this.store = options.store ?? openArchitectureStore();
    this.contradictions = options.contradictions ?? graphContradictionEngine();
    this.now = options.now ?? (() => 1_700_000_000_000);
  }

  async synthesize(input: SynthesisInput): Promise<SynthesisResult> {
    const conflicts = this.contradictions.activeConflictCount(this.store);
    if (conflicts > 0) {
      return {
        started: false,
        accepted: false,
        repairPasses: 0,
        wordCount: 0,
        violations: [
          violation(
            "unresolved_contradictions",
            `SystemArchitectureSynthesizer refuses to start until active conflicts equal 0 (active conflicts: ${conflicts}).`,
          ),
        ],
        owners: {},
        diagnostic: null,
        refusal: { reason: "unresolved_contradictions", activeConflicts: conflicts },
      };
    }

    this.seed(input);
    const seededDraft = input.initialDraftRaw?.trim() ?? "";
    let passes = seededDraft.length > 0 ? 1 : 0;
    let lastDraftRaw =
      seededDraft.length > 0
        ? await this.complete(input, 1, input.initialViolations ?? [], seededDraft)
        : await this.complete(input, 0, [], "");
    let parsed = parseArchitectOutput(lastDraftRaw);
    let skeleton: SystemSkeleton | null = parsed.kind === "skeleton" ? parsed.skeleton : null;
    let blocking = this.openingViolations(parsed, input);

    if (parsed.kind === "skeleton" && !blocking.some((item) => isFatal(item.code))) {
      blocking = await this.persistAndCheck(parsed.skeleton, input);
    }

    while (passes < MAX_REPAIR_PASSES && blocking.some((item) => isRepairable(item.code))) {
      passes += 1;
      lastDraftRaw = await this.complete(input, passes, blocking, lastDraftRaw);
      parsed = parseArchitectOutput(lastDraftRaw);
      if (parsed.kind === "blocked") {
        blocking = [...parsed.violations];
        skeleton = null;
        break;
      }
      if (parsed.kind === "invalid") {
        blocking = [...parsed.violations];
        continue;
      }
      const repaired = quoteSkeletonDiagrams(parsed.skeleton);
      const fatal = fatalPrecheck(repaired, input);
      skeleton = repaired;
      if (fatal.length > 0) {
        blocking = fatal;
        break;
      }
      blocking = await this.persistAndCheck(repaired, input);
    }

    const accepted = blocking.length === 0 && skeleton !== null;
    const owners = skeleton ? sharedOwners(skeleton) : {};
    const wordCount = skeleton ? countSkeletonWords(skeleton) : 0;
    return {
      started: true,
      accepted,
      repairPasses: passes,
      wordCount,
      violations: blocking,
      owners,
      diagnostic: accepted
        ? null
        : {
            contractId: "system-architect@1",
            repairPasses: passes,
            violations: blocking,
            message: blocking.map((item) => item.message).join(" "),
          },
      refusal: null,
      lastDraftRaw,
    };
  }

  private openingViolations(
    parsed: ReturnType<typeof parseArchitectOutput>,
    input: SynthesisInput,
  ): ArchitectureViolation[] {
    if (parsed.kind === "invalid" || parsed.kind === "blocked") return [...parsed.violations];
    return fatalPrecheck(parsed.skeleton, input);
  }

  private async persistAndCheck(skeleton: SystemSkeleton, input: SynthesisInput): Promise<ArchitectureViolation[]> {
    const seeded = new Set(this.store.listNodes().map((node) => node.id));
    const observed = new Set((input.observedSubsystems ?? []).map((item) => item.id));
    const draft = skeletonDraft(skeleton, seeded, observed);
    try {
      this.store.commitChangeSet(
        {
          author: "system-architect@1",
          summary: "system skeleton",
          nodes: draft.nodes,
          edges: draft.edges,
        },
        this.now(),
      );
    } catch (error) {
      return [persistenceViolation(error)];
    }
    const report = await this.gate.run(this.store);
    const budget = wordBudgetViolation(skeleton);
    return dedupe([...(budget ? [budget] : []), ...report.blocking]);
  }

  private async complete(
    input: SynthesisInput,
    repairPass: number,
    violations: readonly ArchitectureViolation[],
    previousDraft: string,
  ): Promise<string> {
    return this.model.complete({
      attempt: "system-architect@1",
      step: repairPass,
      contractId: "system-architect@1",
      repairPass,
      violations,
      prompt: buildPrompt(input, repairPass, violations, previousDraft),
    });
  }

  private seed(input: SynthesisInput): void {
    const nodes: NodeDraft[] = [
      {
        id: PHASE0_FOUNDATION,
        kind: "feature",
        title: "Phase 0 foundation",
        text: "Shared foundation owner for locked skeleton contracts.",
        fields: {
          feature: PHASE0_FOUNDATION,
          basis: "derived",
          arch_role: "feature",
          owner: PHASE0_FOUNDATION,
        },
        ownerRole: PHASE0_FOUNDATION,
      },
    ];
    for (const decision of input.decisions) {
      nodes.push({
        id: decision.id,
        kind: "decision",
        title: decision.title,
        text: decision.text,
        fields: { feature: PHASE0_FOUNDATION, basis: decision.basis },
      });
    }
    for (const requirement of input.requirements) {
      nodes.push({
        id: requirement.id,
        kind: requirement.kind,
        title: requirement.title,
        text: requirement.text,
        fields: { feature: PHASE0_FOUNDATION, basis: requirement.basis },
      });
    }
    for (const fact of input.researchFacts) {
      nodes.push({
        id: fact.id,
        kind: "research_fact",
        title: fact.title,
        text: fact.text,
        fields: { feature: PHASE0_FOUNDATION, basis: "observed" },
      });
    }
    for (const rule of input.crossCuttingRules) {
      nodes.push({
        id: rule.id,
        kind: "rule",
        title: rule.id,
        text: rule.text,
        fields: {
          feature: PHASE0_FOUNDATION,
          basis: "explicit",
          system_rule: true,
          scope_predicate: rule.scope,
          check_kind: rule.checkKind,
        },
      });
    }
    for (const observed of input.observedSubsystems ?? []) {
      nodes.push({
        id: observed.id,
        kind: "arch_node",
        title: observed.path,
        text: observed.signature,
        fields: {
          feature: PHASE0_FOUNDATION,
          basis: "observed",
          arch_role: "module",
          canonical_name: observed.id,
          level: observed.level,
          path: observed.path,
          observed: true,
        },
      });
    }
    this.store.commitChangeSet(
      { author: "system-architect@1", summary: "seed discovery, requirements, and research", nodes },
      this.now(),
    );
  }
}

export function graphContradictionEngine(): { activeConflictCount(store: ArchitectureStore): number } {
  return { activeConflictCount: (store) => store.countContradicts() };
}

function persistenceViolation(error: unknown): ArchitectureViolation {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("names.kind") || message.includes("UNIQUE constraint failed: names")) {
    return violation("shadowed_name", message);
  }
  if (message.includes("FOREIGN KEY")) return violation("dangling_ref", message);
  return violation("schema_invalid", message);
}

function dedupe(violations: readonly ArchitectureViolation[]): ArchitectureViolation[] {
  const seen = new Set<string>();
  const unique: ArchitectureViolation[] = [];
  for (const item of violations) {
    const key = `${item.code}\u0000${item.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }
  return unique;
}

const SYSTEM_ARCHITECT_SCHEMA_GUIDE = [
  "Return strictly ONE JSON object (no markdown prose, no extra keys anywhere).",
  "Closed top-level schema (all 19 keys required unless returning honest blocked exit):",
  "{",
  '  "components": [{ "id": "component:id", "name": "short-name", "boundary": "text", "action": "keep" }],',
  '  "entities": [{ "id": "entity:Name", "table": "table_name", "fields": [{ "name": "col", "type": "text", "nullable": false }], "relations": [{ "target": "entity:Other", "kind": "references" }], "owner": "F-Feature" }],',
  '  "contracts": [{ "id": "contract:name", "producer": "F-Feature", "consumers": ["F-Other"], "schema": "text" }],',
  '  "rules": [{ "id": "rule:id", "text": "text", "scope_predicate": { "any": ["interactive_ui"], "all": [] }, "check_kind": "contract" }],',
  '  "conventions": ["non-blank convention string"],',
  '  "env_manifest": [{ "name": "ENV_VAR_NAME", "required": true, "description": "text" }],',
  '  "risks": [{ "id": "risk:id", "text": "text" }],',
  '  "topology": { "directories": ["src/core"], "packages": [{ "name": "app-web", "path": ".", "runtime": "browser" }] },',
  '  "stack": [{ "name": "TypeScript", "version": "5", "boundary": "text" }],',
  '  "auth": { "model": "text", "tenant": "text", "session": "text", "contract_id": "contract:auth-session" },',
  '  "feature_map": [{ "id": "F-Feature", "title": "text", "depends_on": [], "requirements": ["REQ-ID"], "owns": ["entity:Name"] }],',
  '  "seams": [{ "id": "seam:a-b", "from": "F-A", "to": "F-B", "contract_id": "contract:name" }],',
  '  "diagrams": [{ "id": "diagram:context", "kind": "context", "source": "flowchart LR\\n  A[User] --> B[App]" }],',
  '  "adrs": [{ "id": "adr:id", "title": "text", "choice": "text", "justified_by": ["<supplied decision or research id>"] }],',
  '  "events": [{ "id": "event:name", "name": "event.name", "owner": "F-Feature" }],',
  '  "routes": [{ "kind": "page_route", "value": "/", "owner": "F-Feature" }],',
  '  "error_envelope": "text",',
  '  "response_convention": "text",',
  '  "rewrites": []',
  "}",
  'Enums: components[].action is "keep" or "rewrite"; diagrams[].kind is "context", "data_flow", "sequence", or "state"; routes[].kind is "http_route" or "page_route".',
  'If genuinely missing a user decision, return ONLY: { "blocked": true, "reason": "text", "missing_ids": ["id"] }.',
  `Allowed TOUCHES_TAGS for rules[].scope_predicate.any/all: ${TOUCHES_TAGS.join(", ")}.`,
  "Strict invariants:",
  "- CLOSED SCHEMA: do NOT invent extra keys (e.g. no responsibility, description, mitigation, severity, layer, choice on stack, method, path, owner on contracts, implements/name on feature_map, statement on rules, edges on topology).",
  "- All id, table, owner, producer, consumers[], contract_id, from, to, event.name, env_manifest[].name, packages[].name, and justified_by[] values MUST NOT contain whitespace.",
  "- feature_map must be non-empty and acyclic; EVERY supplied requirement ID must appear in at least one feature_map[].requirements.",
  "- stack must be non-empty; topology.directories must be non-empty; diagrams must include both kind 'context' and kind 'data_flow' in valid Mermaid syntax (quote labels containing parentheses like A[\"User (Admin)\"]).",
  "- Each entity has exactly one owner (entity.owner == the single feature in feature_map listing it in owns, or omit owns). component.name must not duplicate entity.table.",
  "- Every entity.owner, contract.producer (or 'phase0-foundation'), contract.consumers[], seam.from, seam.to, event.owner, route.owner must resolve to a feature in feature_map (or 'phase0-foundation').",
  "- Every adr.justified_by must be non-empty and cite supplied decision or research IDs.",
].join("\n");

function buildPrompt(
  input: SynthesisInput,
  repairPass: number,
  violations: readonly ArchitectureViolation[],
  previousDraft: string,
): string {
  const lines = [
    "contract: system-architect@1",
    "Design a complete, thorough, cohesive, production-grade system architecture that faithfully implements every aspect of the user's product brief, settled decisions, requirements, and research facts.",
    "Define concrete normalized entities, typed contracts, realistic routes, domain events, env entries, risks, rules, and grounded ADRs.",
    "Keep feature_map an acyclic depends_on graph that implements every supplied requirement ID.",
    SYSTEM_ARCHITECT_SCHEMA_GUIDE,
    `mode: ${input.mode}`,
    "decisions:",
    ...input.decisions.map(
      (item) => `- ${item.id} (${item.basis}): ${item.title} — ${truncatePromptText(item.text, 1_200)}`,
    ),
    `requirements (${input.requirements.length}):`,
    ...input.requirements.map(
      (item) =>
        `- ${item.id} [${item.kind}]: ${truncatePromptText(item.title, 200)} — ${truncatePromptText(item.text, 800)}`,
    ),
    "research:",
    ...(input.researchFacts.length > 0
      ? input.researchFacts.map(
          (item) => `- ${item.id}: ${item.title} — ${truncatePromptText(item.text, 1_000)}`,
        )
      : ["- (none)"]),
    "rules:",
    ...(input.crossCuttingRules.length > 0
      ? input.crossCuttingRules.map(
          (item) =>
            `- ${item.id} [${item.checkKind}] scope=${JSON.stringify(item.scope)}: ${truncatePromptText(item.text, 600)}`,
        )
      : ["- (none)"]),
  ];
  if ((input.observedSubsystems ?? []).length > 0) {
    lines.push(
      `observed: ${(input.observedSubsystems ?? []).map((item) => `${item.id} ${item.level} ${item.path}`).join("; ")}`,
    );
  }
  if (repairPass > 0) {
    lines.push(`repair pass ${repairPass} of ${MAX_REPAIR_PASSES}`);
    lines.push(`violations: ${JSON.stringify(violations)}`);
    const prior = previousDraft.length > 40_000 ? previousDraft.slice(0, 40_000) : previousDraft;
    if (prior.trim().length > 0) {
      lines.push(
        "Repair ONLY the listed violations in your previous architecture JSON below. Preserve all valid components, entities, contracts, routes, events, ADRs, and diagrams — do not shrink or degrade the architecture.",
      );
      lines.push(prior);
    }
  }
  return lines.join("\n");
}

function truncatePromptText(value: string, maxChars: number): string {
  const singleLine = value.replace(/\s+/g, " ").trim();
  if (singleLine.length <= maxChars) return singleLine;
  return `${singleLine.slice(0, maxChars - 3)}...`;
}
