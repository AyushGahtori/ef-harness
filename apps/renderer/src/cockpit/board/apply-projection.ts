import { BoardDocumentSchema } from "@ef-harness/shared-contracts/packets/board.js";
import type { DaemonStoreSnapshot } from "./types.js";
import { boardTaskFromStateDb, type StateDbBoardRow } from "./state-db-adapter.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Reads harnessd's board document, checked against the same schema harnessd builds it to.
 * Returns null when the payload is not a board document.
 */
export function boardSnapshotFromPayload(payload: unknown): DaemonStoreSnapshot | null {
  const parsed = BoardDocumentSchema.safeParse(payload);
  if (!parsed.success || !isRecord(payload)) return null;
  // The rows were checked above; the adapter reads the columns the schema does not list.
  const rows = payload.tasks as unknown as readonly StateDbBoardRow[];
  return { revision: parsed.data.revision, tasks: rows.map((row) => boardTaskFromStateDb(row)), capacity: parsed.data.capacity };
}
