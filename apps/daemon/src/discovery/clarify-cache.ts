/**
 * The open question card is rebuilt after every message. The same question about the same words is reworded once:
 * the wording the model wrote is kept, and only a changed question or quote asks it again.
 */

import crypto from "node:crypto";
import type { AntiNagGuard } from "@ef-harness/discovery";

const META_CLARIFY_CACHE = "discovery_clarify_cache";

export type ClarifyOrchestrator = NonNullable<ConstructorParameters<typeof AntiNagGuard>[1]>;

interface Meta {
  getMeta(key: string): string | null | undefined;
  setMeta(key: string, value: string): void;
}

type Reworded = Awaited<ReturnType<ClarifyOrchestrator["runClarify"]>>;

export function onceClarified(meta: Meta, orchestrator: ClarifyOrchestrator): ClarifyOrchestrator {
  return {
    runClarify: async (request) => {
      const key = crypto.createHash("sha256").update(JSON.stringify(request)).digest("hex");
      const kept = read(meta);
      const hit = kept[request.questionId];
      if (hit?.key === key) return hit.result;
      const result = await orchestrator.runClarify(request);
      if (result.ok && result.blocked === null && result.text.trim().length > 0) {
        meta.setMeta(META_CLARIFY_CACHE, JSON.stringify({ ...kept, [request.questionId]: { key, result } }));
      }
      return result;
    },
  };
}

function read(meta: Meta): Record<string, { readonly key: string; readonly result: Reworded }> {
  try {
    return JSON.parse(meta.getMeta(META_CLARIFY_CACHE) || "{}") as Record<string, { key: string; result: Reworded }>;
  } catch {
    return {};
  }
}
