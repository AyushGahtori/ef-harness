/** Module-level helpers shared by the spec expansion stage and its modules. */

import { type ProjectStateDb } from "@ef-harness/db";
import { ReadinessCalculator } from "@ef-harness/discovery";
import {
  type ArchitecturalConstraint,
  type ContradictionCheckModel,
  type SettledBasis,
} from "@ef-harness/spec-expansion";
import type { ParsedDecisionInfo } from "./spec-expansion-stage.js";

const VALID_SETTLED_BASES = new Set<string>([
  "explicit",
  "derived",
  "delegated",
  "defaulted",
  "observed",
]);

export const QUIET_CONTRADICTION_MODEL: ContradictionCheckModel = {
  checkBatch: () => [],
};

export function hasValidDecisionBasis(decision: ParsedDecisionInfo): boolean {
  if (decision.status === "deferred") return true;
  if (decision.status !== "settled") return false;
  if (decision.rawBasis === null || !VALID_SETTLED_BASES.has(decision.rawBasis)) return false;
  if (decision.value === null || decision.value.trim().length === 0) return false;
  return true;
}

export function toRecordedSettledBasis(rawBasis: string | null): SettledBasis {
  if (rawBasis === "explicit" || rawBasis === "derived" || rawBasis === "delegated") {
    return rawBasis;
  }
  return "derived";
}

export function featureNodeId(workItemId: string): string {
  const sanitized = workItemId
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return `feature.${sanitized || "project"}`;
}

export function parseConstraintsList(value: unknown): ArchitecturalConstraint[] {
  if (!Array.isArray(value)) return [];
  const out: ArchitecturalConstraint[] = [];
  for (const item of value) {
    const rec = asRecord(item);
    if (!rec || typeof rec.kind !== "string") continue;
    if (rec.kind === "assert" && typeof rec.nodeId === "string" && typeof rec.value === "boolean") {
      out.push({ kind: "assert", nodeId: rec.nodeId, value: rec.value });
    } else if (
      rec.kind === "implies" &&
      typeof rec.from === "string" &&
      typeof rec.to === "string"
    ) {
      out.push({ kind: "implies", from: rec.from, to: rec.to });
    } else if (
      rec.kind === "conflicts" &&
      typeof rec.left === "string" &&
      typeof rec.right === "string"
    ) {
      out.push({ kind: "conflicts", left: rec.left, right: rec.right });
    } else if ((rec.kind === "exactly_one" || rec.kind === "nand") && Array.isArray(rec.nodeIds)) {
      const nodeIds = rec.nodeIds.filter((v): v is string => typeof v === "string");
      if (nodeIds.length > 0) {
        out.push(
          rec.kind === "exactly_one" ? { kind: "exactly_one", nodeIds } : { kind: "nand", nodeIds },
        );
      }
    }
  }
  return out;
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

type ReadinessDbLike = ConstructorParameters<typeof ReadinessCalculator>[0];

export function withReadinessShim<T>(stateDb: ProjectStateDb, fn: (db: ReadinessDbLike) => T): T {
  const shim = {
    prepare(sql: string) {
      const stmt = stateDb.writer.prepare(sql);
      return {
        get(...args: readonly unknown[]) {
          const bound = bindShimArgs(args);
          return bound !== undefined ? stmt.get(bound as never) : stmt.get();
        },
        all(...args: readonly unknown[]) {
          const bound = bindShimArgs(args);
          return bound !== undefined ? stmt.all(bound as never) : stmt.all();
        },
        run(...args: readonly unknown[]) {
          const bound = bindShimArgs(args);
          return bound !== undefined ? stmt.run(bound as never) : stmt.run();
        },
      };
    },
    exec(sql: string) {
      stateDb.writer.exec(sql);
    },
  };
  return fn(shim as unknown as ReadinessDbLike);
}

function bindShimArgs(args: readonly unknown[]): unknown {
  if (args.length === 0) return undefined;
  const first = args[0];
  if (
    args.length === 1 &&
    first !== null &&
    typeof first === "object" &&
    !Array.isArray(first) &&
    !(first instanceof Uint8Array)
  ) {
    return first;
  }
  return args;
}
