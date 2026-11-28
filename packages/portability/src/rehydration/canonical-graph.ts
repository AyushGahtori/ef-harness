import type { ExportEntity, HistoryRecord } from "./types.js";
import { sha256Hex, stableSortedJson } from "../exporter/canonical-hash.js";

export { sha256Hex, stableSortedJson };

export function computeCanonicalGraphSha256(
  entities: readonly ExportEntity[],
  history: readonly HistoryRecord[] = [],
): string {
  const body = stableSortedJson({
    entities: entities
      .filter((entity) => entity.deleted !== true)
      .map((entity) => ({
        id: entity.id,
        kind: entity.kind,
        revision: entity.revision,
        title: entity.title ?? "",
        text: entity.text ?? "",
        fields: entity.fields,
      }))
      .sort((left, right) => {
        const byKind = left.kind.localeCompare(right.kind);
        if (byKind !== 0) return byKind;
        return left.id.localeCompare(right.id);
      }),
    history: [...history].sort((left, right) => left.changeId.localeCompare(right.changeId)),
  });
  return sha256Hex(new TextEncoder().encode(body));
}
