import { bindKnowledgeGraph, bindKnowledgeSearch, type ProjectStateDb, type SqlValue } from "@ef-harness/db";
import {
  LeaseFencedError,
  bindKnowledgeService,
  type ArtifactManager,
  type AttemptMcpDependencies,
  type EpochAuthority,
  type HarnessRunEngine as AttemptCommandRunner,
} from "@ef-harness/mcp-server";
import { attemptSiblingPaths, type HarnessRunEngine, type LocalArtifactManager } from "@ef-harness/sandbox";

/**
 * The toolbox a worker gets through its per-attempt MCP lease.
 *
 * `kb.get`, `kb.search`, `harness.run` and `harness.read_result` answer from the kernel: knowledge reads the project `state.db`, `harness.run` executes in the
 * sandboxed worktree, and `harness.read_result` reads the artifact the command produced. A caller may
 * pass `ports` for more tools. Every other port keeps the callable-idle shape so an unleased tool is rejected by the server's lease check
 * instead of blowing up with a `TypeError` deep inside a dependency.
 */

function sqlAll(db: ProjectStateDb, sql: string, params: readonly SqlValue[] = []): Array<Record<string, unknown>> {
  return db.writer.prepare(sql).all(params) as Array<Record<string, unknown>>;
}


/** Epoch authority: the lease is only current while its attempt row is `running` at that epoch. */
function epochAuthority(db: ProjectStateDb, expectedEpoch: number, attemptId: string): EpochAuthority {
  return {
    async assertCurrentEpoch(input): Promise<void> {
      const row = sqlAll(db, "SELECT epoch, state, task, runtime FROM attempts WHERE id = ?", [input.attemptId])[0];
      if (row === undefined) throw new LeaseFencedError();
      // The caller's epoch must match both the lease this toolbox was built for and the attempt row.
      if (input.epoch !== expectedEpoch) throw new LeaseFencedError();
      if (Number(row.epoch ?? -1) !== input.epoch) throw new LeaseFencedError();
      if (String(row.state ?? "") !== "running") throw new LeaseFencedError();
      if (input.attemptId !== attemptId) throw new LeaseFencedError();
      // `task_runtime.epoch` is the canonical task-level fence; when the row exists it must agree.
      // A merge or repair attempt is not an attempt of its task: the task's own counter does not fence it.
      const task = typeof row.task === "string" && row.runtime !== "merge" ? row.task : null;
      if (task !== null) {
        const runtime = sqlAll(db, "SELECT epoch, holder_attempt FROM task_runtime WHERE task = ?", [task])[0];
        if (runtime !== undefined) {
          if (Number(runtime.epoch ?? -1) !== input.epoch) throw new LeaseFencedError();
          const holder = typeof runtime.holder_attempt === "string" ? runtime.holder_attempt : null;
          if (holder !== null && holder !== input.attemptId) throw new LeaseFencedError();
        }
      }
    },
  };
}


/** `harness.run` executes in the attempt worktree through the sandbox engine. */
function providerName(tier: string): string | null {
  if (tier === "A") return "MXC";
  if (tier === "B") return "Sandbox users";
  if (tier === "C") return "Restricted token";
  if (tier === "D") return "Container / WSL2";
  return null;
}

function commandRunner(
  engine: HarnessRunEngine,
  worktreePath: string,
  owned: Set<string>,
): AttemptCommandRunner {
  return {
    async run(input) {
      const result = await engine.executeSandboxedCommand({
        attemptId: input.attemptId,
        projectId: input.projectId,
        taskId: input.taskId,
        worktreePath,
        attemptTempDir: attemptSiblingPaths(worktreePath).tempPath,
        command: input.command,
        timeoutMs: 60_000,
        priority: "worker",
        ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
      });
      if (result.artifactId.length > 0) owned.add(result.artifactId);
      return {
        command: input.command,
        cwd: input.cwd ?? worktreePath,
        exitCode: result.exitCode,
        summary: result.summary,
        tier: result.tier,
        provider: providerName(result.tier),
        unsandboxedOptIn: false,
        ...(result.artifactId.length > 0 ? { artifactId: result.artifactId } : {}),
      };
    },
  };
}

function refusedRunner(worktreePath: string, reason: string): AttemptCommandRunner {
  return {
    async run(input) {
      return { command: input.command, cwd: input.cwd ?? worktreePath, exitCode: 1, summary: reason, tier: "none", provider: null, unsandboxedOptIn: false };
    },
  };
}

/**
 * `harness.read_result` reads the full artifact body the sandbox stored. The engine truncates its
 * summaries, so the raw artifact is the only complete answer.
 */
function artifactReader(artifacts: LocalArtifactManager, projectId: string, owned: ReadonlySet<string>): ArtifactManager {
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
        declared: owned.has(input.artifactId),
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
  /** The answers to tools beyond the four above, bound by the caller to this attempt and no other. */
  readonly ports?: Partial<Pick<AttemptMcpDependencies, "dependencyIntents" | "askOwner" | "disputeTest" | "blocked" | "assumptions">>;
  /** Why `harness.run` runs nothing, when it must not. */
  readonly runRefused?: string;
}

export function createAttemptToolbox(input: AttemptToolboxInput): AttemptMcpDependencies {
  // Artifacts this attempt produced itself; only those are declared for `harness.read_result`.
  const ownedArtifactIds = new Set<string>();
  return withOverrides({
    epoch: epochAuthority(input.stateDb, input.epoch, input.attemptId),
    // Kernel knowledge service: versioned reads, edge read-sets and FTS ranking, with sealed nodes
    // filtered in SQL and again in the service.
    knowledge: bindKnowledgeService(bindKnowledgeGraph(input.stateDb), bindKnowledgeSearch(input.stateDb)),
    runner: input.runRefused === undefined ? commandRunner(input.engine, input.worktreePath, ownedArtifactIds) : refusedRunner(input.worktreePath, input.runRefused),
    artifacts: artifactReader(input.artifacts, input.projectId, ownedArtifactIds),
    ...input.ports,
  });
}
