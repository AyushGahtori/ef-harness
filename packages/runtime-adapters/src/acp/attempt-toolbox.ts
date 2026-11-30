import type { ProjectStateDb, SqlValue } from "@ef-harness/db";
import {
  LeaseFencedError,
  type ArtifactManager,
  type AttemptMcpDependencies,
  type EpochAuthority,
  type HarnessRunEngine as AttemptCommandRunner,
  type KnowledgeNode,
  type KnowledgeSearchService,
} from "@ef-harness/mcp-server";
import type { HarnessRunEngine, LocalArtifactManager } from "@ef-harness/sandbox";

/**
 * The toolbox a worker gets through its per-attempt MCP lease.
 *
 * Only four tools are leased (`kb.get`, `kb.search`, `harness.run`, `harness.read_result`) and all
 * four answer from the kernel: knowledge reads the project `state.db`, `harness.run` executes in the
 * sandboxed worktree, and `harness.read_result` reads the artifact the command produced. Every other
 * port keeps the callable-idle shape so an unleased tool is rejected by the server's lease check
 * instead of blowing up with a `TypeError` deep inside a dependency.
 */

function sqlAll(db: ProjectStateDb, sql: string, params: readonly SqlValue[] = []): Array<Record<string, unknown>> {
  return db.writer.prepare(sql).all(params) as Array<Record<string, unknown>>;
}

function asFields(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return parsed !== null && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function isConcealed(fields: Record<string, unknown>): boolean {
  return fields.sealed === true || fields.visibility === "held_back";
}

function toKnowledgeNode(row: Record<string, unknown>): KnowledgeNode | null {
  const id = typeof row.id === "string" ? row.id : null;
  if (id === null) return null;
  const fields = asFields(row.fields);
  if (isConcealed(fields)) return null;
  const status = typeof row.status === "string" ? row.status : "active";
  return {
    id,
    kind: typeof row.kind === "string" ? row.kind : "node",
    version: Number(row.version ?? 1),
    contentHash: typeof row.content_hash === "string" ? row.content_hash : "",
    title: typeof row.title === "string" ? row.title : id,
    text: typeof row.text === "string" ? row.text : "",
    fields,
    status: status === "draft" || status === "retired" || status === "superseded" ? status : "active",
    visibility: "visible",
  };
}

/** Epoch authority: the lease is only current while its attempt row is `running` at that epoch. */
function epochAuthority(db: ProjectStateDb, expectedEpoch: number, attemptId: string): EpochAuthority {
  return {
    async assertCurrentEpoch(input): Promise<void> {
      const row = sqlAll(db, "SELECT epoch, state FROM attempts WHERE id = ?", [input.attemptId])[0];
      if (row === undefined) throw new LeaseFencedError();
      // The caller's epoch must match both the lease this toolbox was built for and the attempt row.
      if (input.epoch !== expectedEpoch) throw new LeaseFencedError();
      if (Number(row.epoch ?? -1) !== input.epoch) throw new LeaseFencedError();
      if (String(row.state ?? "") !== "running") throw new LeaseFencedError();
      if (input.attemptId !== attemptId) throw new LeaseFencedError();
    },
  };
}

/** Knowledge reads straight out of the project graph; sealed/held-back nodes stay invisible. */
function knowledgeService(db: ProjectStateDb): KnowledgeSearchService {
  const get = async (input: { id: string; latest: boolean }): Promise<KnowledgeNode | null> => {
    const row = sqlAll(db, "SELECT id, kind, version, content_hash, title, text, fields, status FROM nodes WHERE id = ?", [
      input.id,
    ])[0];
    if (row === undefined) return null;
    const node = toKnowledgeNode(row);
    if (node === null) return null;
    return node.status === "active" ? node : null;
  };
  return {
    async currentRevision(): Promise<number> {
      const row = sqlAll(db, "SELECT COALESCE(MAX(rev), 0) AS rev FROM change_sets")[0];
      return Number(row?.rev ?? 0);
    },
    async search(input): Promise<KnowledgeNode[]> {
      const needle = input.query.trim().toLowerCase();
      if (needle.length === 0) return [];
      const rows = sqlAll(
        db,
        "SELECT id, kind, version, content_hash, title, text, fields, status FROM nodes WHERE status = 'active' ORDER BY id",
      );
      const nodes: KnowledgeNode[] = [];
      for (const row of rows) {
        const node = toKnowledgeNode(row);
        if (node === null) continue;
        const hay = `${node.id}\n${node.title}\n${node.text}`.toLowerCase();
        if (!hay.includes(needle)) continue;
        nodes.push(node);
        if (nodes.length >= 10) break;
      }
      return nodes;
    },
    async get(input): Promise<KnowledgeNode | null> {
      return get({ id: input.id, latest: input.latest ?? true });
    },
    async neighbors(): Promise<null> {
      return null;
    },
    async contract(input): Promise<KnowledgeNode | null> {
      const node = await get({ id: input.id, latest: input.latest ?? true });
      return node !== null && node.kind === "contract" ? node : null;
    },
    async why(input): Promise<{ nodes: KnowledgeNode[] } | null> {
      const node = await get({ id: input.id, latest: true });
      return node === null ? null : { nodes: [node] };
    },
    async listRulesForTags(): Promise<readonly { id: string; title: string }[]> {
      const rows = sqlAll(db, "SELECT id, title FROM nodes WHERE kind = 'rule' AND status = 'active' ORDER BY id");
      return rows
        .filter((row) => typeof row.id === "string")
        .map((row) => ({ id: String(row.id), title: typeof row.title === "string" ? row.title : String(row.id) }));
    },
  };
}

/** `harness.run` executes in the attempt worktree through the sandbox engine. */
function commandRunner(engine: HarnessRunEngine, worktreePath: string): AttemptCommandRunner {
  return {
    async run(input) {
      const result = await engine.executeSandboxedCommand({
        attemptId: input.attemptId,
        projectId: input.projectId,
        taskId: input.taskId,
        worktreePath,
        command: input.command,
        timeoutMs: 60_000,
        priority: "worker",
        ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
      });
      return {
        command: input.command,
        cwd: input.cwd ?? worktreePath,
        exitCode: result.exitCode,
        summary: result.summary,
        ...(result.artifactId.length > 0 ? { artifactId: result.artifactId } : {}),
      };
    },
  };
}

/**
 * `harness.read_result` reads the full artifact body the sandbox stored. The engine truncates its
 * summaries, so the raw artifact is the only complete answer.
 */
function artifactReader(artifacts: LocalArtifactManager, projectId: string): ArtifactManager {
  const read = async (artifactId: string): Promise<string | null> => {
    try {
      return (await artifacts.readRaw(artifactId)).toString("utf8");
    } catch {
      return null;
    }
  };
  return {
    async readResult(input) {
      const content = await read(input.artifactId);
      if (content === null) return null;
      return {
        id: input.artifactId,
        projectId,
        status: "accepted",
        kind: "command_output",
        visibility: "visible",
        declared: true,
        content,
        source: input.artifactId,
      };
    },
    async readLog(input) {
      const content = await read(input.artifactId);
      if (content === null) return null;
      const start = input.range?.start ?? 0;
      const end = input.range?.end ?? content.length;
      const text = input.query === undefined ? content.slice(start, end) : content.slice(start, end);
      return {
        artifactId: input.artifactId,
        text,
        visibility: "visible",
        kind: "command_output",
        source: input.artifactId,
      };
    },
  };
}

/** Callable at any depth, so an untouched port returns null instead of throwing a `TypeError`. */
function idlePort(): unknown {
  const handler: ProxyHandler<(...args: readonly unknown[]) => unknown> = {
    get(_target, property) {
      if (property === "then") return undefined;
      return idle;
    },
    apply() {
      return Promise.resolve(null);
    },
  };
  const idle: unknown = new Proxy(function idlePort() {}, handler);
  return idle;
}

function withOverrides(overrides: Partial<AttemptMcpDependencies>): AttemptMcpDependencies {
  const base = idlePort() as object;
  return new Proxy(base, {
    get(target, property, receiver) {
      if (typeof property === "string" && Object.prototype.hasOwnProperty.call(overrides, property)) {
        return (overrides as Record<string, unknown>)[property];
      }
      return Reflect.get(target, property, receiver) as unknown;
    },
  }) as AttemptMcpDependencies;
}

export interface AttemptToolboxInput {
  readonly stateDb: ProjectStateDb;
  readonly projectId: string;
  readonly taskId: string;
  readonly attemptId: string;
  readonly epoch: number;
  readonly worktreePath: string;
  readonly engine: HarnessRunEngine;
  readonly artifacts: LocalArtifactManager;
}

export function createAttemptToolbox(input: AttemptToolboxInput): AttemptMcpDependencies {
  return withOverrides({
    epoch: epochAuthority(input.stateDb, input.epoch, input.attemptId),
    knowledge: knowledgeService(input.stateDb),
    runner: commandRunner(input.engine, input.worktreePath),
    artifacts: artifactReader(input.artifacts, input.projectId),
  });
}
