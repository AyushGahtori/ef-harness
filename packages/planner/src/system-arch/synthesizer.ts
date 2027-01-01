import { unweighedDecisions } from "./decision-records.js";
import { coverPlanOf, missingRisks } from "./risk-cover.js";
import {
  TOUCHES_TAGS,
  countSkeletonWords,
  parseArchitectOutput,
  wordBudgetViolation,
} from "./architect-schema.js";
import { DeterministicArchConsistencyGate } from "./consistency-gate.js";
import { quoteSkeletonDiagrams } from "./mermaid-syntax.js";
import { skeletonDraft } from "./persist-skeleton.js";
import { isSoftKeyCode, skeletonKeyViolations } from "./skeleton-keys.js";
import { countTokens } from "../slicer/tokens.js";
import { navPlan, navScreens } from "./nav.js";
import { withSessionRead } from "./session-read.js";
import { openScreens, withoutEmptyFeatures, withoutSignIn } from "./not-needed.js";
import { mergeFeatures, smallFeatures } from "./feature-size.js";
import { STARTER_HAS } from "../phase0/handlers.js";
import { fatalPrecheck, isFatal, sharedOwners } from "./precheck.js";
import { openReads, REFUSED_READ, withRefusedReads, withCallersThatCan } from "./protected-reads.js";
import { applyRepairResponse, unwrapDraft } from "./repair-response.js";
import {
  buildPlacementInstruction,
  mapDraftRequirements,
  placeRequirements,
  requirementAliases,
  type PlacedRequirement,
  type RequirementAliases,
} from "./requirement-aliases.js";
import { ArchitectureStore, openArchitectureStore, type NodeDraft } from "./state-db.js";
import {
  MAX_REPAIR_PASSES,
  PHASE0_FOUNDATION,
  type ArchitectModelPort,
  type ArchitectRequestKind,
  type ArchitectureViolation,
  type SettledRequirement,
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
  readonly onLog?: (level: "info" | "warn" | "error", msg: string, fields: Record<string, unknown>) => void;
}

export class SystemArchitectureSynthesizer {
  readonly store: ArchitectureStore;
  private readonly model: ArchitectModelPort;
  private readonly contradictions: { activeConflictCount(store: ArchitectureStore): number };
  private readonly now: () => number;
  private readonly onLog: SynthesizerOptions["onLog"];
  private readonly gate = new DeterministicArchConsistencyGate();

  constructor(options: SynthesizerOptions) {
    this.model = options.model;
    this.store = options.store ?? openArchitectureStore();
    this.contradictions = options.contradictions ?? graphContradictionEngine();
    this.now = options.now ?? (() => 1_700_000_000_000);
    this.onLog = options.onLog;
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
    // N3: the model sees short names; `input` keeps the real ids for the store and the checks.
    const names = requirementAliases(input);
    const ask = names.input;
    const seededDraft = input.initialDraftRaw?.trim() ?? "";
    let passes = seededDraft.length > 0 ? 1 : 0;
    let lastDraftRaw =
      seededDraft.length > 0
        ? await this.complete(ask, {
            kind: "synthesis",
            repairPass: 1,
            violations: forModel(input.initialViolations ?? [], names),
            instruction: buildSeededInstruction(
              forModel(input.initialViolations ?? [], names),
              mapDraftRequirements(seededDraft, names.toShort),
            ),
          })
        : await this.complete(ask, { kind: "synthesis", repairPass: 0, violations: [] });
    lastDraftRaw = unwrapDraft(lastDraftRaw);
    let baseDraft = isJsonObject(lastDraftRaw) ? lastDraftRaw : "";
    const dropped = new Set<string>();
    let skeleton: SystemSkeleton | null = null;
    let blocking: ArchitectureViolation[] = [];
    let stop = false;

    let split = new Map<string, string>();
    /** Parses one draft, maps the short names back and runs every check that can run. */
    const check = async (draft: string, first: boolean): Promise<void> => {
      const parsed = parseArchitectOutput(draft);
      if (parsed.kind === "blocked") {
        blocking = [...parsed.violations];
        skeleton = null;
        stop = true;
        return;
      }
      if (parsed.kind === "invalid") {
        // N4: report the content problems together with the shape problems, not one pass later.
        blocking = [...parsed.violations, ...unplacedInRawDraft(draft, input, names)];
        return;
      }
      this.logCleanups(parsed.cleanups);
      const mapped = withRealRequirements(parsed.skeleton, names, dropped);
      // The first draft is checked as written; a repaired one gets its diagram labels quoted first.
      skeleton = first ? mapped : quoteSkeletonDiagrams(mapped);
      if (input.mode !== "brownfield" && input.web !== false) skeleton = withPageFramework(skeleton);
      if (input.noSignIn) skeleton = withoutSignIn(skeleton);
      else if (skeleton.auth.model === "none") skeleton = openScreens(skeleton);
      // With a product plan every feature serves a capability of it, or owns something those need.
      if (input.product) skeleton = withoutEmptyFeatures(skeleton);
      // Kept merged in every pass, so a split feature is never stored; the architect is still told, and may redo it.
      split = input.product ? smallFeatures(skeleton) : new Map();
      skeleton = withCallersThatCan(withSessionRead(mergeFeatures(skeleton, split)));
      const fatal = fatalPrecheck(skeleton, input);
      if (first ? !fatal.some((item) => isFatal(item.code)) : fatal.length === 0) {
        const found = await this.persistAndCheck(skeleton, input);
        // Page links ride along with a repair that happens anyway; alone they cost no call, and code fills the menus.
        const pages = navPlan(navScreens(skeleton.screens ?? []), skeleton.contracts).problems;
        blocking = pages.length > 0 && found.some((item) => isRepairable(item.code)) ? [...found, violation("pages_unreachable", pages.join(" "))] : found;
        // Asked of new plans only: a draft made before the product plan existed is left as it is.
        if (input.product) blocking = [...blocking, ...unweighedDecisions(skeleton.adrs), ...missingRisks(coverPlanOf(skeleton))];
        if (split.size > 0) {
          const said = [...split].map(([part, home]) => `make ${part} part of ${home}`).join(", ");
          blocking = [...blocking, violation("feature_too_small", `A feature is an area with its own data or pages. These own no table and work only on another's data: ${said} (move their requirements, contracts, screens and seams there and remove them).`, [...split.keys()])];
        }
        const open = openReads(skeleton);
        if (open.length > 0) {
          blocking = [...blocking, violation("protected_read_open", `Only signed-in pages call ${open.map((item) => `${item.method ?? ""} ${item.route ?? item.id}`).join(", ")}: add the status 401 (without a sign-in) to each of these contracts, or call it from a public page too if strangers may read it.`, open.map((item) => item.id))];
        }
        // Asked about once; what the architect then keeps stays. Code cannot tell in every language what was asked for.
        const unasked = first && input.product ? unaskedByItself(skeleton, [...input.product, ...input.requirements.map((item) => item.text)].join("\n")) : [];
        if (unasked.length > 0) {
          blocking = [...blocking, violation("unasked_by_itself", `These promise something done by itself: ${unasked.join("; ")}. Keep one only if a line of the product plan asks for it, in whatever language it is written; otherwise take it out.`)];
        }
        return;
      }
      blocking = fatal;
      stop = !first;
    };

    await check(lastDraftRaw, true);

    let previous = blocking;
    let unchanged = 0;
    while (!stop && passes < MAX_REPAIR_PASSES && blocking.some((item) => isRepairable(item.code))) {
      passes += 1;
      lastDraftRaw = await this.repairDraft(ask, passes, forModel(blocking, names), baseDraft, skeleton);
      if (isJsonObject(lastDraftRaw)) baseDraft = lastDraftRaw;
      await check(lastDraftRaw, false);
      unchanged = signature(blocking) === signature(previous) ? unchanged + 1 : 0;
      // Stop when the same issues come back twice, or when a later pass no longer reduces them.
      if (unchanged >= 2 || (passes >= 2 && issueCount(blocking) >= issueCount(previous))) break;
      previous = blocking;
    }

    let placedByEf: PlacedRequirement[] = [];
    const draftSkeleton = skeleton as SystemSkeleton | null;
    if (!stop && draftSkeleton !== null && blocking.some((item) => item.code === "orphan_requirements")) {
      placedByEf = await this.placeLeftOvers(input, names, draftSkeleton, blocking, passes);
      if (placedByEf.length > 0) {
        const placed = withPlacements(draftSkeleton, placedByEf);
        skeleton = placed;
        blocking = await this.persistAndCheck(placed, input);
        lastDraftRaw = addPlacementsToDraft(lastDraftRaw, placedByEf, names);
      }
    }
    // Still not said after the repairs: code adds the refusal, so the built app is asked as a stranger.
    const unrefused = skeleton as SystemSkeleton | null;
    if (!stop && unrefused !== null && blocking.some((item) => item.code === "protected_read_open")) {
      const refused = withRefusedReads(unrefused);
      skeleton = refused;
      blocking = await this.persistAndCheck(refused, input);
      lastDraftRaw = addRefusalsToDraft(lastDraftRaw, openReads(unrefused));
    }
    if (dropped.size > 0) {
      this.onLog?.("warn", "architecture.requirements.unknown_names_removed", { names: [...dropped] });
    }

    // WP14: a missing product, quality, screen, operations or question key is repaired when possible, but
    // alone it never rejects the run; assemble prints "Not decided yet" and an open question for it.
    const hard = blocking.filter((item) => !isSoftKeyCode(item.code));
    const finalSkeleton = skeleton as SystemSkeleton | null;
    const accepted = hard.length === 0 && finalSkeleton !== null;
    const owners = finalSkeleton ? sharedOwners(finalSkeleton) : {};
    const wordCount = finalSkeleton ? countSkeletonWords(finalSkeleton) : 0;
    return {
      started: true,
      accepted,
      repairPasses: passes,
      wordCount,
      violations: hard,
      owners,
      diagnostic: accepted
        ? null
        : {
            contractId: "system-architect@1",
            repairPasses: passes,
            violations: hard,
            message: hard.map((item) => item.message).join(" "),
          },
      refusal: null,
      lastDraftRaw: mapDraftRequirements(mergedDraft(lastDraftRaw, split), (name) => names.toReal(name)),
      ...(placedByEf.length > 0 ? { placedByEf } : {}),
      ...(dropped.size > 0 ? { droppedRequirementRefs: [...dropped] } : {}),
    };
  }

  private logCleanups(cleanups: Readonly<Record<string, number>> | undefined): void {
    if (cleanups && Object.keys(cleanups).length > 0) {
      this.onLog?.("info", "architecture.draft.cleaned", { ...cleanups });
    }
  }

  /** One small call for the requirements no feature holds; shared words decide whatever it leaves out. */
  private async placeLeftOvers(
    input: SynthesisInput,
    names: RequirementAliases,
    skeleton: SystemSkeleton,
    blocking: readonly ArchitectureViolation[],
    passes: number,
  ): Promise<PlacedRequirement[]> {
    const orphans = new Set(blocking.filter((item) => item.code === "orphan_requirements").flatMap((item) => item.ids));
    const unplaced = input.requirements.filter((item) => orphans.has(item.id));
    if (unplaced.length === 0 || skeleton.feature_map.length === 0) return [];
    let reply = "";
    try {
      reply = await this.complete(names.input, {
        kind: "placement",
        repairPass: passes,
        violations: [],
        instruction: buildPlacementInstruction(unplaced, skeleton.feature_map, names.toShort),
      });
    } catch (error) {
      this.onLog?.("warn", "architecture.placement.call_failed", {
        reason: error instanceof Error ? error.message : String(error),
      });
    }
    const placed = placeRequirements(reply, unplaced, skeleton.feature_map, names.toShort);
    this.onLog?.("warn", "architecture.requirements.placed_by_ef", { count: placed.length });
    return placed;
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
    // An existing repository keeps its own sign-in; the ready-made way back is for apps EF sets up.
    const keys = skeletonKeyViolations(skeleton).filter((item) => input.mode !== "brownfield" || item.code !== "password_recovery_missing");
    return dedupe([...(budget ? [budget] : []), ...report.blocking, ...keys]);
  }

  private async complete(
    input: SynthesisInput,
    request: {
      readonly kind: ArchitectRequestKind;
      readonly repairPass: number;
      readonly violations: readonly ArchitectureViolation[];
      readonly instruction?: string;
    },
  ): Promise<string> {
    const synthesisInput = buildSynthesisInput(input);
    return this.model.complete({
      attempt: "system-architect@1",
      step: request.repairPass,
      contractId: "system-architect@1",
      repairPass: request.repairPass,
      violations: request.violations,
      kind: request.kind,
      synthesisInput,
      ...(request.instruction !== undefined ? { instruction: request.instruction } : {}),
      prompt: request.instruction === undefined ? synthesisInput : `${synthesisInput}\n${request.instruction}`,
    });
  }

  /**
   * One repair pass. The model is asked for a JSON Patch against its own last draft (already in the
   * conversation). A reply that cannot be used gets one corrected retry, then one full regeneration. A
   * reply that would cost a section or a feature is never taken: the base draft is kept.
   * Returns the full draft text.
   */
  private async repairDraft(
    input: SynthesisInput,
    repairPass: number,
    violations: readonly ArchitectureViolation[],
    baseDraft: string,
    skeleton: SystemSkeleton | null,
  ): Promise<string> {
    if (baseDraft === "") {
      return unwrapDraft(await this.regenerate(input, repairPass, violations, "the previous output was not a JSON object"));
    }
    let instruction = buildRepairInstruction(violations, repairPass, skeleton);
    let lastReason = "";
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const raw = await this.complete(input, { kind: "repair", repairPass, violations, instruction });
      const outcome = applyRepairResponse(raw, baseDraft);
      if (outcome.kind === "draft") return outcome.draft;
      lastReason = outcome.reason;
      instruction = buildPatchRetryInstruction(outcome.reason);
    }
    const regenerated = applyRepairResponse(await this.regenerate(input, repairPass, violations, lastReason), baseDraft);
    if (regenerated.kind === "draft") return regenerated.draft;
    this.onLog?.("warn", "architecture.repair.reply_refused", { repairPass, reason: regenerated.reason });
    return baseDraft;
  }

  private async regenerate(
    input: SynthesisInput,
    repairPass: number,
    violations: readonly ArchitectureViolation[],
    reason: string,
  ): Promise<string> {
    this.onLog?.("warn", "architecture.repair.full_regeneration", { repairPass, reason });
    return this.complete(input, {
      kind: "regenerate",
      repairPass,
      violations,
      instruction: buildRegenerationInstruction(violations, repairPass),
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
        fields: {
          feature: PHASE0_FOUNDATION,
          basis: requirement.basis,
          ...(requirement.scope !== undefined ? { scope: requirement.scope } : {}),
        },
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

/**
 * The requirement ids a `system-architect@1` prompt advertises: every `- <id>: ...` line of the
 * `requirements (N):` section, which includes the ids named on its `omitted (...)` line. It reads the same
 * layout `buildSynthesisInput` writes, so a consumer that answers the prompt cannot drift from the renderer.
 */
export function advertisedRequirementIds(prompt: string): string[] {
  const lines = prompt.split(/\r?\n/);
  const start = lines.findIndex((line) => /^requirements \(\d+\):$/.test(line));
  if (start < 0) return [];
  const stop = lines.indexOf("research:", start);
  const section = lines.slice(start + 1, stop < 0 ? lines.length : stop);
  const ids: string[] = [];
  for (const line of section) {
    const bullet = /^- (\S+?):(?: |$)/.exec(line);
    if (bullet?.[1]) ids.push(bullet[1]);
    const omitted = /^omitted \(\d+, [^)]*\): (.*)$/.exec(line);
    if (omitted?.[1]) {
      for (const id of omitted[1].split(",")) {
        const trimmed = id.trim();
        if (trimmed.length > 0) ids.push(trimmed);
      }
    }
  }
  return [...new Set(ids)];
}

/** Maps the model's names back to real ids. An unknown name is removed and noted, never guessed. */
function withRealRequirements(skeleton: SystemSkeleton, names: RequirementAliases, dropped: Set<string>): SystemSkeleton {
  return {
    ...skeleton,
    feature_map: skeleton.feature_map.map((feature) => ({
      ...feature,
      requirements: [
        ...new Set(
          feature.requirements.flatMap((name) => {
            const id = names.toReal(name);
            if (id === undefined) dropped.add(name);
            return id === undefined ? [] : [id];
          }),
        ),
      ],
    })),
  };
}

/** The requirements no feature lists, read from a draft whose shape is still wrong somewhere else. */
function unplacedInRawDraft(draft: string, input: SynthesisInput, names: RequirementAliases): ArchitectureViolation[] {
  let features: unknown;
  try {
    features = (JSON.parse(draft) as { feature_map?: unknown } | null)?.feature_map;
  } catch {
    return [];
  }
  if (!Array.isArray(features) || features.length === 0) return [];
  const listed = new Set<string>();
  for (const feature of features as { requirements?: unknown }[]) {
    if (!Array.isArray(feature?.requirements)) return [];
    for (const name of feature.requirements as unknown[]) {
      const id = typeof name === "string" ? names.toReal(name.trim()) : undefined;
      if (id !== undefined) listed.add(id);
    }
  }
  const missing = input.requirements
    .filter((item) => (item.scope ?? "in_scope") === "in_scope" && !listed.has(item.id))
    .map((item) => item.id)
    .sort();
  if (missing.length === 0) return [];
  return [violation("orphan_requirements", `orphan_requirements: [${missing.map((id) => `'${id}'`).join(", ")}]`, missing)];
}

/** Violations as the model should read them: its own short requirement names. */
function forModel(violations: readonly ArchitectureViolation[], names: RequirementAliases): ArchitectureViolation[] {
  return violations.map((item) => ({ ...item, message: names.shortenText(item.message), ids: item.ids.map(names.toShort) }));
}

/** Shape errors arrive joined in one message, so each part counts as one issue. */
function issueCount(violations: readonly ArchitectureViolation[]): number {
  return violations.reduce(
    (total, item) => total + (item.code === "schema_invalid" ? item.message.split("; ").length : Math.max(1, item.ids.length)),
    0,
  );
}

function signature(violations: readonly ArchitectureViolation[]): string {
  return violations.map((item) => `${item.code}:${item.message}`).sort().join("\n");
}

function withPlacements(skeleton: SystemSkeleton, placed: readonly PlacedRequirement[]): SystemSkeleton {
  return {
    ...skeleton,
    feature_map: skeleton.feature_map.map((feature) => ({
      ...feature,
      requirements: [
        ...feature.requirements,
        ...placed.filter((item) => item.feature === feature.id).map((item) => item.requirement),
      ],
    })),
  };
}

function addPlacementsToDraft(draft: string, placed: readonly PlacedRequirement[], names: RequirementAliases): string {
  try {
    const value = JSON.parse(draft) as { feature_map?: { id?: unknown; requirements?: unknown }[] };
    for (const feature of value.feature_map ?? []) {
      const extra = placed.filter((item) => item.feature === feature.id).map((item) => names.toShort(item.requirement));
      if (extra.length > 0) {
        feature.requirements = [...(Array.isArray(feature.requirements) ? (feature.requirements as unknown[]) : []), ...extra];
      }
    }
    return JSON.stringify(value);
  } catch {
    return draft;
  }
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

/** The draft as the design was stored: whoever reads it sees the merged features. */
function mergedDraft(draft: string, split: ReadonlyMap<string, string>): string {
  if (split.size === 0 || !isJsonObject(draft)) return draft;
  return JSON.stringify(mergeFeatures(JSON.parse(draft) as Parameters<typeof mergeFeatures>[0], split));
}

export const SYSTEM_ARCHITECT_SCHEMA_GUIDE = [
  "Return strictly ONE JSON object (no markdown prose, no extra keys anywhere).",
  "Closed top-level schema (19 required keys, the optional flows key, and product, quality_targets, screens, operations, open_questions, all required for a new plan unless returning honest blocked exit):",
  "{",
  '  "components": [{ "id": "component:id", "name": "short-name", "boundary": "text", "action": "keep" }],',
  '  "entities": [{ "id": "entity:Name", "table": "table_name", "fields": [{ "name": "col", "type": "text", "nullable": false, "unique": false, "default": "text", "enum": ["a", "b"], "max_length": 80, "references": { "table": "other", "column": "id", "on_delete": "cascade" } }], "relations": [{ "target": "entity:Other", "kind": "references" }], "owner": "F-Feature", "indexes": [{ "columns": ["col"], "unique": false }], "unique_together": [["col_a", "col_b"]], "append_only": false, "first_row": "contract:name", "state_machine": { "column": "status", "states": ["a", "b"], "transitions": [{ "from": "a", "to": "b", "trigger": "event", "guard": "condition" }] } }],',
  '  "contracts": [{ "id": "contract:name", "producer": "F-Feature", "consumers": ["F-Other"], "schema": "text", "method": "POST", "route": "/api/things", "request_type": "TypeScript type text", "response_type": "TypeScript type text", "statuses": [{ "code": 400, "error_code": "INVALID_INPUT", "when": "text" }] }],',
  '  "rules": [{ "id": "rule:id", "text": "text", "scope_predicate": { "any": ["interactive_ui"], "all": [] }, "check_kind": "contract" }],',
  '  "conventions": ["non-blank convention string"],',
  '  "env_manifest": [{ "name": "ENV_VAR_NAME", "required": true, "description": "text" }],',
  '  "risks": [{ "id": "risk:id", "text": "text", "impact": "text", "mitigation": "text", "owner_feature": "F-Feature", "covers": ["contract:name"] }],',
  '  "topology": { "directories": ["src/core"], "packages": [{ "name": "app-web", "path": ".", "runtime": "browser" }] },',
  '  "stack": [{ "name": "TypeScript", "version": "5", "boundary": "text" }],',
  '  "auth": { "model": "text", "tenant": "text", "session": "text", "contract_id": "contract:auth-session" },',
  '  "feature_map": [{ "id": "F-Feature", "title": "text", "depends_on": [], "requirements": ["R1", "R7"], "owns": ["entity:Name"] }],',
  '  "seams": [{ "id": "seam:a-b", "from": "F-A", "to": "F-B", "contract_id": "contract:name" }],',
  '  "diagrams": [{ "id": "diagram:context", "kind": "context", "source": "flowchart LR\\n  A[User] --> B[App]" }],',
  '  "adrs": [{ "id": "adr:id", "title": "text", "choice": "text", "justified_by": ["<supplied decision or research id>"], "other_options": [{ "option": "text", "why_not": "text" }], "worse": "text", "rethink_when": "text" }],',
  '  "events": [{ "id": "event:name", "name": "event.name", "owner": "F-Feature" }],',
  '  "routes": [{ "kind": "page_route", "value": "/", "owner": "F-Feature" }],',
  '  "error_envelope": "text",',
  '  "response_convention": "text",',
  '  "rewrites": [],',
  '  "flows": [{ "id": "flow:checkout", "title": "text", "steps": [{ "actor": "shopper", "action": "text", "contract": "contract:name", "entity": "entity:Name" }], "failure_modes": ["text"] }],',
  '  "product": { "problem": "text", "users": "text", "non_goals": ["text"] },',
  '  "quality_targets": [{ "name": "text", "value": "number with unit", "proved_by": "text" }],',
  '  "screens": [{ "route": "/swipe", "purpose": "text", "states": ["loading", "empty", "error", "ready"], "calls": ["contract:deck-list"], "owner": "F-Feature" }],',
  '  "operations": { "environments": ["text"], "deploy": "text", "logging": "text", "backup": "text", "rollback": "text" },',
  '  "open_questions": [{ "question": "text", "default": "text" }]',
  "}",
  "Prompt rules for the product keys: every list screen has a list endpoint in calls; anything that must happen once has a unique key or a processed-events table; every quality target says how it is proved (proved_by); do not invent facts, list them under open_questions with a default. Every screens[].calls entry must be a contract id above.",
  "All keys above except flows are required; every other key shown inside entities, fields, contracts and risks is optional but strongly preferred: give every status column an enum or a state_machine, every *_id column a references, every HTTP contract a method, route, response_type and statuses, and 2 or more flows for the main user journeys.",
  'Worked example (shape only): { "id": "entity:Order", "table": "orders", "owner": "F-Orders", "fields": [{ "name": "id", "type": "text", "nullable": false, "unique": true }, { "name": "user_id", "type": "text", "nullable": false, "references": { "table": "users", "column": "id", "on_delete": "restrict" } }, { "name": "status", "type": "text", "nullable": false, "default": "placed", "enum": ["placed", "paid", "refunded"] }], "relations": [{ "target": "entity:User", "kind": "references" }], "indexes": [{ "columns": ["user_id"] }], "state_machine": { "column": "status", "states": ["placed", "paid", "refunded"], "transitions": [{ "from": "placed", "to": "paid", "trigger": "payment.succeeded" }, { "from": "paid", "to": "refunded", "trigger": "refund.requested", "guard": "within 30 days" }] } } and { "id": "contract:create-order", "producer": "F-Orders", "consumers": ["F-Checkout"], "schema": "POST /api/orders creates an order", "method": "POST", "route": "/api/orders", "request_type": "{ itemId: string; quantity: number }", "response_type": "{ id: string; status: string }", "statuses": [{ "code": 201, "when": "created" }, { "code": 400, "error_code": "INVALID_INPUT", "when": "quantity below 1" }, { "code": 404, "error_code": "ITEM_NOT_FOUND", "when": "unknown itemId" }] }.',
  'Enums: components[].action is "keep" or "rewrite"; diagrams[].kind is "context", "data_flow", "sequence", or "state"; routes[].kind is "http_route" or "page_route".',
  'If genuinely missing a user decision, return ONLY: { "blocked": true, "reason": "text", "missing_ids": ["id"] }.',
  `Allowed TOUCHES_TAGS for rules[].scope_predicate.any/all: ${TOUCHES_TAGS.join(", ")}.`,
  "Strict invariants:",
  "- CLOSED SCHEMA: do NOT invent extra keys (e.g. no responsibility, description, severity, layer, choice on stack, path, owner on contracts, implements/name on feature_map, statement on rules, edges on topology).",
  "- All id, table, owner, producer, consumers[], contract_id, from, to, event.name, env_manifest[].name, packages[].name, and justified_by[] values MUST NOT contain whitespace.",
  "- feature_map must be non-empty and acyclic; EVERY supplied requirement ID must appear in at least one feature_map[].requirements.",
  "- stack must be non-empty; topology.directories must be non-empty; diagrams must include both kind 'context' and kind 'data_flow' in valid Mermaid syntax (quote labels containing parentheses like A[\"User (Admin)\"]).",
  "- Each entity has exactly one owner (entity.owner == the single feature in feature_map listing it in owns, or omit owns). component.name must not duplicate entity.table.",
  "- Every entity.owner, contract.producer (or 'phase0-foundation'), contract.consumers[], seam.from, seam.to, event.owner, route.owner must resolve to a feature in feature_map (or 'phase0-foundation').",
  "- Every adr.justified_by must be non-empty and cite supplied decision or research IDs.",
  "- risks: one for each address a stranger can write to and each table about people, ids in covers; also think of passwords over plain Wi-Fi, a lost data file, two people at once. A mitigation is done by a contract or screen, or starts \"Accepted:\" or \"The owner\". Promise no test or backup that nothing does.",
  "- Every adr has other_options (a real alternative, why not here), worse (what the choice costs this app) and rethink_when. None repeats the choice.",
].join("\n");

/**
 * Token budget per prompt section (whitespace tokens, as `countTokens` counts them). Over budget, whole
 * lowest-relevance items are dropped and their ids listed on an `omitted:` line; no item is cut mid-text.
 */
export const ARCHITECT_PROMPT_BUDGET = {
  decisions: 6_000,
  requirements: 9_000,
  research: 3_000,
  rules: 3_000,
} as const;

const BASIS_RANK: Readonly<Record<string, number>> = {
  explicit: 0,
  derived: 1,
  delegated: 1,
  observed: 2,
  defaulted: 3,
  proposed: 4,
};
const KIND_RANK: Readonly<Record<string, number>> = { spec_item: 0, rule: 0, journey: 1, edge_case: 2 };
/** Words of leading text two requirements must share to be listed under one header. */
const GROUP_KEY_WORDS = 3;
const MIN_SHARED_LEAD_WORDS = 2;

interface Entry {
  readonly id: string;
  readonly text: string;
  /** Lower is kept first when a section is over budget. */
  readonly rank: number;
  readonly order: number;
}

/** Keeps entries in their rank order until the budget is spent; returns what was kept and what was dropped. */
function fitBudget<E extends Entry>(entries: readonly E[], budget: number, costOf: (entry: E) => number): { kept: E[]; omitted: E[] } {
  const ranked = [...entries].sort((a, b) => a.rank - b.rank || a.order - b.order);
  const kept: E[] = [];
  const omitted: E[] = [];
  let used = 0;
  for (const entry of ranked) {
    const cost = costOf(entry);
    if (used + cost > budget && kept.length > 0) {
      omitted.push(entry);
      continue;
    }
    used += cost;
    kept.push(entry);
  }
  kept.sort((a, b) => a.order - b.order);
  omitted.sort((a, b) => a.order - b.order);
  return { kept, omitted };
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function omittedLine(omitted: readonly Entry[]): string[] {
  return omitted.length === 0
    ? []
    : [`omitted (${omitted.length}, still in scope; place each with the best-matching feature): ${omitted.map((entry) => entry.id).join(", ")}`];
}

function wordsOf(text: string): string[] {
  return text.length === 0 ? [] : text.split(" ");
}

/** The leading words every text starts with (case-sensitive, whole words). */
function commonLead(texts: readonly string[]): string[] {
  const split = texts.map(wordsOf);
  const first = split[0] ?? [];
  let length = first.length;
  for (const words of split.slice(1)) {
    let shared = 0;
    while (shared < length && shared < words.length && words[shared] === first[shared]) shared += 1;
    length = shared;
  }
  return first.slice(0, length);
}

/**
 * Requirements grouped by kind and subject. A group states its shared lead-in once in a header and then
 * lists `id: delta`. A title that only repeats the start of the text is not printed.
 */
export function buildRequirementSection(requirements: readonly SettledRequirement[], budget: number, whole = false): string[] {
  const entries = requirements.map((item, order): Entry & { kind: string } => {
    const text = oneLine(item.text);
    const title = oneLine(item.title);
    const body = title.length === 0 || text.startsWith(title) || title.startsWith(text) ? text : `${title} — ${text}`;
    return { id: item.id, text: body, kind: item.kind, rank: (KIND_RANK[item.kind] ?? 1) * 10 + (BASIS_RANK[item.basis] ?? 2), order };
  });
  const { kept, omitted } = fitBudget(entries, budget, (entry) => countTokens(entry.text) + 2);
  // A product plan's items are sentences with an order of their own: printed whole, as given.
  if (whole) return [...kept.map((entry) => `- ${entry.id}: ${entry.text}`), ...omittedLine(omitted)];
  const byKind = new Map<string, (Entry & { kind: string })[]>();
  for (const entry of kept) {
    const list = byKind.get(entry.kind) ?? [];
    list.push(entry);
    byKind.set(entry.kind, list);
  }
  const lines: string[] = [];
  for (const [kind, items] of byKind) {
    const groups = new Map<string, (Entry & { kind: string })[]>();
    for (const item of items) {
      const key = wordsOf(item.text).slice(0, GROUP_KEY_WORDS).join(" ");
      const list = groups.get(key) ?? [];
      list.push(item);
      groups.set(key, list);
    }
    const loose: (Entry & { kind: string })[] = [];
    for (const group of groups.values()) {
      const lead = group.length >= 2 ? commonLead(group.map((item) => item.text)) : [];
      if (lead.length < MIN_SHARED_LEAD_WORDS) {
        loose.push(...group);
        continue;
      }
      lines.push(`${kind} — ${group.length} items starting "${lead.join(" ")}":`);
      for (const item of group) lines.push(`- ${item.id}: ${wordsOf(item.text).slice(lead.length).join(" ") || "(as stated above)"}`);
    }
    if (loose.length > 0) {
      lines.push(`${kind} — other:`);
      loose.sort((a, b) => a.order - b.order);
      for (const item of loose) lines.push(`- ${item.id}: ${item.text}`);
    }
  }
  return [...lines, ...omittedLine(omitted)];
}

function buildListSection<T extends { readonly id: string }>(
  items: readonly T[],
  budget: number,
  render: (item: T) => string,
  rank: (item: T) => number,
): string[] {
  if (items.length === 0) return ["- (none)"];
  const entries = items.map((item, order): Entry => ({ id: item.id, text: render(item), rank: rank(item), order }));
  const { kept, omitted } = fitBudget(entries, budget, (entry) => countTokens(entry.text));
  return [...kept.map((entry) => entry.text), ...omittedLine(omitted)];
}

/**
 * The owner's answers apart from the ones EF chose, so the two are not read as equal facts. An answer that a question
 * does not apply says nothing to build and is left out; what the owner ruled out is its own line among theirs.
 */
function decisionLines(decisions: SynthesisInput["decisions"], product: boolean): string[] {
  const applies = decisions.filter((item) => oneLine(item.text) !== "not_applicable");
  const owners = applies.filter((item) => item.basis === "explicit");
  const chosen = applies.filter((item) => item.basis !== "explicit");
  const lines = (items: SynthesisInput["decisions"], budget: number): string[] =>
    buildListSection(
      items,
      budget,
      (item) => `- ${item.id} (${item.basis}): ${oneLine(item.title)} — ${oneLine(item.text)}`,
      (item) => BASIS_RANK[item.basis] ?? 2,
    );
  if (owners.length === 0 || chosen.length === 0) return lines(applies, ARCHITECT_PROMPT_BUDGET.decisions);
  const above = product ? "the product section and the owner's answers" : "the owner's answers";
  const first = lines(owners, ARCHITECT_PROMPT_BUDGET.decisions);
  return [
    "answered by the owner:",
    ...first,
    `chosen by EF because the owner did not say (${above} win where they differ):`,
    ...lines(chosen, Math.max(0, ARCHITECT_PROMPT_BUDGET.decisions - countTokens(first.join("\n")))),
  ];
}

/** The stable part of every request of one run: guide, decisions, requirements, research, rules. */
export function buildSynthesisInput(input: SynthesisInput): string {
  const lines = [
    "contract: system-architect@1",
    "Design a complete, thorough, cohesive, production-grade system architecture that faithfully implements every aspect of the user's product brief, settled decisions, requirements, and research facts.",
    "Define concrete normalized entities, typed contracts, realistic routes, domain events, env entries, risks, rules, and grounded ADRs.",
    "Keep feature_map an acyclic depends_on graph that implements every supplied requirement ID.",
    SYSTEM_ARCHITECT_SCHEMA_GUIDE,
    `mode: ${input.mode}`,
    ...(input.mode === "greenfield" ? [STARTER_HAS] : []),
    ...(input.product ? ["product:", ...input.product] : []),
    ...(input.noSignIn
      ? ['auth: nobody signs in in this app. Give "auth": { "model": "none", "reason": "..." } and design no sign-in, session or account route, table, feature or screen.']
      : []),
    "decisions:",
    ...decisionLines(input.decisions, input.product !== undefined),
    `requirements (${input.requirements.length}):`,
    ...buildRequirementSection(input.requirements, ARCHITECT_PROMPT_BUDGET.requirements, input.product !== undefined),
    "research:",
    ...buildListSection(
      input.researchFacts,
      ARCHITECT_PROMPT_BUDGET.research,
      (item) => `- ${item.id}: ${oneLine(item.title)} — ${oneLine(item.text)}`,
      () => 0,
    ),
    "rules:",
    ...buildListSection(
      input.crossCuttingRules,
      ARCHITECT_PROMPT_BUDGET.rules,
      (item) => `- ${item.id} [${item.checkKind}] scope=${JSON.stringify(item.scope)}: ${oneLine(item.text)}`,
      () => 0,
    ),
  ];
  if ((input.observedSubsystems ?? []).length > 0) {
    lines.push(
      `observed: ${(input.observedSubsystems ?? []).map((item) => `${item.id} ${item.level} ${item.path}`).join("; ")}`,
    );
    const authorized = (input.authorizedRewrites ?? []).map((item) => item.subsystemId);
    lines.push(
      authorized.length > 0
        ? `rewrite policy: observed subsystems are existing code; keep them unless the id is authorized for rewrite: ${authorized.join(", ")}`
        : "rewrite policy: observed subsystems are existing code; every one must stay action keep, build new work beside them",
    );
  }
  return lines.join("\n");
}

/** The same refusals in the draft's own text, which is what a later change starts from. */
function addRefusalsToDraft(draft: string, open: readonly { readonly id: string; readonly route?: string; readonly method?: string }[]): string {
  try {
    const parsed = JSON.parse(draft) as { contracts?: { id?: string; method?: string; route?: string; statuses?: unknown[] }[] };
    for (const contract of parsed.contracts ?? []) {
      if (open.some((item) => item.id === contract.id || (item.route === contract.route && item.method === contract.method))) contract.statuses = [...(contract.statuses ?? []), REFUSED_READ];
    }
    return JSON.stringify(parsed);
  } catch {
    return draft;
  }
}

/** Anything that already says what draws the pages or serves them. */
const DRAWS_PAGES = /\b(?:flutter|swiftui|swift|uikit|streamlit|gradio|tkinter|tauri|pyqt|pyside|gtk|kivy|winui|wpf|maui|avalonia|javafx|textual|ratatui|react|vite|next(?:\.js|js)?|vue|nuxt|svelte\w*|angular|preact|astro|remix|html|vanilla|htmx|express|fastify|koa|hono|nestjs|django|flask|rails|laravel|php|electron|expo)\b/i;

/** Words that also mean other things count only as the whole name of the product. */
const WHOLE_NAME = /^\s*(?:jetpack compose|compose multiplatform|solid|solid[ .-]?js|(?:java )?swing|(?:py)?qt ?\d*)\s*$/i;

/** A new app with screens whose stack names nothing to draw them would get no page at all: it gets the starter's own. */
export function withPageFramework(skeleton: SystemSkeleton): SystemSkeleton {
  const stack = skeleton.stack ?? [];
  // "HTML and CSS" says what a page is made of: beside an API it names nothing that draws the pages or serves them.
  const api = (skeleton.contracts ?? []).some((item) => String((item as { readonly route?: unknown }).route ?? "").startsWith("/"));
  const draws = stack.some((item) => WHOLE_NAME.test(item.name) || DRAWS_PAGES.test(api ? item.name.replace(/\b(?:html|css|vanilla)\b/gi, "") : item.name));
  if ((skeleton.screens ?? []).length === 0 || draws) return skeleton;
  return { ...skeleton, stack: [...stack, { name: "React", version: "18", boundary: "the pages, in the browser" }, { name: "Vite", version: "5", boundary: "serves the pages and builds them" }] };
}

/** Something that happens by itself or on a clock: it needs a task, and only the product plan asks for one. */
const BY_ITSELF = /\bevery \d+\s*(?:seconds?|minutes?|hours?)\b|\bauto(?:matic(?:ally)?)?[ -]?(?:refresh|reload|updat|back|sav|send)\w*|\bautomatically\b|\bpoll(?:s|ing)?\b|\b(?:at|on) (?:each|every) start(?:-?up)?\b|\b(?:nightly|daily|hourly|weekly)\b|\bon a (?:timer|schedule)\b|\bscheduled\b/i;

/** New data shown within a time needs a timer too; a page that answers within a time does not. */
const FRESH_WITHIN = /^(?=.*\b(?:fresh\w*|stale\w*|up[- ]to[- ]date|appears?|new (?:orders?|entries|items?|data))\b).*\bwithin \d+\s*(?:seconds?|minutes?|hours?)\b/is;
const byItself = (text: string): boolean => BY_ITSELF.test(text) || FRESH_WITHIN.test(text);

/** The risk plans, quality targets and backup lines that promise something done by itself, when no planned line does. */
export function unaskedByItself(skeleton: SystemSkeleton, planned: string): string[] {
  if (byItself(planned)) return [];
  return [...(skeleton.risks ?? []), ...(skeleton.quality_targets ?? []), ...(skeleton.operations ? [skeleton.operations.backup] : [])]
    .map((item) => JSON.stringify(item))
    .filter(byItself)
    .map((item) => item.slice(0, 200));
}

/** The volatile repair turn: violations plus a request for a patch, never the draft itself. */
export function buildRepairInstruction(
  violations: readonly ArchitectureViolation[],
  repairPass: number,
  skeleton: SystemSkeleton | null = null,
): string {
  const wrongName = violations.some((item) => NAME_CODES.has(item.code));
  return [
    `repair pass ${repairPass} of ${MAX_REPAIR_PASSES}`,
    `violations: ${JSON.stringify(violations)}`,
    ...(wrongName && skeleton !== null
      ? [
          `allowed names: ${JSON.stringify({
            features: skeleton.feature_map.map((item) => item.id),
            entities: skeleton.entities.map((item) => item.id),
            contracts: skeleton.contracts.map((item) => item.id),
          })}`,
        ]
      : []),
    'Reply with ONLY one JSON object { "patch": [ ... ] } holding RFC 6902 operations (add, remove, replace, move, copy, test) against your previous architecture JSON (the last full draft in this conversation).',
    "Touch only the paths the violations name. Do not resend the architecture and do not shrink or degrade anything that is already valid.",
  ].join("\n");
}

const NAME_CODES: ReadonlySet<string> = new Set([
  "dangling_ref",
  "flow_step_unresolved",
  "screen_call_unresolved",
  "column_reference_unknown",
  "dual_owner",
]);

function buildPatchRetryInstruction(reason: string): string {
  return [
    `Your patch could not be used: ${reason}`,
    'Reply again with ONLY one JSON object { "patch": [ ... ] } of RFC 6902 operations whose paths exist in your previous architecture JSON.',
  ].join("\n");
}

function buildRegenerationInstruction(violations: readonly ArchitectureViolation[], repairPass: number): string {
  return [
    `repair pass ${repairPass} of ${MAX_REPAIR_PASSES}: patching failed, so return the complete corrected architecture now.`,
    `violations: ${JSON.stringify(violations)}`,
    "Return ONE full JSON object matching system-architect@1 (not a patch) that fixes the violations. Preserve all valid components, entities, contracts, routes, events, ADRs, and diagrams.",
  ].join("\n");
}

function buildSeededInstruction(violations: readonly ArchitectureViolation[], draft: string): string {
  return [
    "repair pass 1 (seeded draft)",
    `violations: ${JSON.stringify(violations)}`,
    "Repair ONLY the listed violations in the architecture JSON below. Preserve all valid components, entities, contracts, routes, events, ADRs, and diagrams — do not shrink or degrade the architecture.",
    draft,
  ].join("\n");
}

function isJsonObject(text: string): boolean {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value);
  } catch {
    return false;
  }
}
