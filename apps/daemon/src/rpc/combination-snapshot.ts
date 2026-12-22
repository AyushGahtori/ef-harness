import type { SqlDb } from "../bootstrap/databases.js";

type Row = Record<string, unknown>;

/**
 * The Combination tab's view of the newest run of one project, read straight from the run tables.
 * Null when the project has never been audited (the tables may not exist yet).
 */
export function readCombinationSnapshot(db: SqlDb, projectId: string): Record<string, unknown> | null {
  let run: Row | undefined;
  try {
    run = db.prepare("SELECT * FROM combination_rpc_runs WHERE project_id = ? ORDER BY updated_at_ms DESC LIMIT 1").get(projectId) as Row | undefined;
  } catch {
    return null;
  }
  if (!run) return null;
  const runId = String(run.run_id);
  const all = (sql: string): Row[] => db.prepare(sql).all(runId) as Row[];
  const handoff = all("SELECT * FROM combination_rpc_handoffs WHERE run_id = ? ORDER BY created_at_ms DESC LIMIT 1")[0];
  const certificate = all("SELECT * FROM combination_rpc_certificates WHERE run_id = ? ORDER BY issued_at_ms DESC LIMIT 1")[0];
  return {
    schema: "combination-surface@1",
    runId,
    projectId,
    status: String(run.status),
    activeChunkId: text(run.active_chunk_id),
    tier0TokensSaved: Number(run.tier0_tokens_saved ?? 0),
    llmTokensUsed: Number(run.llm_tokens_used ?? 0),
    radar: list(run.radar_json),
    chunks: all("SELECT * FROM combination_rpc_chunks WHERE run_id = ? ORDER BY order_index, id").map((row) => ({
      id: String(row.id),
      title: String(row.title),
      dependsOn: list(row.depends_on_json),
      status: String(row.status),
      tier0TokensSaved: Number(row.tier0_tokens_saved ?? 0),
      llmTokensUsed: Number(row.llm_tokens_used ?? 0),
    })),
    findings: all("SELECT * FROM combination_rpc_findings WHERE run_id = ? ORDER BY resolved, id LIMIT 200").map((row) => ({
      id: String(row.id),
      category: String(row.category),
      severity: String(row.severity),
      title: String(row.title),
      filePath: String(row.file_path),
      line: typeof row.line === "number" ? row.line : null,
      detail: String(row.detail),
      resolved: Number(row.resolved) === 1,
      resolution: text(row.resolution),
    })),
    logs: all("SELECT * FROM combination_rpc_logs WHERE run_id = ? ORDER BY seq DESC LIMIT 100")
      .reverse()
      .map((row) => ({
        seq: Number(row.seq),
        timestampMs: Number(row.timestamp_ms),
        level: String(row.level),
        chunkId: text(row.chunk_id),
        message: String(row.message),
      })),
    handoff: handoff
      ? {
          handoffId: String(handoff.handoff_id),
          createdAtMs: Number(handoff.created_at_ms),
          remainingChunks: list(handoff.remaining_chunks_json),
          unresolvedBlockers: list(handoff.unresolved_blockers_json),
          sha256: String(handoff.sha256),
          exportPath: text(handoff.export_path),
        }
      : null,
    certificate: certificate
      ? {
          certificateId: String(certificate.certificate_id),
          issuedAtMs: Number(certificate.issued_at_ms),
          digestSha256: String(certificate.digest_sha256),
          totalChunks: Number(certificate.total_chunks),
          completedChunks: Number(certificate.completed_chunks),
          unresolvedBlockers: Number(certificate.unresolved_blockers),
        }
      : null,
  };
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function list(value: unknown): unknown[] {
  try {
    const parsed: unknown = JSON.parse(String(value ?? "[]"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
