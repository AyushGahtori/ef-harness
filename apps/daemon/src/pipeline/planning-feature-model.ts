/** PlanningStage: the feature-model port (model guard, feature sessions, task author). */

import { createHash } from "node:crypto";
import path from "node:path";
import { bindKnowledgeGraph } from "@ef-harness/db";
import {
  TASK_AUTHOR_PROMPT_VERSION,
  TASK_AUTHOR_ROLE_PROMPT,
  TASK_AUTHOR_SCHEMA_GUIDE,
  TASK_AUTHOR_STAGE_GUIDE,
  TASK_DETAIL_SCHEMA,
  authorTasks,
  planAuthorWorld,
  deterministicFeaturePlan,
  deterministicOracle,
  deterministicOracleRepair,
  type StoredTaskDetail,
  type TaskAuthorCallMeta,
  type TaskAuthorNode,
  type TaskAuthorPort,
  type FeaturePlanDocument,
  type MasterPlan,
  type PlannerOracleModel,
} from "@ef-harness/planner";
import type { ModelSession } from "../models/model-session.js";
import {
  ModelSessionStore,
  hasSessionTables,
  sessionDbFromWriter,
} from "../models/model-session-store.js";
import { serializeForPrompt } from "../models/prompt-serialize.js";
import {
  assertOracleCandidate,
  assertPlannerCandidate,
  featureSlugOf,
  formatFeaturePlanError,
  normalizeFeaturePlanPayload,
  normalizeOracleAuthorPayload,
  planContextFromModelInput,
} from "./feature-plan-guard.js";
import type { PlanningStage } from "./planning-stage.js";
import {
  applyPatchedOutput,
  type ArchitectureFacts,
  FEATURE_PLANNER_SCHEMA_GUIDE,
  featureIdFromModelInput,
  type FeatureSessionFactory,
  isJsonRecord,
  MAX_FEATURE_REPAIRS,
  ORACLE_AUTHOR_SCHEMA_GUIDE,
  parseJsonRecord,
  readCheckpointDraft,
} from "./planning-stage-support.js";

export function resolveFeatureModel(
  self: PlanningStage,
  override?: PlannerOracleModel,
  projectSnapshot?: unknown,
): PlannerOracleModel {
  const explicit = override ?? self.defaultFeatureModel;
  if (explicit) return self.guardFeatureModel(explicit);
  if (self.modelGateway) return self.guardFeatureModel(null, projectSnapshot);
  return {
    complete: async (request) =>
      request.role === "feature-planner@1"
        ? deterministicFeaturePlan(request.input)
        : deterministicOracle(request.input),
  };
}

/**
 * Schema, write-scope, oracle-lint, diversity, and rubric checks run inside the
 * repair loop. A caller repair turn (oracle-author@1's own 1-shot) skips the
 * diversity floor because that payload is a partial case list the sealer merges.
 * If the repair still fails, the deterministic plan is returned so one feature
 * cannot crash Step 4. Repair-shaped oracle inputs use deterministicOracleRepair
 * because they do not carry the requirement list deterministicOracle expects.
 */
export function guardFeatureModel(
  self: PlanningStage,
  inner: PlannerOracleModel | null,
  projectSnapshot?: unknown,
): PlannerOracleModel {
  const adapter = inner ? null : (self.modelGateway?.adapterForRole("featurePlanner") ?? null);
  const sessionFactory = inner ? undefined : self.featureSessionFactory(projectSnapshot);
  return {
    complete: async (request) => {
      const featureId = featureIdFromModelInput(request.input);
      const originalInput = request.input;
      const guide =
        request.role === "feature-planner@1"
          ? FEATURE_PLANNER_SCHEMA_GUIDE
          : ORACLE_AUTHOR_SCHEMA_GUIDE;
      const ask = async (retryAttempt: number, extra: string) => {
        if (inner) {
          const nextInput =
            extra.length > 0 && isJsonRecord(originalInput)
              ? { ...originalInput, repairNote: extra }
              : originalInput;
          const raw = await inner.complete({
            ...request,
            input: nextInput,
            repair: extra.length > 0 ? { attempt: 1, reasons: [extra] } : request.repair,
          });
          return {
            parsed: isJsonRecord(raw) ? raw : null,
            model: "feature-model",
            finishReason: undefined as string | undefined,
          };
        }
        if (!adapter)
          return { parsed: null, model: "planner", finishReason: undefined as string | undefined };
        return adapter.completeTurn({
          // The system prompt is byte-identical on every call of this role (cache prefix):
          // repair notes go after the input as a second user message, never into the prompt.
          systemPrompt: [
            `You are executing ${request.role}. Return strictly one JSON object matching the schema.`,
            guide,
          ].join("\n"),
          zone2: "Return strictly one valid JSON object. No markdown prose.",
          messages: [
            { role: "user", text: serializeForPrompt(originalInput) },
            ...(extra.length > 0 ? [{ role: "user" as const, text: extra }] : []),
          ],
          expectJson: true,
          feature: featureId,
          stage: "planning",
          activityLabel: `${featureId} · ${request.role}`,
          taskProfile: { kind: "planning", criticality: "critical", retryAttempt },
          ...(self.planningAbort ? { signal: self.planningAbort.signal } : {}),
        });
      };
      const accept = (raw: Record<string, unknown>): unknown => {
        if (request.role === "feature-planner@1") {
          const context = planContextFromModelInput(originalInput, featureId);
          const normalized = normalizeFeaturePlanPayload(raw, {
            featureId: context?.featureId ?? featureId,
            featureSlug: featureSlugOf(context?.featureId ?? featureId),
            ...(context?.architectureContext?.featureRoot !== undefined
              ? { featureRoot: context.architectureContext.featureRoot }
              : {}),
            contracts: context?.contracts ?? [],
            entities: (context?.entities ?? []).map((entity) => ({
              id: entity.id,
              touches: entity.touches,
            })),
          });
          assertPlannerCandidate(normalized, context?.featureId ?? featureId, context);
          return normalized;
        }
        const normalized = normalizeOracleAuthorPayload(raw);
        assertOracleCandidate(normalized, originalInput, request.repair !== null);
        return normalized;
      };
      const fallback = () => {
        if (request.role === "feature-planner@1") return deterministicFeaturePlan(originalInput);
        if (request.repair !== null) return deterministicOracleRepair(originalInput);
        return deterministicOracle(originalInput);
      };
      const recordFallback = (message: string, stack?: string) => {
        self.deterministicFallbackCount += 1;
        const failurePacketPath =
          self.flightRecorder?.writeFailurePacket({
            projectId: self.stateDb.projectId,
            stage: "planning",
            role: request.role,
            featureId,
            errorCode: "schema_fallback",
            errorMessage: message,
            ...(stack ? { stack } : {}),
          }) ?? null;
        self.onLog?.("warn", "planning.feature_model.schema_fallback", {
          role: request.role,
          featureId,
          error: message,
          fallbackCount: self.deterministicFallbackCount,
          failurePacketPath,
        });
        return fallback();
      };
      const runWithSession = async (factory: FeatureSessionFactory): Promise<unknown> => {
        const session = factory.sessionFor(request.role, featureId);
        const common = {
          feature: featureId,
          stage: "planning",
          activityLabel: `${featureId} · ${request.role}`,
          ...(self.planningAbort ? { signal: self.planningAbort.signal } : {}),
        } as const;
        const first = await session.ask({
          instruction: serializeForPrompt(originalInput),
          taskProfile: { kind: "planning", criticality: "critical", retryAttempt: 0 },
          expectJson: true,
          ...common,
        });
        let base = isJsonRecord(first.parsed) ? first.parsed : null;
        if (base === null) return recordFallback("unparsed");
        let message: string;
        try {
          return accept(base);
        } catch (error) {
          message = formatFeaturePlanError(error);
          self.onLog?.("warn", "planning.feature_model.validation_failed", {
            role: request.role,
            featureId,
            error: message,
            retry: 1,
          });
        }
        // Repairs continue the same conversation and ask for a patch of the first output.
        for (let attempt = 1; attempt <= MAX_FEATURE_REPAIRS; attempt += 1) {
          const repaired = await session.repair({
            violations: [message],
            schemaId: request.role,
            ...common,
          });
          const next = applyPatchedOutput(repaired.parsed, base);
          if (typeof next === "string") {
            message = `the patch was rejected: ${next}`;
            continue;
          }
          base = next;
          try {
            return accept(base);
          } catch (error) {
            message = formatFeaturePlanError(error);
          }
        }
        return recordFallback(message);
      };
      try {
        if (sessionFactory !== undefined) return await runWithSession(sessionFactory);
        const first = await ask(0, "");
        const firstParsed = isJsonRecord(first.parsed) ? first.parsed : null;
        if (firstParsed) {
          try {
            return accept(firstParsed);
          } catch (error) {
            const message = formatFeaturePlanError(error);
            const failurePacketPath =
              self.flightRecorder?.writeFailurePacket({
                projectId: self.stateDb.projectId,
                stage: "planning",
                role: request.role,
                featureId,
                model: first.model,
                ...(first.finishReason ? { finishReason: first.finishReason } : {}),
                errorCode: "invalid_model_output",
                errorMessage: message,
                parsedTopLevelKeys: Object.keys(firstParsed),
                rawOutput: JSON.stringify(firstParsed),
                stack: error instanceof Error ? error.stack : undefined,
              }) ?? null;
            self.onLog?.("warn", "planning.feature_model.validation_failed", {
              role: request.role,
              featureId,
              error: message,
              retry: 1,
              failurePacketPath,
            });
            const repaired = await ask(
              1,
              `The previous JSON failed validation: ${message}. Fix ONLY those issues. Return strictly conforming JSON.`,
            );
            const repairedParsed = isJsonRecord(repaired.parsed) ? repaired.parsed : null;
            if (repairedParsed) return accept(repairedParsed);
          }
        }
      } catch (error) {
        return recordFallback(
          formatFeaturePlanError(error),
          error instanceof Error ? error.stack : undefined,
        );
      }
      return recordFallback("unparsed");
    },
  };
}

/**
 * One planning parent session per run (project-wide context as its snapshot), one fork per feature
 * planner, and a separate, never-forked session per feature for the oracle author. Undefined when
 * the gateway or the state database cannot hold sessions; the caller then sends single-shot prompts.
 */
export function featureSessionFactory(
  self: PlanningStage,
  projectSnapshot: unknown,
): FeatureSessionFactory | undefined {
  const gateway = self.modelGateway;
  if (
    gateway === undefined ||
    typeof gateway.sessions !== "function" ||
    projectSnapshot === undefined
  )
    return undefined;
  let db;
  try {
    db = sessionDbFromWriter(self.stateDb.writer);
    if (!hasSessionTables(db)) return undefined;
  } catch (error) {
    self.warn("planning-stage.feature_session_factory.failed", error);
    return undefined;
  }
  const sessions = gateway.sessions(new ModelSessionStore(db, self.now));
  const revision = createHash("sha256")
    .update(JSON.stringify(projectSnapshot))
    .digest("hex")
    .slice(0, 16);
  const projectId = self.stateDb.projectId;
  const touched = new Set<string>();
  let parent: ModelSession | undefined;
  const rolePrompt = (role: string, guide: string): string =>
    [`You are executing ${role}. Return strictly one JSON object matching the schema.`, guide].join(
      "\n",
    );
  const stageGuide = "Return strictly one valid JSON object. No markdown prose.";
  const fresh = (key: string, open: () => ModelSession): ModelSession => {
    // A new planning run starts a fresh conversation; the previous one stays for audit.
    let session = open();
    if (!touched.has(key)) {
      touched.add(key);
      if (session.history().length > 0) {
        session.close();
        session = open();
      }
    }
    return session;
  };
  return {
    sessionFor: (role, featureId) => {
      if (role === "feature-planner@1") {
        parent ??= sessions.open({
          projectId,
          stage: "planning",
          key: "features",
          revision,
          role: "featurePlanner",
          rolePrompt: rolePrompt(role, FEATURE_PLANNER_SCHEMA_GUIDE),
          stageGuide,
          snapshot: projectSnapshot,
          promptVersion: "feature-planner@1",
        });
        const root = parent;
        return fresh(`planner:${featureId}`, () => root.fork(featureId));
      }
      return fresh(`oracle:${featureId}`, () =>
        sessions.open({
          projectId,
          stage: "oracle",
          key: featureId,
          revision,
          role: "planner",
          rolePrompt: rolePrompt(role, ORACLE_AUTHOR_SCHEMA_GUIDE),
          stageGuide,
          promptVersion: "oracle-author@1",
        }),
      );
    },
  };
}

/** Stack rows, shared conventions and ADR titles from the locked architecture, read once per run. */
export function readArchitectureFacts(self: PlanningStage): ArchitectureFacts {
  const empty: ArchitectureFacts = {
    stack: [],
    conventions: [],
    errorEnvelope: undefined,
    adrs: [],
  };
  try {
    const rows = self.stateDb.writer.all(
      `SELECT id, kind, title, text, fields FROM nodes WHERE status = 'active' AND kind = 'arch_node' ORDER BY id`,
    ) as readonly Record<string, unknown>[];
    const stack: ArchitectureFacts["stack"][number][] = [];
    const adrs: { id: string; title: string }[] = [];
    const conventions: string[] = [];
    let errorEnvelope: string | undefined;
    for (const row of rows) {
      const fields = parseJsonRecord(row.fields);
      const role = fields.arch_role;
      if (role === "stack") {
        stack.push({
          name: String(row.title),
          ...(typeof fields.version === "string" ? { version: fields.version } : {}),
          ...(typeof fields.boundary === "string" ? { boundary: fields.boundary } : {}),
        });
      } else if (role === "convention" && row.id === "arch:conventions") {
        if (typeof row.text === "string" && row.text.length > 0) conventions.push(row.text);
        if (typeof fields.error_envelope === "string") errorEnvelope = fields.error_envelope;
      } else if (role === "adr" || fields.adr === true) {
        adrs.push({ id: String(row.id), title: String(row.title) });
      }
    }
    return { stack, conventions, errorEnvelope, adrs };
  } catch (error) {
    self.warn("planning-stage.read_architecture_facts.failed", error);
    return empty;
  }
}

/**
 * Writes the author's `task-detail@1` into `task.fields.detail` (with `detail_basis` and `detail_hash`) for
 * every task of the plan, so exports and worker briefs read the same text. With a model gateway the
 * `taskAuthor` role writes it through a session tree and a task whose packet hash is unchanged makes no
 * call; otherwise, or when the model cannot produce a valid detail, the deterministic author's text is stored.
 */
export async function authorTaskDetails(
  self: PlanningStage,
  featurePlans: readonly FeaturePlanDocument[],
  masterPlan: MasterPlan,
  options: { readonly useModel: boolean; readonly parallelism: number },
): Promise<void> {
  try {
    const nodeRows = self.stateDb.writer.all(
      `SELECT id, kind, title, text, fields, status FROM nodes WHERE status IN ('draft', 'active') ORDER BY id`,
    ) as readonly Record<string, unknown>[];
    const nodes = nodeRows.map((row) => ({
      id: String(row.id),
      kind: String(row.kind),
      title: String(row.title),
      text: typeof row.text === "string" ? row.text : "",
      status: String(row.status),
      fields: parseJsonRecord(row.fields),
    }));
    const world = planAuthorWorld({
      nodes,
      draft: readCheckpointDraft(path.dirname(self.stateDb.databasePath), (event, error) =>
        self.warn(event, error),
      ),
      featurePlans,
      tasks: [],
      masterPlan,
    });
    const stored = new Map<string, StoredTaskDetail>();
    for (const node of nodes) {
      if (node.fields.detail === undefined) continue;
      stored.set(node.id, {
        detail: node.fields.detail,
        hash: typeof node.fields.detail_hash === "string" ? node.fields.detail_hash : undefined,
        basis: typeof node.fields.detail_basis === "string" ? node.fields.detail_basis : undefined,
      });
    }
    const authored = await authorTasks({
      world,
      port: (options.useModel ? self.taskAuthorPort() : undefined) ?? null,
      stored,
      parallelism: options.parallelism,
      onFallback: (taskId, reason) => {
        self.onLog?.("warn", "planning.task_author.fallback", { taskId, reason });
      },
    });
    const kg = bindKnowledgeGraph(self.stateDb);
    const mutations: Array<{
      op: "update";
      id: string;
      class: "compatible";
      fields: Record<string, unknown>;
    }> = [];
    for (const node of nodes) {
      const result = authored.get(node.id);
      if (result === undefined || node.kind === "contract" || node.kind === "entity") continue;
      if (result.cached && node.fields.detail_hash === result.hash) continue;
      mutations.push({
        op: "update",
        id: node.id,
        class: "compatible",
        fields: {
          ...node.fields,
          detail: result.detail,
          detail_basis: result.basis,
          detail_hash: result.hash,
        },
      });
    }
    self.taskAuthorStats = {
      tasks: authored.size,
      cached: [...authored.values()].filter((item) => item.cached).length,
      model: [...authored.values()].filter((item) => item.basis === "model" && !item.cached).length,
      calls: [...authored.values()].reduce((sum, item) => sum + item.modelCalls, 0),
    };
    if (mutations.length === 0) return;
    kg.commitChangeSet({
      origin: "planner",
      author: "task-author@1",
      summary: `task detail for ${String(mutations.length)} tasks`,
      nodes: mutations,
    });
  } catch (error) {
    // The renderer derives the same detail offline, so a failed store only costs the cache.
    self.onLog?.("warn", "planning.task_author.failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Session tree for the task author: a parent holding the plan-wide part as its snapshot, a fork per
 * feature carrying the feature part, a fork per task carrying the task part. Undefined when the
 * gateway or the state database cannot hold sessions.
 */
export function taskAuthorPort(self: PlanningStage): TaskAuthorPort | undefined {
  const gateway = self.modelGateway;
  if (gateway === undefined || typeof gateway.sessions !== "function") return undefined;
  let db;
  try {
    db = sessionDbFromWriter(self.stateDb.writer);
    if (!hasSessionTables(db)) return undefined;
  } catch (error) {
    self.warn("planning-stage.task_author_port.failed", error);
    return undefined;
  }
  const sessions = gateway.sessions(new ModelSessionStore(db, self.now));
  const projectId = self.stateDb.projectId;
  const wrap = (session: ModelSession, open: (key: string) => ModelSession): TaskAuthorNode => {
    const common = (meta: TaskAuthorCallMeta) =>
      ({
        taskId: meta.taskId,
        feature: meta.featureId,
        stage: "planning",
        activityLabel: `${meta.taskId} · task-author`,
        ...(self.planningAbort ? { signal: self.planningAbort.signal } : {}),
      }) as const;
    return {
      fork: (key) => {
        // A new run starts a fresh conversation; the previous one stays for audit.
        let child = open(key);
        if (child.history().length > 0) {
          child.close();
          child = open(key);
        }
        return wrap(child, (inner) => child.fork(inner));
      },
      prime: (text) => session.prime(text),
      ask: async (instruction, meta) => {
        const result = await session.ask({
          instruction,
          taskProfile: { kind: "planning", criticality: "critical", retryAttempt: 0 },
          expectJson: true,
          ...common(meta),
        });
        return isJsonRecord(result.parsed) ? result.parsed : null;
      },
      repair: async (violations, meta) => {
        const result = await session.repair({
          violations: [...violations],
          schemaId: TASK_DETAIL_SCHEMA,
          ...common(meta),
        });
        return isJsonRecord(result.parsed) ? result.parsed : null;
      },
    };
  };
  return {
    open: (shared) => {
      const revision = createHash("sha256")
        .update(JSON.stringify(shared))
        .update(TASK_AUTHOR_PROMPT_VERSION)
        .digest("hex")
        .slice(0, 16);
      const parent = sessions.open({
        projectId,
        stage: "task-author",
        key: "tasks",
        revision,
        role: "taskAuthor",
        rolePrompt: `${TASK_AUTHOR_ROLE_PROMPT}\n${TASK_AUTHOR_SCHEMA_GUIDE}`,
        stageGuide: TASK_AUTHOR_STAGE_GUIDE,
        snapshot: shared,
        promptVersion: TASK_AUTHOR_PROMPT_VERSION,
      });
      return wrap(parent, (key) => parent.fork(key));
    },
  };
}
