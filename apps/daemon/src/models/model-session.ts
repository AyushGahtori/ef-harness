import type { ConversationMessage, ReasoningEffort } from "@ef-harness/worker-loop";
import type { LiveThinkingStage } from "../diagnostics/live-activity.js";
import type { GatewayRole, GatewayTurnInput, GatewayTurnResult } from "./model-gateway.js";
import {
  compactHistoryCacheAware,
  layoutToTurn,
  snapshotText,
  type CacheAwareCompactionOptions,
  type CacheAwareCompactionResult,
  type PromptLayout,
} from "./prompt-layout.js";
import { waveLineageKey } from "./cache-policy.js";
import { shouldPrime } from "./cache-primer.js";
import { sha256Hex, type ModelSessionStore, type SessionRecord, type SessionTurn } from "./model-session-store.js";
import { promptTokensOf } from "./token-ledger.js";
import type { TaskProfile } from "./task-model-policy.js";

/** The one gateway method sessions need. */
export interface SessionGateway {
  completeRoleTurn(role: GatewayRole, input: GatewayTurnInput): Promise<GatewayTurnResult>;
  /** Whether a primer may be sent for `role`: per-token API routes only. Absent means never. */
  canPrimeCache?(role: GatewayRole): boolean;
  noteAnswerChecked?(input: { readonly projectId: string; readonly stage: string; readonly label: string; readonly problems: readonly string[] }): void;
}

export interface OpenSessionInput {
  readonly projectId: string;
  readonly stage: string;
  readonly key: string;
  /** The project revision L1 describes. A new revision means a new session. */
  readonly revision: string;
  readonly role: GatewayRole;
  /** L0 role system prompt. */
  readonly rolePrompt: string;
  /** L0 stage schema guide. */
  readonly stageGuide: string;
  /** L1 snapshot, serialized as canonical JSON. */
  readonly snapshot?: unknown;
  /** Optional T2 shared wave pack placed before per-task history. */
  readonly wavePack?: string;
  /** Optional wave identifier for `<projectId>:wave:<waveId>` lineage routing. */
  readonly waveId?: string;
  readonly promptVersion?: string;
}

export interface AskInput {
  readonly instruction: string;
  readonly taskProfile: TaskProfile;
  readonly effort?: ReasoningEffort;
  readonly maxOutputTokens?: number;
  readonly expectJson?: boolean;
  readonly taskId?: string;
  readonly feature?: string;
  readonly allowUnparsedJson?: boolean;
  readonly stage?: LiveThinkingStage;
  readonly activityLabel?: string;
  readonly part?: { readonly index: number; readonly total: number };
  readonly attempt?: number;
  readonly signal?: AbortSignal;
}

export interface RepairInput {
  readonly violations: readonly string[];
  readonly schemaId: string;
  readonly effort?: ReasoningEffort;
  readonly taskId?: string;
  readonly feature?: string;
  readonly stage?: LiveThinkingStage;
  readonly activityLabel?: string;
  readonly part?: { readonly index: number; readonly total: number };
  readonly attempt?: number;
  readonly signal?: AbortSignal;
}

export function roleHashOf(input: Pick<OpenSessionInput, "role" | "rolePrompt" | "stageGuide">): string {
  return sha256Hex([input.role, input.rolePrompt, input.stageGuide].join("\u0000"));
}

export function patchRepairInstruction(input: Pick<RepairInput, "violations" | "schemaId">): string {
  return [
    `Your previous output failed validation against ${input.schemaId}.`,
    "Violations:",
    ...input.violations.map((violation, index) => `${index + 1}. ${violation}`),
    "",
    'Reply with only a JSON object {"patch": [...]} holding RFC 6902 operations (add, remove, replace, move, copy, test).',
    "Touch only the failing paths. Do not repeat the parts of the output that are already valid.",
  ].join("\n");
}

/**
 * One append-only conversation with a model. L0 (role, guide) and L1 (snapshot) are fixed at
 * open time; every turn is persisted so a restarted process resends the same bytes.
 */
export class ModelSession {
  private chain: Promise<unknown> = Promise.resolve();

  private constructor(
    private readonly gateway: SessionGateway,
    private readonly store: ModelSessionStore,
    private readonly record: SessionRecord,
    private readonly spec: OpenSessionInput,
  ) {}

  /** Re-opens the open session with the same identity, or creates one. */
  static open(input: OpenSessionInput & { gateway: SessionGateway; store: ModelSessionStore }): ModelSession {
    const { gateway, store, ...spec } = input;
    const roleHash = roleHashOf(spec);
    const identity = {
      projectId: spec.projectId,
      stage: spec.stage,
      key: spec.key,
      revision: spec.revision,
      roleHash,
    };
    const record =
      store.findOpen(identity) ??
      store.create({
        ...identity,
        snapshotSha256: spec.snapshot === undefined ? null : sha256Hex(snapshotText({ revision: spec.revision, body: spec.snapshot })),
      });
    return new ModelSession(gateway, store, record, spec);
  }

  get id(): string {
    return this.record.id;
  }

  get key(): string {
    return this.record.key;
  }

  history(): SessionTurn[] {
    return this.store.listTurns(this.record.id);
  }

  /** The layout the next call would send, for a given volatile tail. */
  layout(
    volatile: readonly ConversationMessage[] = [],
    compaction?: CacheAwareCompactionOptions,
  ): PromptLayout {
    const rawHistory: ConversationMessage[] = this.history().map((turn) => ({ role: turn.role, text: turn.content }));
    const history = compaction ? compactHistoryCacheAware(rawHistory, compaction).messages : rawHistory;
    return {
      role: this.spec.rolePrompt,
      stageGuide: this.spec.stageGuide,
      ...(this.spec.snapshot === undefined
        ? {}
        : { snapshot: { revision: this.spec.revision, body: this.spec.snapshot } }),
      ...(this.spec.wavePack !== undefined ? { wavePack: this.spec.wavePack } : {}),
      history,
      volatile,
    };
  }

  /**
   * Computes a cache-aware T2 compaction of this session's history without mutating the
   * pinned prefix so the provider's prefix cache stays warm.
   */
  compactT2(options: CacheAwareCompactionOptions): CacheAwareCompactionResult {
    const rawHistory: ConversationMessage[] = this.history().map((turn) => ({ role: turn.role, text: turn.content }));
    return compactHistoryCacheAware(rawHistory, options);
  }

  /**
   * Stores this session's stable part (role, wave pack, history) in the provider's cache with one call that adds
   * nothing to the history and asks for one token of output. Sibling calls started afterwards read it. Resolves to
   * whether a primer was sent; a failure goes to `onFailure` and is otherwise ignored.
   */
  async primeCache(input: { readonly siblings: number; readonly onFailure?: (error: unknown) => void }): Promise<boolean> {
    try {
      const layout = this.layout([]);
      const turn = layoutToTurn(layout, { check: false });
      const sharedText = [turn.systemPrompt, turn.zone2, ...turn.messages.map((message) => message.text)].join("\n");
      const perTokenRoute = this.gateway.canPrimeCache?.(this.spec.role) === true;
      if (!shouldPrime({ siblings: input.siblings, sharedText, perTokenRoute })) return false;
      await this.gateway.completeRoleTurn(this.spec.role, {
        layout,
        lineageKey: this.lineageKey(),
        messages: [],
        taskProfile: { kind: "planning" },
        maxOutputTokens: 1,
        reasoningEffort: "off",
        cachePrimer: true,
        activityLabel: "cache primer",
      });
      return true;
    } catch (error) {
      input.onFailure?.(error);
      return false;
    }
  }

  /** Appends the instruction, calls the model, appends the answer, and records token and cache numbers. */
  ask(input: AskInput): Promise<GatewayTurnResult> {
    return this.serial(async () => {
      const result = await this.gateway.completeRoleTurn(this.spec.role, {
        layout: this.layout([{ role: "user", text: input.instruction }]),
        lineageKey: this.lineageKey(),
        messages: [],
        taskProfile: input.taskProfile,
        ...(input.expectJson === true ? { expectJson: true } : {}),
        ...(input.maxOutputTokens !== undefined ? { maxOutputTokens: input.maxOutputTokens } : {}),
        ...(input.effort !== undefined ? { reasoningEffort: input.effort } : {}),
        ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
        ...(input.feature !== undefined ? { feature: input.feature } : {}),
        ...(input.allowUnparsedJson === true ? { allowUnparsedJson: true } : {}),
        ...(input.stage !== undefined ? { stage: input.stage } : {}),
        ...(input.activityLabel !== undefined ? { activityLabel: input.activityLabel } : {}),
        ...(input.part !== undefined ? { part: input.part } : {}),
        ...(input.attempt !== undefined ? { attempt: input.attempt } : {}),
        ...(input.signal !== undefined ? { signal: input.signal } : {}),
        ...(this.spec.promptVersion !== undefined ? { promptVersion: this.spec.promptVersion } : {}),
      });
      // Both turns are written only after a successful call, so a failure leaves no dangling user turn.
      const promptVersion = this.spec.promptVersion;
      this.store.appendTurn(this.record.id, {
        role: "user",
        content: input.instruction,
        ...(promptVersion !== undefined ? { promptVersion } : {}),
      });
      const usage = result.usage;
      const promptTokens = promptTokensOf(result.provider, usage);
      this.store.appendTurn(this.record.id, {
        role: "assistant",
        content: result.text,
        ...(promptVersion !== undefined ? { promptVersion } : {}),
        inputTokens: promptTokens,
        cacheHitTokens: usage.cacheReadInputTokens,
        cacheMissTokens: Math.max(0, promptTokens - usage.cacheReadInputTokens),
        outputTokens: usage.outputTokens,
        reasoningTokens: usage.reasoningTokens,
      });
      return result;
    });
  }

  /**
   * Appends a context message and a fixed acknowledgement without calling the model, so forks made
   * afterwards share it as part of their prefix. Costs nothing and sends the same bytes on every run.
   */
  prime(text: string): void {
    const promptVersion = this.spec.promptVersion;
    this.store.appendTurn(this.record.id, { role: "user", content: text, ...(promptVersion !== undefined ? { promptVersion } : {}) });
    this.store.appendTurn(this.record.id, { role: "assistant", content: "Understood.", ...(promptVersion !== undefined ? { promptVersion } : {}) });
  }

  /** Continues this session with a request for a JSON Patch of only the failing paths. */
  repair(input: RepairInput): Promise<GatewayTurnResult> {
    // Asking for a repair is the verdict on the last answer: say so before the model is asked again.
    const fix = `fix ${String(input.violations.length)} ${input.violations.length === 1 ? "problem" : "problems"}`;
    this.gateway.noteAnswerChecked?.({
      projectId: this.record.projectId,
      stage: input.stage ?? this.spec.stage,
      label: input.activityLabel ?? input.feature ?? this.record.key,
      problems: input.violations,
    });
    return this.ask({
      instruction: patchRepairInstruction(input),
      taskProfile: { kind: "patch_repair" },
      expectJson: true,
      ...(input.effort !== undefined ? { effort: input.effort } : {}),
      ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
      ...(input.feature !== undefined ? { feature: input.feature } : {}),
      ...(input.stage !== undefined ? { stage: input.stage } : {}),
      activityLabel: input.activityLabel !== undefined ? `${input.activityLabel} · ${fix}` : fix,
      ...(input.part !== undefined ? { part: input.part } : {}),
      ...(input.attempt !== undefined ? { attempt: input.attempt } : {}),
      ...(input.signal !== undefined ? { signal: input.signal } : {}),
    });
  }

  /** A child that shares this session's whole history so far as its prefix. Children never see each other. */
  fork(key: string): ModelSession {
    const parentSeq = this.store.lastSeq(this.record.id);
    const identity = {
      projectId: this.record.projectId,
      stage: this.record.stage,
      key,
      revision: this.record.revision,
      roleHash: this.record.roleHash,
    };
    const existing = this.store.findOpen(identity);
    const reusable =
      existing !== undefined && existing.parentId === this.record.id && existing.parentSeq === parentSeq
        ? existing
        : undefined;
    const record =
      reusable ??
      this.store.create({
        ...identity,
        snapshotSha256: this.record.snapshotSha256,
        parentId: this.record.id,
        parentSeq,
      });
    return new ModelSession(this.gateway, this.store, record, this.spec);
  }

  /**
   * The cache key every call of this session family shares: `<projectId>:<root session id>`. A fork
   * inherits its root's key, so a provider that routes by key keeps parent and children on one cache.
   * The root id is persisted, so a restarted process asks for the same key and finds the cache warm.
   */
  lineageKey(): string {
    if (this.spec.waveId && this.spec.waveId.trim().length > 0) {
      return waveLineageKey(this.record.projectId, this.spec.waveId.trim());
    }
    let root = this.record;
    for (let depth = 0; depth < 32 && root.parentId !== null; depth += 1) {
      const parent = this.store.get(root.parentId);
      if (parent === undefined) break;
      root = parent;
    }
    return `${this.record.projectId}:${root.id}`;
  }

  close(): void {
    this.store.close(this.record.id);
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.chain.then(work, work);
    this.chain = next.catch(() => undefined);
    return next;
  }
}

/** Factory bound to a gateway and store, so stages never construct sessions by hand. */
export class ModelSessions {
  constructor(
    private readonly gateway: SessionGateway,
    private readonly store: ModelSessionStore,
  ) {}

  open(input: OpenSessionInput): ModelSession {
    return ModelSession.open({ ...input, gateway: this.gateway, store: this.store });
  }
}
