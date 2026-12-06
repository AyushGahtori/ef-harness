import { createHash } from "node:crypto";
import type { ConversationMessage } from "@ef-harness/worker-loop";
import { assertNoVolatileText, serializeForPrompt } from "./prompt-serialize.js";

/**
 * Four-layer prompt layout. Only L3 may change between related calls, so everything before it
 * stays a byte-identical cache prefix.
 *
 *  L0  role + stage schema guide (per prompt version)
 *  L1  project snapshot at one revision (canonical JSON)
 *  L2  session history (append-only)
 *  L3  volatile instruction, item and repair notes (always last)
 */
export interface PromptLayout {
  readonly role: string;
  readonly stageGuide: string;
  readonly snapshot?: { readonly revision: string; readonly body: unknown };
  readonly history: readonly ConversationMessage[];
  readonly volatile: readonly ConversationMessage[];
}

export interface LayoutTurn {
  readonly systemPrompt: string;
  readonly zone2: string;
  readonly messages: readonly ConversationMessage[];
}

export function snapshotText(snapshot: NonNullable<PromptLayout["snapshot"]>): string {
  return `<project_snapshot revision="${snapshot.revision}">\n${serializeForPrompt(snapshot.body)}\n</project_snapshot>`;
}

function assertStable(layout: PromptLayout): void {
  if (process.env.NODE_ENV === "production") return;
  assertNoVolatileText(layout.role, "role");
  assertNoVolatileText(layout.stageGuide, "stageGuide");
  if (layout.snapshot) assertNoVolatileText(snapshotText(layout.snapshot), "snapshot");
}

export function layoutToTurn(layout: PromptLayout): LayoutTurn {
  assertStable(layout);
  const messages: ConversationMessage[] = [];
  if (layout.snapshot) messages.push({ role: "user", text: snapshotText(layout.snapshot) });
  messages.push(...layout.history, ...layout.volatile);
  return { systemPrompt: layout.role, zone2: layout.stageGuide, messages };
}

/** SHA-256 over role, stage guide, snapshot text and history: everything before the volatile part. */
export function prefixHash(layout: PromptLayout): string {
  const parts = [
    layout.role,
    layout.stageGuide,
    layout.snapshot ? snapshotText(layout.snapshot) : "",
    serializeForPrompt(layout.history),
  ];
  return createHash("sha256").update(parts.join("\u0000")).digest("hex");
}

/**
 * One hash per cache layer, so the ledger can show which layer changed when a call missed.
 * Today the layers are role + stage guide (`t0Hash`), project snapshot (`t1Hash`) and session
 * history (`t2Hash`). The prefix-tree work (K1) reorders the layers and keeps these field names.
 */
export interface LayerHashes {
  readonly t0Hash: string;
  readonly t1Hash: string;
  readonly t2Hash: string;
}

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

export function layerHashes(layout: PromptLayout): LayerHashes {
  return {
    t0Hash: sha256([layout.role, layout.stageGuide].join("\u0000")),
    t1Hash: sha256(layout.snapshot ? snapshotText(layout.snapshot) : ""),
    t2Hash: sha256(serializeForPrompt(layout.history)),
  };
}
