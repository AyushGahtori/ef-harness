import { randomUUID } from "node:crypto";
import type { ContextKind } from "@ef-harness/shared-contracts";
import { contextKindForNode, KNOWLEDGE_FALLBACK_KIND } from "../swarm/swarm-identity.js";

/** A builder started a knowledge-base call (`kb.search`, `kb.get`). `requestId` is unique per call. */
export interface KnowledgeRequestNotice {
  readonly requestId: string;
  readonly taskId: string;
  readonly topic: string;
}

/** The same call ended. `itemIds` are the node ids the builder received; empty when the call failed. */
export interface KnowledgeDeliverNotice {
  readonly requestId: string;
  readonly taskId: string;
  readonly itemIds: readonly string[];
  readonly kind: ContextKind;
}

/** Observes a builder's knowledge-base calls for the Reef. Implementations must not throw. */
export interface KnowledgeCallObserver {
  onRequest(notice: KnowledgeRequestNotice): void;
  onDeliver(notice: KnowledgeDeliverNotice): void;
}

export interface KnowledgeCallScope {
  readonly taskId: string;
  readonly topic: string;
}

/**
 * Runs one knowledge-base call with its request and deliver notices around it.
 *
 * The deliver always fires exactly once: with the node ids the call returned on success, and with no ids when
 * the call throws. The error is rethrown unchanged, so the worker still sees the failure. A request that never
 * gets a deliver would leave the Reef waiting, so the failure path is part of the contract.
 */
export async function observeKnowledgeCall<T>(
  observer: KnowledgeCallObserver | undefined,
  scope: KnowledgeCallScope,
  run: () => Promise<{ readonly value: T; readonly output: unknown }>,
): Promise<T> {
  if (observer === undefined) return (await run()).value;
  const requestId = `kb:${scope.taskId}:${randomUUID()}`;
  observer.onRequest({ requestId, taskId: scope.taskId, topic: scope.topic });
  let delivered = false;
  const deliver = (itemIds: readonly string[], kind: ContextKind): void => {
    if (delivered) return;
    delivered = true;
    observer.onDeliver({ requestId, taskId: scope.taskId, itemIds, kind });
  };
  try {
    const outcome = await run();
    const found = knowledgeOutcome(outcome.output);
    deliver(found.itemIds, found.kind);
    return outcome.value;
  } catch (error) {
    deliver([], KNOWLEDGE_FALLBACK_KIND);
    throw error;
  }
}

/**
 * Wraps a knowledge port (the `kb` port of the native worker driver) so each `call` is observed. The port's
 * behaviour is unchanged; without an observer it is returned as is.
 */
export function observeKnowledgePort<T extends { readonly output?: unknown }>(
  observer: KnowledgeCallObserver | undefined,
  scope: { readonly taskId: string },
  port: { call(name: string, args: Record<string, unknown>): Promise<T> },
): { call(name: string, args: Record<string, unknown>): Promise<T> } {
  if (observer === undefined) return port;
  return {
    call: (name, args) =>
      observeKnowledgeCall(observer, { taskId: scope.taskId, topic: knowledgeTopic(name, args) }, async () => {
        const value = await port.call(name, args);
        return { value, output: value.output };
      }),
  };
}

/** The node ids and the dominant kind of a knowledge call's tool output (`{ query, rows: [{ id, kind, ... }] }`). */
export function knowledgeOutcome(output: unknown): { readonly itemIds: string[]; readonly kind: ContextKind } {
  const itemIds: string[] = [];
  const kinds: ContextKind[] = [];
  for (const row of parseRows(output)) {
    if (typeof row.id === "string" && row.id.length > 0) {
      itemIds.push(row.id);
      kinds.push(contextKindForNode(row.kind));
    }
  }
  return { itemIds, kind: mostFrequent(kinds) ?? KNOWLEDGE_FALLBACK_KIND };
}

/** A short human topic for the request: the tool name and what it was asked for. */
export function knowledgeTopic(name: string, args: Record<string, unknown>): string {
  const query = typeof args.query === "string" ? args.query.trim() : "";
  const id = typeof args.id === "string" ? args.id.trim() : "";
  const target = query.length > 0 ? query : id;
  return target.length > 0 ? `${name}: ${target}` : name;
}

function parseRows(output: unknown): Array<Record<string, unknown>> {
  if (typeof output !== "string") return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return [];
  }
  if (typeof parsed !== "object" || parsed === null) return [];
  const rows = (parsed as { rows?: unknown }).rows;
  if (!Array.isArray(rows)) return [];
  return rows.filter((row): row is Record<string, unknown> => typeof row === "object" && row !== null);
}

function mostFrequent(kinds: readonly ContextKind[]): ContextKind | undefined {
  const counts = new Map<ContextKind, number>();
  for (const kind of kinds) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  let best: ContextKind | undefined;
  let bestCount = 0;
  for (const [kind, count] of counts) {
    if (count > bestCount) {
      best = kind;
      bestCount = count;
    }
  }
  return best;
}
