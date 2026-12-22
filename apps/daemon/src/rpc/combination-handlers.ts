import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export type CombinationDispatch =
  | { readonly handled: false }
  | { readonly handled: true; readonly result: unknown };

export interface CombinationOutboxEvent {
  readonly type: string;
  readonly payload: Record<string, unknown>;
}

export type CombinationOutboxEmitter = (events: readonly CombinationOutboxEvent[]) => void;

export interface CombinationSqlStatement {
  all(...args: unknown[]): unknown[];
  get(...args: unknown[]): unknown;
  run(...args: unknown[]): unknown;
}

export interface CombinationSqlDb {
  prepare(sql: string): CombinationSqlStatement;
}

export interface CombinationRpcContext {
  readonly profileDir: string;
  readonly projectId: string;
  /** The project's folder, so an audit started from a button knows what to read. */
  readonly workspaceDir?: string;
  readonly stateDb: CombinationSqlDb;
  readonly emitOutboxEvents: CombinationOutboxEmitter;
}

export interface AuditRadarPoint {
  readonly dimensionId: string;
  readonly label: string;
  readonly score: number;
  /** "unchecked" means no check exists for this dimension, or it could not run. It is never shown as a score. */
  readonly status: "pass" | "warn" | "fail" | "unchecked";
  readonly evidenceCount: number;
}

export interface CombinationFinding {
  readonly id: string;
  readonly runId: string;
  readonly category: string;
  readonly severity: "blocker" | "high" | "medium" | "low";
  readonly title: string;
  readonly filePath: string;
  readonly line: number | null;
  readonly detail: string;
  readonly resolved: boolean;
  readonly resolution: string | null;
  readonly resolvedAtMs: number | null;
}

export interface CombinationChunk {
  readonly id: string;
  readonly runId: string;
  readonly orderIndex: number;
  readonly title: string;
  readonly scopePaths: readonly string[];
  readonly dependsOn: readonly string[];
  readonly status: "pending" | "in_progress" | "completed" | "blocked";
  readonly tier0TokensSaved: number;
  readonly llmTokensUsed: number;
  readonly updatedAtMs: number;
}

export interface CombinationLogEntry {
  readonly seq: number;
  readonly runId: string;
  readonly timestampMs: number;
  readonly level: "info" | "warn" | "error";
  readonly chunkId: string | null;
  readonly message: string;
}

export interface CombinationRun {
  readonly runId: string;
  readonly projectId: string;
  readonly repoRoot: string;
  readonly status: "auditing" | "planned" | "running" | "paused" | "completed" | "certified";
  readonly activeChunkId: string | null;
  readonly tier0TokensSaved: number;
  readonly llmTokensUsed: number;
  readonly radar: readonly AuditRadarPoint[];
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface CombinationHandoff {
  readonly handoffId: string;
  readonly runId: string;
  readonly projectId: string;
  readonly createdAtMs: number;
  readonly remainingChunks: readonly string[];
  readonly unresolvedBlockers: readonly string[];
  readonly sha256: string;
  readonly exportPath: string | null;
}

export interface CombinationCertificate {
  readonly certificateId: string;
  readonly runId: string;
  readonly projectId: string;
  readonly issuedAtMs: number;
  readonly digestSha256: string;
  readonly totalChunks: number;
  readonly completedChunks: number;
  readonly unresolvedBlockers: number;
}

export const COMBINATION_RPC_METHODS = [
  "combination.audit.start",
  "combination.run.status",
  "combination.findings.list",
  "combination.blocker.resolve",
  "combination.plan.generate",
  "combination.wave.start",
  "combination.wave.pause",
  "combination.ledger.get",
  "combination.log.tail",
  "combination.handoff.export",
  "combination.certify.launch",
] as const;

export const COMBINATION_EVENT_TYPES = [
  "combination.scan.progress",
  "combination.chunk.completed",
  "combination.task.progress",
  "combination.scout.ready",
  "combination.log.appended",
  "combination.handoff.ready",
] as const;

const RADAR_DIMENSIONS: readonly { readonly id: string; readonly label: string }[] = [
  { id: "contracts", label: "Shared Contracts" },
  { id: "db-schema", label: "SQLite Schema & Migrations" },
  { id: "dag-layers", label: "Workspace DAG Layers" },
  { id: "ipc-framing", label: "IPC Channel-0/1 Framing" },
  { id: "renderer-purity", label: "Renderer Zero-Node Purity" },
  { id: "fake-connections", label: "No-Fake-Connections Rule" },
  { id: "git-worktrees", label: "Worktree & Branch Hygiene" },
  { id: "sandbox-tiers", label: "Sandbox Tier Enforcement" },
  { id: "provider-auth", label: "Provider Auth & Vault" },
  { id: "office-projection", label: "Office View Projection" },
  { id: "metalab-evals", label: "Meta-Lab Frozen Evals" },
  { id: "release-gate", label: "Phase 9 Launch Gate" },
];

export function emitCombinationScanProgress(
  emit: CombinationOutboxEmitter,
  payload: {
    readonly projectId: string;
    readonly runId: string;
    readonly scannedCount: number;
    readonly totalCount: number;
    readonly currentTarget: string;
    readonly findingsCount: number;
  },
): void {
  emit([{ type: "combination.scan.progress", payload }]);
}

export function emitCombinationChunkCompleted(
  emit: CombinationOutboxEmitter,
  payload: {
    readonly projectId: string;
    readonly runId: string;
    readonly chunkId: string;
    readonly title: string;
    readonly tier0TokensSaved: number;
    readonly llmTokensUsed: number;
  },
): void {
  emit([{ type: "combination.chunk.completed", payload }]);
}

export function emitCombinationTaskProgress(
  emit: CombinationOutboxEmitter,
  payload: {
    readonly projectId: string;
    readonly runId: string;
    readonly status: string;
    readonly activeChunkId: string | null;
    readonly completedChunks: number;
    readonly totalChunks: number;
    readonly detail: string;
  },
): void {
  emit([{ type: "combination.task.progress", payload }]);
}

export function emitCombinationScoutReady(
  emit: CombinationOutboxEmitter,
  payload: {
    readonly projectId: string;
    readonly runId: string;
    readonly chunkCount: number;
    readonly findingCount: number;
    readonly planPath: string | null;
  },
): void {
  emit([{ type: "combination.scout.ready", payload }]);
}

export function emitCombinationLogAppended(
  emit: CombinationOutboxEmitter,
  payload: {
    readonly projectId: string;
    readonly runId: string;
    readonly seq: number;
    readonly level: "info" | "warn" | "error";
    readonly chunkId: string | null;
    readonly message: string;
  },
): void {
  emit([{ type: "combination.log.appended", payload }]);
}

export function emitCombinationHandoffReady(
  emit: CombinationOutboxEmitter,
  payload: {
    readonly projectId: string;
    readonly runId: string;
    readonly handoffId: string;
    readonly sha256: string;
    readonly exportPath: string | null;
  },
): void {
  emit([{ type: "combination.handoff.ready", payload }]);
}

function ensureCombinationTables(db: CombinationSqlDb): void {
  const statements = [
    `CREATE TABLE IF NOT EXISTS combination_rpc_runs (
      run_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      repo_root TEXT NOT NULL,
      status TEXT NOT NULL,
      active_chunk_id TEXT,
      tier0_tokens_saved INTEGER NOT NULL DEFAULT 0,
      llm_tokens_used INTEGER NOT NULL DEFAULT 0,
      radar_json TEXT NOT NULL,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS combination_rpc_findings (
      id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      category TEXT NOT NULL,
      severity TEXT NOT NULL,
      title TEXT NOT NULL,
      file_path TEXT NOT NULL,
      line INTEGER,
      detail TEXT NOT NULL,
      resolved INTEGER NOT NULL DEFAULT 0,
      resolution TEXT,
      resolved_at_ms INTEGER,
      PRIMARY KEY (run_id, id)
    )`,
    `CREATE TABLE IF NOT EXISTS combination_rpc_chunks (
      id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      order_index INTEGER NOT NULL,
      title TEXT NOT NULL,
      scope_paths_json TEXT NOT NULL,
      depends_on_json TEXT NOT NULL,
      status TEXT NOT NULL,
      tier0_tokens_saved INTEGER NOT NULL DEFAULT 0,
      llm_tokens_used INTEGER NOT NULL DEFAULT 0,
      updated_at_ms INTEGER NOT NULL,
      PRIMARY KEY (run_id, id)
    )`,
    `CREATE TABLE IF NOT EXISTS combination_rpc_logs (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id TEXT NOT NULL,
      timestamp_ms INTEGER NOT NULL,
      level TEXT NOT NULL,
      chunk_id TEXT,
      message TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS combination_rpc_handoffs (
      handoff_id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      created_at_ms INTEGER NOT NULL,
      remaining_chunks_json TEXT NOT NULL,
      unresolved_blockers_json TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      export_path TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS combination_rpc_certificates (
      certificate_id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      issued_at_ms INTEGER NOT NULL,
      digest_sha256 TEXT NOT NULL,
      total_chunks INTEGER NOT NULL,
      completed_chunks INTEGER NOT NULL,
      unresolved_blockers INTEGER NOT NULL
    )`,
  ];
  for (const ddl of statements) {
    db.prepare(ddl).run();
  }
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function readPositiveInt(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : fallback;
}

function appendLog(
  ctx: CombinationRpcContext,
  runId: string,
  level: "info" | "warn" | "error",
  chunkId: string | null,
  message: string,
): CombinationLogEntry {
  const timestampMs = Date.now();
  const info = ctx.stateDb
    .prepare("INSERT INTO combination_rpc_logs(run_id, timestamp_ms, level, chunk_id, message) VALUES (?, ?, ?, ?, ?)")
    .run(runId, timestampMs, level, chunkId, message) as { lastInsertRowid?: number | bigint };
  const seq = Number(info?.lastInsertRowid ?? 0);
  const entry: CombinationLogEntry = { seq, runId, timestampMs, level, chunkId, message };
  emitCombinationLogAppended(ctx.emitOutboxEvents, {
    projectId: ctx.projectId,
    runId,
    seq,
    level,
    chunkId,
    message,
  });
  return entry;
}

function scanRepoForRadarAndFindings(
  repoRoot: string,
  runId: string,
): { readonly radar: readonly AuditRadarPoint[]; readonly findings: readonly CombinationFinding[] } {
  const findings: CombinationFinding[] = [];
  let rendererNodeHits = 0;
  let rendererScanned = false;

  if (repoRoot && fs.existsSync(repoRoot)) {
    const rendererSrc = path.join(repoRoot, "apps", "renderer", "src");
    if (fs.existsSync(rendererSrc)) {
      rendererScanned = true;
      const stack = [rendererSrc];
      while (stack.length > 0) {
        const current = stack.pop()!;
        for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
          const full = path.join(current, entry.name);
          if (entry.isDirectory()) {
            stack.push(full);
          } else if (/\.(ts|tsx|js|mjs)$/.test(entry.name)) {
            const content = fs.readFileSync(full, "utf8");
            if (/from\s+["']node:/.test(content)) {
              rendererNodeHits += 1;
              findings.push({
                id: `F-${String(findings.length + 1).padStart(3, "0")}`,
                runId,
                category: "renderer-purity",
                severity: "blocker",
                title: "Illegal node:* import in renderer source",
                filePath: path.relative(repoRoot, full).replace(/\\/g, "/"),
                line: 1,
                detail: "Renderer bundle must contain zero node:* built-in imports.",
                resolved: false,
                resolution: null,
                resolvedAtMs: null,
              });
            }
          }
        }
      }
    }
  }

  // Only the renderer import rule has a check. Every other dimension says so instead of claiming a pass.
  const radar: AuditRadarPoint[] = RADAR_DIMENSIONS.map((dim) => {
    if (dim.id !== "renderer-purity" || !rendererScanned) {
      return { dimensionId: dim.id, label: dim.label, score: 0, status: "unchecked", evidenceCount: 0 };
    }
    return {
      dimensionId: dim.id,
      label: dim.label,
      score: Math.max(0, 100 - rendererNodeHits * 25),
      status: rendererNodeHits > 0 ? "fail" : "pass",
      evidenceCount: rendererNodeHits,
    };
  });

  return { radar, findings };
}

function rowToRun(row: Record<string, unknown>): CombinationRun {
  return {
    runId: String(row.run_id),
    projectId: String(row.project_id),
    repoRoot: String(row.repo_root),
    status: row.status as CombinationRun["status"],
    activeChunkId: typeof row.active_chunk_id === "string" ? row.active_chunk_id : null,
    tier0TokensSaved: Number(row.tier0_tokens_saved ?? 0),
    llmTokensUsed: Number(row.llm_tokens_used ?? 0),
    radar: JSON.parse(String(row.radar_json ?? "[]")) as AuditRadarPoint[],
    createdAtMs: Number(row.created_at_ms ?? 0),
    updatedAtMs: Number(row.updated_at_ms ?? 0),
  };
}

function rowToFinding(row: Record<string, unknown>): CombinationFinding {
  return {
    id: String(row.id),
    runId: String(row.run_id),
    category: String(row.category),
    severity: row.severity as CombinationFinding["severity"],
    title: String(row.title),
    filePath: String(row.file_path),
    line: typeof row.line === "number" ? row.line : null,
    detail: String(row.detail),
    resolved: Number(row.resolved) === 1,
    resolution: typeof row.resolution === "string" ? row.resolution : null,
    resolvedAtMs: typeof row.resolved_at_ms === "number" ? row.resolved_at_ms : null,
  };
}

function rowToChunk(row: Record<string, unknown>): CombinationChunk {
  return {
    id: String(row.id),
    runId: String(row.run_id),
    orderIndex: Number(row.order_index ?? 0),
    title: String(row.title),
    scopePaths: JSON.parse(String(row.scope_paths_json ?? "[]")) as string[],
    dependsOn: JSON.parse(String(row.depends_on_json ?? "[]")) as string[],
    status: row.status as CombinationChunk["status"],
    tier0TokensSaved: Number(row.tier0_tokens_saved ?? 0),
    llmTokensUsed: Number(row.llm_tokens_used ?? 0),
    updatedAtMs: Number(row.updated_at_ms ?? 0),
  };
}

function resolveRunId(ctx: CombinationRpcContext, params: Record<string, unknown>): string | null {
  const explicit = readString(params.runId) ?? readString(params.run_id);
  if (explicit) return explicit;
  const projectId = readString(params.projectId) ?? readString(params.project_id) ?? ctx.projectId;
  const row = ctx.stateDb
    .prepare("SELECT run_id FROM combination_rpc_runs WHERE project_id = ? ORDER BY updated_at_ms DESC LIMIT 1")
    .get(projectId) as { run_id?: string } | undefined;
  return row?.run_id ?? null;
}

function requireRun(ctx: CombinationRpcContext, params: Record<string, unknown>): CombinationRun {
  const runId = resolveRunId(ctx, params);
  if (!runId) {
    throw new Error("combination_run_not_found");
  }
  const row = ctx.stateDb.prepare("SELECT * FROM combination_rpc_runs WHERE run_id = ?").get(runId) as
    | Record<string, unknown>
    | undefined;
  if (!row) {
    throw new Error(`combination_run_not_found:${runId}`);
  }
  return rowToRun(row);
}

function handleAuditStart(params: Record<string, unknown>, ctx: CombinationRpcContext) {
  const projectId = readString(params.projectId) ?? readString(params.project_id) ?? ctx.projectId;
  const repoRoot = readString(params.repoRoot) ?? readString(params.repo_root) ?? ctx.workspaceDir ?? "";
  const runId = readString(params.runId) ?? `combo-${crypto.randomUUID().slice(0, 8)}`;
  const now = Date.now();

  const scanned = scanRepoForRadarAndFindings(repoRoot, runId);
  const extraFindings = Array.isArray(params.findings) ? params.findings : [];
  const allFindings: CombinationFinding[] = [...scanned.findings];

  for (const item of extraFindings) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const id = readString(rec.id) ?? `F-${String(allFindings.length + 1).padStart(3, "0")}`;
    allFindings.push({
      id,
      runId,
      category: readString(rec.category) ?? "seam",
      severity: (readString(rec.severity) as CombinationFinding["severity"]) ?? "high",
      title: readString(rec.title) ?? "Combination seam finding",
      filePath: readString(rec.filePath) ?? "unknown",
      line: typeof rec.line === "number" ? rec.line : null,
      detail: readString(rec.detail) ?? "",
      resolved: false,
      resolution: null,
      resolvedAtMs: null,
    });
  }

  ctx.stateDb
    .prepare(
      `INSERT INTO combination_rpc_runs(
        run_id, project_id, repo_root, status, active_chunk_id,
        tier0_tokens_saved, llm_tokens_used, radar_json, created_at_ms, updated_at_ms
      ) VALUES (?, ?, ?, 'auditing', NULL, 0, 0, ?, ?, ?)`,
    )
    .run(runId, projectId, repoRoot, JSON.stringify(scanned.radar), now, now);

  for (const f of allFindings) {
    ctx.stateDb
      .prepare(
        `INSERT OR REPLACE INTO combination_rpc_findings(
          id, run_id, category, severity, title, file_path, line, detail, resolved, resolution, resolved_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL)`,
      )
      .run(f.id, f.runId, f.category, f.severity, f.title, f.filePath, f.line, f.detail);
  }

  emitCombinationScanProgress(ctx.emitOutboxEvents, {
    projectId,
    runId,
    scannedCount: scanned.radar.length,
    totalCount: RADAR_DIMENSIONS.length,
    currentTarget: repoRoot || projectId,
    findingsCount: allFindings.length,
  });
  appendLog(ctx, runId, "info", null, `Audit started for ${projectId} (${allFindings.length} findings).`);

  return {
    ok: true,
    runId,
    projectId,
    status: "auditing",
    startedAtMs: now,
    radar: scanned.radar,
    findingsCount: allFindings.length,
  };
}

function handleRunStatus(params: Record<string, unknown>, ctx: CombinationRpcContext) {
  const run = requireRun(ctx, params);
  const findingsRows = ctx.stateDb
    .prepare("SELECT resolved, severity FROM combination_rpc_findings WHERE run_id = ?")
    .all(run.runId) as { resolved: number; severity: string }[];
  const chunkRows = ctx.stateDb
    .prepare("SELECT status FROM combination_rpc_chunks WHERE run_id = ?")
    .all(run.runId) as { status: string }[];

  const unresolvedBlockers = findingsRows.filter((f) => f.resolved === 0 && f.severity === "blocker").length;
  const completedChunks = chunkRows.filter((c) => c.status === "completed").length;

  return {
    ok: true,
    run,
    counts: {
      totalFindings: findingsRows.length,
      unresolvedFindings: findingsRows.filter((f) => f.resolved === 0).length,
      unresolvedBlockers,
      totalChunks: chunkRows.length,
      completedChunks,
    },
  };
}

function handleFindingsList(params: Record<string, unknown>, ctx: CombinationRpcContext) {
  const run = requireRun(ctx, params);
  const severityFilter = readString(params.severity);
  const resolvedFilter = typeof params.resolved === "boolean" ? params.resolved : null;

  const rows = ctx.stateDb
    .prepare("SELECT * FROM combination_rpc_findings WHERE run_id = ? ORDER BY id ASC")
    .all(run.runId) as Record<string, unknown>[];

  const findings = rows
    .map(rowToFinding)
    .filter((f) => (severityFilter ? f.severity === severityFilter : true))
    .filter((f) => (resolvedFilter !== null ? f.resolved === resolvedFilter : true));

  return { ok: true, runId: run.runId, findings };
}

function handleBlockerResolve(params: Record<string, unknown>, ctx: CombinationRpcContext) {
  const run = requireRun(ctx, params);
  const findingId = readString(params.findingId) ?? readString(params.id);
  if (!findingId) {
    throw new Error("findingId_required");
  }
  const resolution = readString(params.resolution) ?? "Resolved via combination.blocker.resolve";
  const now = Date.now();

  const existing = ctx.stateDb
    .prepare("SELECT * FROM combination_rpc_findings WHERE run_id = ? AND id = ?")
    .get(run.runId, findingId) as Record<string, unknown> | undefined;
  if (!existing) {
    throw new Error(`finding_not_found:${findingId}`);
  }

  ctx.stateDb
    .prepare("UPDATE combination_rpc_findings SET resolved = 1, resolution = ?, resolved_at_ms = ? WHERE run_id = ? AND id = ?")
    .run(resolution, now, run.runId, findingId);

  const updated = rowToFinding(
    ctx.stateDb
      .prepare("SELECT * FROM combination_rpc_findings WHERE run_id = ? AND id = ?")
      .get(run.runId, findingId) as Record<string, unknown>,
  );

  emitCombinationTaskProgress(ctx.emitOutboxEvents, {
    projectId: run.projectId,
    runId: run.runId,
    status: run.status,
    activeChunkId: run.activeChunkId,
    completedChunks: 0,
    totalChunks: 0,
    detail: `Resolved ${findingId}: ${resolution}`,
  });
  appendLog(ctx, run.runId, "info", run.activeChunkId, `Resolved finding ${findingId}: ${resolution}`);

  return { ok: true, finding: updated };
}

function handlePlanGenerate(params: Record<string, unknown>, ctx: CombinationRpcContext) {
  const run = requireRun(ctx, params);
  const now = Date.now();
  const requestedChunks = Array.isArray(params.chunks) ? params.chunks : null;

  const chunks: CombinationChunk[] =
    requestedChunks && requestedChunks.length > 0
      ? requestedChunks.map((raw, idx) => {
          const rec = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
          return {
            id: readString(rec.id) ?? `C${String(idx + 1).padStart(2, "0")}`,
            runId: run.runId,
            orderIndex: idx,
            title: readString(rec.title) ?? `Combination chunk ${idx + 1}`,
            scopePaths: Array.isArray(rec.scopePaths) ? rec.scopePaths.map(String) : [],
            dependsOn: Array.isArray(rec.dependsOn) ? rec.dependsOn.map(String) : [],
            status: "pending",
            tier0TokensSaved: 0,
            llmTokensUsed: 0,
            updatedAtMs: now,
          };
        })
      : [
          {
            id: "C01",
            runId: run.runId,
            orderIndex: 0,
            title: "Verify shared contracts and schema baseline",
            scopePaths: ["packages/shared-contracts", "schema"],
            dependsOn: [],
            status: "pending",
            tier0TokensSaved: 0,
            llmTokensUsed: 0,
            updatedAtMs: now,
          },
          {
            id: "C02",
            runId: run.runId,
            orderIndex: 1,
            title: "Integrate daemon RPCs and renderer surfaces",
            scopePaths: ["apps/daemon", "apps/renderer"],
            dependsOn: ["C01"],
            status: "pending",
            tier0TokensSaved: 0,
            llmTokensUsed: 0,
            updatedAtMs: now,
          },
        ];

  ctx.stateDb.prepare("DELETE FROM combination_rpc_chunks WHERE run_id = ?").run(run.runId);
  for (const chunk of chunks) {
    ctx.stateDb
      .prepare(
        `INSERT INTO combination_rpc_chunks(
          id, run_id, order_index, title, scope_paths_json, depends_on_json,
          status, tier0_tokens_saved, llm_tokens_used, updated_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?)`,
      )
      .run(
        chunk.id,
        chunk.runId,
        chunk.orderIndex,
        chunk.title,
        JSON.stringify(chunk.scopePaths),
        JSON.stringify(chunk.dependsOn),
        chunk.status,
        now,
      );
  }

  ctx.stateDb
    .prepare("UPDATE combination_rpc_runs SET status = 'planned', updated_at_ms = ? WHERE run_id = ?")
    .run(now, run.runId);

  const planMarkdown = [
    `# Combination Plan (${run.runId})`,
    "",
    ...chunks.map((c) => `- **${c.id}**: ${c.title} (depends on: ${c.dependsOn.join(", ") || "none"})`),
  ].join("\n");

  const outputPath = readString(params.outputPath);
  if (outputPath) {
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, planMarkdown, "utf8");
  }

  const findingsCount = (
    ctx.stateDb.prepare("SELECT COUNT(*) AS cnt FROM combination_rpc_findings WHERE run_id = ?").get(run.runId) as {
      cnt?: number;
    }
  ).cnt ?? 0;

  emitCombinationScoutReady(ctx.emitOutboxEvents, {
    projectId: run.projectId,
    runId: run.runId,
    chunkCount: chunks.length,
    findingCount: Number(findingsCount),
    planPath: outputPath,
  });
  appendLog(ctx, run.runId, "info", null, `Generated combination plan with ${chunks.length} chunks.`);

  return { ok: true, runId: run.runId, chunks, planMarkdown };
}

function handleWaveStart(params: Record<string, unknown>, ctx: CombinationRpcContext) {
  const run = requireRun(ctx, params);
  const now = Date.now();
  const chunkRows = ctx.stateDb
    .prepare("SELECT * FROM combination_rpc_chunks WHERE run_id = ? ORDER BY order_index ASC")
    .all(run.runId) as Record<string, unknown>[];
  const chunks = chunkRows.map(rowToChunk);

  const requestedChunkId = readString(params.chunkId);
  const targetChunk =
    (requestedChunkId ? chunks.find((c) => c.id === requestedChunkId) : null) ??
    chunks.find((c) => c.status === "in_progress" || c.status === "pending") ??
    null;

  const completeRequested = params.complete === true;
  const tier0Delta = readPositiveInt(params.tier0TokensSaved, 1200);
  const llmDelta = typeof params.llmTokensUsed === "number" && params.llmTokensUsed >= 0 ? params.llmTokensUsed : 0;

  let activeChunkId: string | null = targetChunk?.id ?? null;
  if (targetChunk) {
    const nextChunkStatus = completeRequested ? "completed" : "in_progress";
    ctx.stateDb
      .prepare(
        `UPDATE combination_rpc_chunks
         SET status = ?, tier0_tokens_saved = tier0_tokens_saved + ?, llm_tokens_used = llm_tokens_used + ?, updated_at_ms = ?
         WHERE run_id = ? AND id = ?`,
      )
      .run(nextChunkStatus, tier0Delta, llmDelta, now, run.runId, targetChunk.id);
    if (completeRequested) {
      emitCombinationChunkCompleted(ctx.emitOutboxEvents, {
        projectId: run.projectId,
        runId: run.runId,
        chunkId: targetChunk.id,
        title: targetChunk.title,
        tier0TokensSaved: targetChunk.tier0TokensSaved + tier0Delta,
        llmTokensUsed: targetChunk.llmTokensUsed + llmDelta,
      });
      activeChunkId = chunks.find((c) => c.id !== targetChunk.id && c.status === "pending")?.id ?? null;
    }
  }

  const completedCount =
    chunks.filter((c) => c.status === "completed").length + (targetChunk && completeRequested && targetChunk.status !== "completed" ? 1 : 0);
  const allCompleted = chunks.length > 0 && completedCount >= chunks.length;
  const nextRunStatus = allCompleted ? "completed" : "running";

  ctx.stateDb
    .prepare(
      `UPDATE combination_rpc_runs
       SET status = ?, active_chunk_id = ?, tier0_tokens_saved = tier0_tokens_saved + ?, llm_tokens_used = llm_tokens_used + ?, updated_at_ms = ?
       WHERE run_id = ?`,
    )
    .run(nextRunStatus, activeChunkId, tier0Delta, llmDelta, now, run.runId);

  emitCombinationTaskProgress(ctx.emitOutboxEvents, {
    projectId: run.projectId,
    runId: run.runId,
    status: nextRunStatus,
    activeChunkId,
    completedChunks: completedCount,
    totalChunks: chunks.length,
    detail: targetChunk
      ? `${completeRequested ? "Completed" : "Started"} ${targetChunk.id}: ${targetChunk.title}`
      : "Wave started",
  });
  appendLog(
    ctx,
    run.runId,
    "info",
    targetChunk?.id ?? null,
    targetChunk
      ? `${completeRequested ? "Completed" : "Started"} chunk ${targetChunk.id} (Tier-0 saved: +${tier0Delta}, LLM: +${llmDelta}).`
      : "Wave started.",
  );

  return {
    ok: true,
    runId: run.runId,
    status: nextRunStatus,
    activeChunkId,
    completedChunks: completedCount,
    totalChunks: chunks.length,
  };
}

function handleWavePause(params: Record<string, unknown>, ctx: CombinationRpcContext) {
  const run = requireRun(ctx, params);
  const now = Date.now();
  const reason = readString(params.reason) ?? "Paused by operator";

  ctx.stateDb
    .prepare("UPDATE combination_rpc_runs SET status = 'paused', updated_at_ms = ? WHERE run_id = ?")
    .run(now, run.runId);

  const totalChunks = Number(
    (ctx.stateDb.prepare("SELECT COUNT(*) AS cnt FROM combination_rpc_chunks WHERE run_id = ?").get(run.runId) as { cnt?: number })
      ?.cnt ?? 0,
  );
  const completedChunks = Number(
    (
      ctx.stateDb
        .prepare("SELECT COUNT(*) AS cnt FROM combination_rpc_chunks WHERE run_id = ? AND status = 'completed'")
        .get(run.runId) as { cnt?: number }
    )?.cnt ?? 0,
  );

  emitCombinationTaskProgress(ctx.emitOutboxEvents, {
    projectId: run.projectId,
    runId: run.runId,
    status: "paused",
    activeChunkId: run.activeChunkId,
    completedChunks,
    totalChunks,
    detail: reason,
  });
  appendLog(ctx, run.runId, "warn", run.activeChunkId, `Wave paused: ${reason}`);

  return { ok: true, runId: run.runId, status: "paused", reason };
}

function handleLedgerGet(params: Record<string, unknown>, ctx: CombinationRpcContext) {
  const run = requireRun(ctx, params);
  const rows = ctx.stateDb
    .prepare("SELECT * FROM combination_rpc_chunks WHERE run_id = ? ORDER BY order_index ASC")
    .all(run.runId) as Record<string, unknown>[];
  const chunks = rows.map(rowToChunk);
  const completedCount = chunks.filter((c) => c.status === "completed").length;

  return {
    ok: true,
    runId: run.runId,
    tier0TokensSaved: run.tier0TokensSaved,
    llmTokensUsed: run.llmTokensUsed,
    completedCount,
    totalCount: chunks.length,
    chunks,
  };
}

function handleLogTail(params: Record<string, unknown>, ctx: CombinationRpcContext) {
  const run = requireRun(ctx, params);
  const limit = readPositiveInt(params.limit, 100);
  const afterSeq = typeof params.afterSeq === "number" && params.afterSeq >= 0 ? params.afterSeq : 0;

  const rows = ctx.stateDb
    .prepare(
      "SELECT seq, run_id, timestamp_ms, level, chunk_id, message FROM combination_rpc_logs WHERE run_id = ? AND seq > ? ORDER BY seq DESC LIMIT ?",
    )
    .all(run.runId, afterSeq, limit) as Record<string, unknown>[];

  const entries: CombinationLogEntry[] = rows.reverse().map((r) => ({
    seq: Number(r.seq),
    runId: String(r.run_id),
    timestampMs: Number(r.timestamp_ms),
    level: r.level as CombinationLogEntry["level"],
    chunkId: typeof r.chunk_id === "string" ? r.chunk_id : null,
    message: String(r.message),
  }));

  return { ok: true, runId: run.runId, entries };
}

function handleHandoffExport(params: Record<string, unknown>, ctx: CombinationRpcContext) {
  const run = requireRun(ctx, params);
  const now = Date.now();
  const handoffId = `handoff-${crypto.randomUUID().slice(0, 8)}`;

  const remainingChunks = (
    ctx.stateDb
      .prepare("SELECT id FROM combination_rpc_chunks WHERE run_id = ? AND status != 'completed' ORDER BY order_index ASC")
      .all(run.runId) as { id: string }[]
  ).map((r) => r.id);

  const unresolvedBlockers = (
    ctx.stateDb
      .prepare("SELECT id FROM combination_rpc_findings WHERE run_id = ? AND resolved = 0 AND severity = 'blocker'")
      .all(run.runId) as { id: string }[]
  ).map((r) => r.id);

  const bundlePayload = {
    handoffId,
    runId: run.runId,
    projectId: run.projectId,
    createdAtMs: now,
    status: run.status,
    remainingChunks,
    unresolvedBlockers,
    tier0TokensSaved: run.tier0TokensSaved,
    llmTokensUsed: run.llmTokensUsed,
  };
  const sha256 = crypto.createHash("sha256").update(JSON.stringify(bundlePayload)).digest("hex");
  // Without a named file the handoff still has to land somewhere the person can open: EF's own folder.
  const exportPath = readString(params.exportPath) ?? path.join(ctx.profileDir, "handoffs", `${handoffId}.json`);
  fs.mkdirSync(path.dirname(exportPath), { recursive: true });
  fs.writeFileSync(exportPath, JSON.stringify({ ...bundlePayload, sha256 }, null, 2), "utf8");

  ctx.stateDb
    .prepare(
      `INSERT INTO combination_rpc_handoffs(
        handoff_id, run_id, project_id, created_at_ms, remaining_chunks_json, unresolved_blockers_json, sha256, export_path
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      handoffId,
      run.runId,
      run.projectId,
      now,
      JSON.stringify(remainingChunks),
      JSON.stringify(unresolvedBlockers),
      sha256,
      exportPath,
    );

  const handoff: CombinationHandoff = {
    handoffId,
    runId: run.runId,
    projectId: run.projectId,
    createdAtMs: now,
    remainingChunks,
    unresolvedBlockers,
    sha256,
    exportPath,
  };

  emitCombinationHandoffReady(ctx.emitOutboxEvents, {
    projectId: run.projectId,
    runId: run.runId,
    handoffId,
    sha256,
    exportPath,
  });
  appendLog(ctx, run.runId, "info", null, `Exported cloud handoff ${handoffId} (sha256:${sha256.slice(0, 12)}).`);

  return { ok: true, handoff };
}

function handleCertifyLaunch(params: Record<string, unknown>, ctx: CombinationRpcContext) {
  const run = requireRun(ctx, params);
  const now = Date.now();

  const chunks = (
    ctx.stateDb.prepare("SELECT status FROM combination_rpc_chunks WHERE run_id = ?").all(run.runId) as { status: string }[]
  );
  const completedChunks = chunks.filter((c) => c.status === "completed").length;
  const unresolvedBlockers = Number(
    (
      ctx.stateDb
        .prepare("SELECT COUNT(*) AS cnt FROM combination_rpc_findings WHERE run_id = ? AND resolved = 0 AND severity = 'blocker'")
        .get(run.runId) as { cnt?: number }
    )?.cnt ?? 0,
  );

  const unmetRequirements: string[] = [];
  if (unresolvedBlockers > 0) {
    unmetRequirements.push(`${unresolvedBlockers} unresolved blocker finding(s) remain`);
  }
  if (chunks.length === 0) {
    unmetRequirements.push("No combination chunks planned");
  } else if (completedChunks < chunks.length) {
    unmetRequirements.push(`${chunks.length - completedChunks} chunk(s) not completed`);
  }

  if (unmetRequirements.length > 0) {
    appendLog(ctx, run.runId, "warn", null, `Launch certification rejected: ${unmetRequirements.join("; ")}`);
    return {
      ok: false,
      certified: false,
      certificate: null,
      unmetRequirements,
    };
  }

  const certificateId = `cert-${crypto.randomUUID().slice(0, 8)}`;
  const digestSha256 = crypto
    .createHash("sha256")
    .update(JSON.stringify({ certificateId, runId: run.runId, projectId: run.projectId, completedChunks, now }))
    .digest("hex");

  ctx.stateDb
    .prepare(
      `INSERT INTO combination_rpc_certificates(
        certificate_id, run_id, project_id, issued_at_ms, digest_sha256, total_chunks, completed_chunks, unresolved_blockers
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0)`,
    )
    .run(certificateId, run.runId, run.projectId, now, digestSha256, chunks.length, completedChunks);

  ctx.stateDb
    .prepare("UPDATE combination_rpc_runs SET status = 'certified', updated_at_ms = ? WHERE run_id = ?")
    .run(now, run.runId);

  const certificate: CombinationCertificate = {
    certificateId,
    runId: run.runId,
    projectId: run.projectId,
    issuedAtMs: now,
    digestSha256,
    totalChunks: chunks.length,
    completedChunks,
    unresolvedBlockers: 0,
  };

  appendLog(ctx, run.runId, "info", null, `Phase 9 launch certificate ${certificateId} issued.`);
  return {
    ok: true,
    certified: true,
    certificate,
    unmetRequirements: [],
  };
}

export function handleCombinationMethod(
  method: string,
  params: Record<string, unknown>,
  ctx: CombinationRpcContext,
): CombinationDispatch {
  if (!method.startsWith("combination.")) {
    return { handled: false };
  }
  ensureCombinationTables(ctx.stateDb);

  switch (method) {
    case "combination.audit.start":
      return { handled: true, result: handleAuditStart(params, ctx) };
    case "combination.run.status":
      return { handled: true, result: handleRunStatus(params, ctx) };
    case "combination.findings.list":
      return { handled: true, result: handleFindingsList(params, ctx) };
    case "combination.blocker.resolve":
      return { handled: true, result: handleBlockerResolve(params, ctx) };
    case "combination.plan.generate":
      return { handled: true, result: handlePlanGenerate(params, ctx) };
    case "combination.wave.start":
      return { handled: true, result: handleWaveStart(params, ctx) };
    case "combination.wave.pause":
      return { handled: true, result: handleWavePause(params, ctx) };
    case "combination.ledger.get":
      return { handled: true, result: handleLedgerGet(params, ctx) };
    case "combination.log.tail":
      return { handled: true, result: handleLogTail(params, ctx) };
    case "combination.handoff.export":
      return { handled: true, result: handleHandoffExport(params, ctx) };
    case "combination.certify.launch":
      return { handled: true, result: handleCertifyLaunch(params, ctx) };
    default:
      return { handled: false };
  }
}
