import { LocalSlicerPromotionStore } from "../rule-matching/ports/knowledge-packet-slicer.js";
import type { BandOverride, SlicerPromotionHook } from "../rule-matching/ports/knowledge-packet-slicer.js";
import { hashCanonical } from "./canonical.js";
import { BandTokenBudgeter, shouldPointer, type BudgetItem } from "./budget.js";
import { collectSlice } from "./collect.js";
import { OversizedMustTaskError, OversizedMustAutoSplitGuard } from "./guard.js";
import { BriefLayoutCompiler, type LayoutModel } from "./layout.js";
import { assertWorkerBriefPacket, buildWorkerBriefPacket } from "./packet.js";
import { RULE_CATALOG, type RuleSpec } from "./rules.js";
import { LocalSkillSelector } from "./skills.js";
import { compareText, countTokens, takeTokens } from "./tokens.js";
import {
  BROWNFIELD_CONVENTION_TOKEN_CAP,
  fieldString,
  includesFailureModes,
  KB_PULL_TOOL_IDS,
  LEVEL_BUDGETS,
  normalizeLevel,
  SWEEP_SYMBOL_MAP_TOKEN_CAP,
  tierForLevel,
  type BandedItem,
  type BandName,
  type BriefManifest,
  type CompiledBrief,
  type CompiledTaskBrief,
  type MustBandOversizeRefusal,
  type PinnedItem,
  type ProjectPrefix,
  type SkillRecord,
  type SliceBriefRequest,
  type SliceGraph,
  type SliceItem,
  type SliceNode,
  type SliceRequest,
  type TokenBreakdown,
  type WorkerLevel,
} from "./types.js";

export interface NodeVersionReader {
  getNodeAsOf(id: string, version: number): SliceNode | null;
}

export class KnowledgePacketSlicer implements SlicerPromotionHook {
  private readonly budgeter = new BandTokenBudgeter();
  private readonly guard = new OversizedMustAutoSplitGuard();
  private readonly layout = new BriefLayoutCompiler();
  private readonly skills = new LocalSkillSelector();
  private readonly promotions = new LocalSlicerPromotionStore();

  constructor(private readonly catalog: readonly RuleSpec[] = RULE_CATALOG) {}

  upsertBand(override: BandOverride): void {
    this.promotions.upsertBand(override);
  }

  compileTaskBrief(req: SliceBriefRequest): CompiledTaskBrief | MustBandOversizeRefusal {
    const level = normalizeLevel(req.tier ?? req.level ?? req.graph.level);
    const tier = tierForLevel(level);
    const request: SliceRequest = {
      level,
      project: req.project,
      ...(req.skills ? { skills: req.skills } : {}),
      ...(req.attemptId !== undefined ? { attemptId: req.attemptId } : {}),
      ...(req.role !== undefined ? { role: req.role } : {}),
      ...headerFields(req),
    };
    try {
      const brief = this.compile(req.graph, request);
      return {
        tier,
        level,
        text: brief.text,
        bands: {
          MUST: banded(brief.must, "MUST"),
          SHOULD: banded(brief.should, "SHOULD"),
          COULD: banded(brief.could, "COULD"),
        },
        brief,
      };
    } catch (error) {
      if (error instanceof OversizedMustTaskError) {
        const refusal: MustBandOversizeRefusal = {
          code: "MustBandOversizeRefusal",
          taskId: error.taskId,
          tier,
          level: error.level,
          mustTokens: error.mustTokens,
          ceiling: error.ceiling,
          attribution: error.attribution,
          recommendations: error.recommendations,
          summary: error.summary,
        };
        return refusal;
      }
      throw error;
    }
  }

  compile(graph: SliceGraph, request: SliceRequest): CompiledBrief {
    const level = normalizeLevel(request.level ?? graph.level);
    const collected = collectSlice(graph, this.catalog);
    const promoted = this.applyPromotions(
      collected.items,
      request.project.projectId,
      collected.effectiveTags,
      graph.epoch,
    );
    let must = promoted.filter((item) => item.band === "must");
    // The task detail is part of MUST for layout, but it never decides a split recommendation:
    // the refusal guard sees the plan facts only, and the detail yields below if the brief is too long.
    const refusal = this.guard.inspect({
      taskId: graph.taskId,
      level,
      sources: must.filter((item) => !item.kind.startsWith("task_")).map((item) => ({ id: item.id, title: item.title, tokens: countTokens(item.text) })),
    });
    if (refusal) throw refusal;

    const role = request.role ?? fieldString(graph.nodes.find((node) => node.id === graph.taskId)?.fields ?? {}, "role") ?? "leaf-worker";
    const selected = this.skills.selectForTask({
      role,
      touches: collected.effectiveTags,
      skills: request.skills ?? [],
    });
    const shouldPool = [
      ...promoted.filter((item) => item.band === "should"),
      ...selected.selected.map((skill) => skillItem(skill)),
      ...(includesFailureModes(level) ? failureItems(graph, must) : []),
    ];
    const featureCould = promoted.filter((item) => item.band === "could");
    const baseCould = [...toolItems(), ...featureCould];
    const headers = headerFields(request);
    const baseTokens = countTokens(this.render(level, request.project, collected, must, [], baseCould, headers));
    const budget = this.budgeter.remainingShouldBudget(level, baseTokens);
    const ranked = shouldPool.map((item) => ({ item, budget: budgetOf(item) }));
    const trimmed = this.budgeter.trimShould(
      ranked.map((row) => row.budget),
      budget,
    );
    let kept = trimmed.kept.flatMap((entry) => {
      const source = ranked.find((row) => row.budget.id === entry.id);
      if (!source) return [];
      return [applyExcerpt(source.item, entry)];
    });
    let dropped = trimmed.trimmed.flatMap((entry) => {
      const source = ranked.find((row) => row.budget.id === entry.id);
      return source ? [source.item] : [];
    });
    let could = mergeCould(baseCould, dropped);
    let text = this.render(level, request.project, collected, must, kept, could, headers);
    while (countTokens(text) > LEVEL_BUDGETS[level].targetMax && kept.length > 0) {
      const removed = kept[kept.length - 1];
      if (!removed) break;
      kept = kept.slice(0, -1);
      dropped = [...dropped, removed];
      could = mergeCould(baseCould, dropped);
      text = this.render(level, request.project, collected, must, kept, could, headers);
    }
    let total = countTokens(text);
    // The app's rules stand in front of every task and grow with the app; no split makes them smaller. So the level's
    // ceiling holds for the task's own text, and the largest level's ceiling for everything together.
    const tooLong = (): boolean => {
      const ceiling = LEVEL_BUDGETS[level].hardCeiling;
      return total > ceiling && (total - this.layout.regions(text).prefix > ceiling || total > LEVEL_BUDGETS.principal.hardCeiling);
    };
    // Steps and edge cases are never trimmed; the invariant rule text and handoffs are the first to go.
    for (const kind of ["task_handoffs", "task_invariants"]) {
      if (!tooLong()) break;
      if (!must.some((item) => item.kind === kind)) continue;
      must = must.filter((item) => item.kind !== kind);
      text = this.render(level, request.project, collected, must, kept, could, headers);
      total = countTokens(text);
    }
    if (tooLong()) {
      const overflow = this.guard.inspect({
        taskId: graph.taskId,
        level,
        sources: [...must.map((item) => ({ id: item.id, title: item.title, tokens: countTokens(item.text) })), { id: "rendered", title: "rendered", tokens: total }],
      });
      throw overflow ?? new Error(`compiled brief exceeds the ${level} hard ceiling`);
    }
    const regions = this.layout.regions(text);
    const breakdown: TokenBreakdown = {
      prefix: regions.prefix,
      start: regions.start,
      middle: regions.middle,
      end: regions.end,
      must: this.budgeter.bandTokens(must),
      should: this.budgeter.bandTokens(kept),
      could: this.budgeter.bandTokens(could),
      total,
    };
    const included = [...must, ...kept];
    const manifest = this.manifest({
      graph,
      request,
      level,
      goal: collected.goal,
      writeScope: collected.writeScope,
      readScope: collected.readScope,
      included,
      trimmed: dropped,
      could,
      breakdown,
      text,
    });
    const packet = buildWorkerBriefPacket({
      level,
      must,
      should: kept,
      could,
      taskId: graph.taskId,
      attemptId: request.attemptId ?? null,
      epoch: graph.epoch,
      briefVersion: graph.nodes.find((node) => node.id === graph.taskId)?.version ?? 1,
      baseBranch: graph.baseBranch,
      baseCommit: graph.baseCommit,
      goal: collected.goal,
      writeScope: collected.writeScope,
      readScope: collected.readScope,
      hiddenChecks: collected.hiddenChecks,
    });
    assertWorkerBriefPacket(packet);
    return {
      level,
      text,
      manifest,
      packet,
      leaks: collected.leaks,
      must,
      should: kept,
      could,
      trimmed: dropped,
      effectiveTags: collected.effectiveTags,
      matchedRuleIds: must.filter((item) => item.kind === "rule").map((item) => item.id),
    };
  }

  reconstruct(reader: NodeVersionReader, manifest: BriefManifest): string {
    const must: SliceItem[] = [];
    const should: SliceItem[] = [];
    const could: SliceItem[] = [];
    for (const pinned of manifest.pinnedItems) {
      const item = materialize(reader, pinned);
      if (item.band === "must") must.push(item);
      else if (item.band === "should") should.push(item);
      else could.push(item);
    }
    return this.layout.compile({
      level: manifest.level,
      project: manifest.project,
      goal: manifest.goal,
      writeScope: manifest.writeScope,
      readScope: manifest.readScope,
      must,
      should,
      could,
    });
  }

  private applyPromotions(
    items: readonly SliceItem[],
    projectId: string,
    tags: readonly string[],
    waveIndex: number,
  ): readonly SliceItem[] {
    return items.map((item) => {
      const override = this.promotions.overrideFor(projectId, item.id, tags, waveIndex);
      if (!override || item.sealed) return item;
      const band = override.band === "MUST" ? "must" : "should";
      if (band === item.band) return item;
      return { ...item, band };
    });
  }

  private render(
    level: WorkerLevel,
    project: ProjectPrefix,
    collected: { goal: string; writeScope: readonly string[]; readScope: readonly string[] },
    must: readonly SliceItem[],
    should: readonly SliceItem[],
    could: readonly SliceItem[],
    headers: HeaderFields,
  ): string {
    const model: LayoutModel = {
      level,
      project,
      goal: collected.goal,
      writeScope: collected.writeScope,
      readScope: collected.readScope,
      must,
      should,
      could,
      ...headers,
    };
    return this.layout.compile(model);
  }

  private manifest(input: {
    readonly graph: SliceGraph;
    readonly request: SliceRequest;
    readonly level: WorkerLevel;
    readonly goal: string;
    readonly writeScope: readonly string[];
    readonly readScope: readonly string[];
    readonly included: readonly SliceItem[];
    readonly trimmed: readonly SliceItem[];
    readonly could: readonly SliceItem[];
    readonly breakdown: TokenBreakdown;
    readonly text: string;
  }): BriefManifest {
    const pinnedItems = [...input.included.map((item) => pin(item)), ...input.could.map((item) => pin(item))];
    const nodeVersions: Record<string, number> = {};
    const nodeHashes: Record<string, string> = {};
    for (const item of input.included) {
      nodeVersions[item.id] = item.version;
      nodeHashes[item.id] = item.contentHash;
    }
    const skills = input.included
      .filter((item) => item.kind === "skill")
      .map((item) => ({ id: item.id, sha256: item.contentHash }))
      .sort((left, right) => compareText(left.id, right.id));
    const nodes = input.included
      .map((item) => ({ contentHash: item.contentHash, id: item.id, version: item.version }))
      .sort((left, right) => compareText(left.id, right.id));
    const sliceSha256 = hashCanonical({
      level: input.level,
      nodes,
      skills,
      taskId: input.graph.taskId,
    });
    return {
      includedNodeIds: [...input.included.map((item) => item.id)].sort(compareText),
      trimmedShouldIds: [...input.trimmed.map((item) => item.id)].sort(compareText),
      couldIndexIds: [...input.could.map((item) => item.id)].sort(compareText),
      tokenBreakdown: input.breakdown,
      sliceSha256,
      level: input.level,
      taskId: input.graph.taskId,
      nodeVersions,
      nodeHashes,
      pinnedItems,
      project: input.request.project,
      writeScope: input.writeScope,
      readScope: input.readScope,
      goal: input.goal,
      briefText: input.text,
      attemptId: input.request.attemptId ?? null,
    };
  }
}

function materialize(reader: NodeVersionReader, pinned: PinnedItem): SliceItem {
  let title = pinned.title;
  let text = pinned.text ?? "";
  if (!pinned.synthetic && !pinned.excerpt) {
    const node = reader.getNodeAsOf(pinned.id, pinned.version);
    if (!node) throw new Error(`missing pinned node ${pinned.id}@${pinned.version}`);
    if (node.contentHash !== pinned.contentHash) {
      throw new Error(`pinned hash mismatch for ${pinned.id}@${pinned.version}`);
    }
    title = node.title;
    text = node.text;
  }
  return {
    id: pinned.id,
    kind: pinned.kind,
    title,
    text,
    band: pinned.band,
    version: pinned.version,
    contentHash: pinned.contentHash,
    reasons: pinned.reasons,
    relevance: pinned.relevance,
    contractRole: pinned.contractRole,
    synthetic: pinned.synthetic,
    pointer: pinned.pointer,
    excerpt: pinned.excerpt,
    sealed: false,
  };
}

function pin(item: SliceItem, band: SliceItem["band"] = item.band): PinnedItem {
  return {
    id: item.id,
    kind: item.kind,
    title: item.title,
    band,
    version: item.version,
    contentHash: item.contentHash,
    reasons: item.reasons,
    relevance: item.relevance,
    contractRole: item.contractRole,
    synthetic: item.synthetic || item.excerpt,
    pointer: item.band === "should" && band === "could" ? shouldPointer(item) : item.pointer,
    excerpt: item.excerpt,
    text: item.text,
  };
}

function budgetOf(item: SliceItem): BudgetItem {
  return {
    id: item.id,
    kind: item.kind,
    relevance: item.relevance,
    text: item.text,
    tokens: countTokens(item.text),
  };
}

function applyExcerpt(item: SliceItem, budget: BudgetItem): SliceItem {
  if (budget.text === item.text) return item;
  return { ...item, text: budget.text, excerpt: true };
}

function skillItem(skill: SkillRecord): SliceItem {
  return {
    id: skill.skillId,
    kind: "skill",
    title: skill.skillId,
    text: skill.text,
    band: "should",
    version: 1,
    contentHash: skill.sha256,
    reasons: ["vetted-skill"],
    relevance: 80,
    contractRole: null,
    synthetic: true,
    pointer: null,
    excerpt: false,
    sealed: false,
  };
}

function failureItems(graph: SliceGraph, must: readonly SliceItem[]): SliceItem[] {
  const items: SliceItem[] = [];
  for (const item of must) {
    if (item.kind !== "contract" && item.kind !== "entity" && item.kind !== "endpoint") continue;
    const node = graph.nodes.find((candidate) => candidate.id === item.id);
    const text = node ? fieldString(node.fields, "failureModes") : null;
    if (!text) continue;
    items.push({
      ...item,
      id: `${item.id}#failure`,
      kind: "failure_mode",
      band: "should",
      text,
      relevance: 70,
      contractRole: null,
      synthetic: true,
      pointer: null,
      excerpt: false,
      sealed: false,
    });
  }
  return items;
}

function toolItems(): SliceItem[] {
  return KB_PULL_TOOL_IDS.map((id) => ({
    id,
    kind: "tool",
    title: id,
    text: "",
    band: "could" as const,
    version: 1,
    contentHash: hashCanonical({ id }),
    reasons: ["pull-catalog"],
    relevance: 0,
    contractRole: null,
    synthetic: true,
    pointer: id,
    excerpt: false,
    sealed: false,
  }));
}

interface HeaderFields {
  readonly brownfieldConventions?: string;
  readonly recentSweepSymbolMap?: string;
}

function headerFields(source: {
  readonly brownfieldConventions?: string;
  readonly recentSweepSymbolMap?: string;
}): HeaderFields {
  const brownfield = cappedHeader(source.brownfieldConventions, BROWNFIELD_CONVENTION_TOKEN_CAP);
  const sweep = cappedHeader(source.recentSweepSymbolMap, SWEEP_SYMBOL_MAP_TOKEN_CAP);
  return {
    ...(brownfield ? { brownfieldConventions: brownfield } : {}),
    ...(sweep ? { recentSweepSymbolMap: sweep } : {}),
  };
}

function cappedHeader(value: string | undefined, max: number): string {
  if (value === undefined) return "";
  return takeTokens(value, max);
}

function banded(items: readonly SliceItem[], band: BandName): BandedItem[] {
  return items.map((item) => ({ ...item, band }));
}

function mergeCould(base: readonly SliceItem[], trimmed: readonly SliceItem[]): SliceItem[] {
  const pointers = trimmed.map((item) => ({
    ...item,
    band: "could" as const,
    text: "",
    pointer: shouldPointer(item),
    sealed: false,
  }));
  const merged = [...base, ...pointers];
  const seen = new Set<string>();
  const unique: SliceItem[] = [];
  for (const item of merged) {
    const key = item.pointer ?? item.id;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }
  return unique;
}
