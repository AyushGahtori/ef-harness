import type { EntityKind, ExportEntity, ExportManifest, LeaseDocument } from "./types.js";
import { RehydrationError } from "./errors.js";
import { SortedPerEntityYamlSerializer } from "../exporter/sorted-per-entity-yaml-serializer.js";

const serializer = new SortedPerEntityYamlSerializer();

export function serializeEntity(entity: ExportEntity): string {
  return serializer.serializeEntity(entity);
}

export function serializeManifest(manifest: ExportManifest): string {
  return serializer.serializeManifest({
    schemaVersion: 1,
    projectId: manifest.projectId,
    exportedAt: manifest.exportedAt,
    canonicalGraphSha256: manifest.canonicalGraphSha256,
    deviceId: manifest.deviceId,
    writerEpoch: manifest.writerEpoch,
  });
}

export function serializeLease(lease: LeaseDocument): string {
  const body = serializer.serializeLease({
    deviceId: lease.deviceId,
    holder: lease.holder,
    epoch: lease.epoch,
    heartbeat: lease.heartbeat,
    revision: lease.revision,
  });
  if (lease.buildActive === undefined) return body;
  return `${body.replace(/\n$/, "")}\nbuild_active: ${lease.buildActive ? "true" : "false"}\n`;
}

function parseScalar(raw: string): string | number | boolean {
  const trimmed = raw.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (/^-?\d+$/.test(trimmed)) return Number.parseInt(trimmed, 10);
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseSimpleYaml(text: string): Record<string, unknown> {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const root: Record<string, unknown> = {};
  const stack: { indent: number; container: Record<string, unknown> }[] = [{ indent: -1, container: root }];

  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const indent = line.search(/\S|$/);
    const trimmed = line.trim();

    while (stack.length > 1 && indent <= (stack.at(-1)?.indent ?? -1)) {
      stack.pop();
    }
    const parent = stack.at(-1)?.container ?? root;

    const keyMatch = /^([^:]+):\s*(.*)$/.exec(trimmed);
    if (!keyMatch) continue;
    const key = keyMatch[1]?.trim() ?? "";
    const rawValue = keyMatch[2] ?? "";
    if (rawValue === "") {
      const next: Record<string, unknown> = {};
      parent[key] = next;
      stack.push({ indent, container: next });
    } else {
      parent[key] = parseScalar(rawValue);
    }
  }
  return root;
}

function requiredString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== "string" && typeof value !== "number") {
    throw new RehydrationError("yaml_invalid", `missing or invalid ${key}`);
  }
  return String(value);
}

function requiredNumber(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  if (typeof value !== "number") {
    throw new RehydrationError("yaml_invalid", `missing or invalid ${key}`);
  }
  return value;
}

const ENTITY_KINDS = new Set<string>([
  "decision",
  "requirement",
  "entity",
  "contract",
  "feature",
  "screen",
  "rule",
  "task",
  "edge",
]);

export function parseManifest(text: string): ExportManifest {
  const record = parseSimpleYaml(text);
  return {
    schemaVersion: requiredNumber(record, "schemaVersion"),
    projectId: requiredString(record, "projectId"),
    exportedAt: requiredString(record, "exportedAt"),
    canonicalGraphSha256: requiredString(record, "canonicalGraphSha256"),
    deviceId: requiredString(record, "deviceId"),
    writerEpoch: requiredNumber(record, "writerEpoch"),
  };
}

export function parseLease(text: string): LeaseDocument {
  const record = parseSimpleYaml(text);
  const deviceId =
    typeof record.device_id === "string"
      ? record.device_id
      : typeof record.activeDeviceId === "string"
        ? record.activeDeviceId
        : requiredString(record, "deviceId");
  const holder =
    typeof record.holder === "string"
      ? record.holder
      : typeof record.activeDeviceLabel === "string"
        ? record.activeDeviceLabel
        : requiredString(record, "holder");
  const epoch =
    typeof record.epoch === "number"
      ? record.epoch
      : typeof record.writerEpoch === "number"
        ? record.writerEpoch
        : requiredNumber(record, "epoch");
  const heartbeat =
    typeof record.heartbeat === "string"
      ? record.heartbeat
      : typeof record.heartbeatAtUtc === "string"
        ? record.heartbeatAtUtc
        : requiredString(record, "heartbeat");
  return {
    deviceId,
    holder,
    epoch,
    heartbeat,
    revision: requiredNumber(record, "revision"),
    buildActive: record.build_active === true || record.buildActive === true,
  };
}

export function parseEntity(text: string, filePath: string): ExportEntity {
  const record = parseSimpleYaml(text);
  const kind = requiredString(record, "kind");
  if (!ENTITY_KINDS.has(kind)) {
    throw new RehydrationError("yaml_invalid", `unknown entity kind in ${filePath}`);
  }
  const fields =
    (record.fields as Record<string, unknown> | undefined) ??
    Object.fromEntries(
      Object.entries(record).filter(
        ([key]) => !["id", "kind", "revision", "title", "text", "deleted"].includes(key),
      ),
    );
  return {
    id: requiredString(record, "id"),
    kind: kind as EntityKind,
    revision: requiredNumber(record, "revision"),
    fields,
    ...(typeof record.title === "string" ? { title: record.title } : {}),
    ...(typeof record.text === "string" ? { text: record.text } : {}),
    ...(record.deleted === true ? { deleted: true as const } : {}),
  };
}