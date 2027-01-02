/** PlanningStage: the feature-model port (model guard, feature sessions, task author). */

import { readWalkFixes } from "./plan-walk.js";
import { ownTestCommand } from "./own-test-command.js";
import { fitPlanChecks } from "./check-fitting.js";
import { saveCheckNotes } from "./plan-walk.js";
import { isTransientNetworkError, networkRetryDelaysWithin, withNetworkRetry } from "./network-retry.js";
import { RUNTIME_LIMITS } from "../config/runtime-limits.js";
import { SavedProviderKeyUnavailableError } from "../connections/usage-and-keys.js";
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
  settleSignatures,
  planAuthorWorld,
  deterministicFeaturePlan,
  deterministicOracle,
  deterministicOracleRepair,
  impossibleSteps,
  ACCOUNT_ROUTE,
  acceptanceProof,
  journeyGaps,
  parseJourneySteps,
  localDay,
  relativeDates,
  type StoredTaskDetail,
  type TaskAuthorCallMeta,
  type TaskAuthorNode,
  type TaskAuthorPort,
  type FeaturePlanDocument,
  type MasterPlan,
  type PlannerOracleModel,
} from "@ef-harness/planner";
import { primedGate } from "../models/cache-primer.js";
import type { ModelSession } from "../models/model-session.js";
import {
  ModelSessionStore,
  hasSessionTables,
  sessionDbFromWriter,
} from "../models/model-session-store.js";
import { serializeForPrompt } from "../models/prompt-serialize.js";
import { askAgainForUnrunnable, unrunnableChecks, unrunnableNote } from "./unrunnable-checks.js";
import { saveWeakParts } from "./plan-walk.js";
import { readProductPlan } from "./product-plan-stage.js";
import { plannerPromptInput } from "./planner-prompt-input.js";
import {
  assertOracleCandidate,
  assertPlannerCandidate,
  attachExportVisibleCheck,
  featureSlugOf,
  formatFeaturePlanError,
  normalizeFeaturePlanPayload,
  normalizeOracleAuthorPayload,
  planContextFromModelInput,
} from "./feature-plan-guard.js";
import type { PlanningStage } from "./planning-stage.js";
import { draftFiles, type DraftTaskDetail } from "./draft-files.js";
import { readScreensByFeature,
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
  signal?: AbortSignal,
): PlannerOracleModel {
  const explicit = override ?? self.defaultFeatureModel;
  if (explicit) return self.guardFeatureModel(explicit, undefined, signal);
  if (self.modelGateway) return self.guardFeatureModel(null, projectSnapshot, signal);
  return {
    complete: async (request) => {
      if (request.role !== "feature-planner@1") return deterministicOracle(request.input);
      // The stand-in exists only when the run opted in; then G3 skips it (planning-plan-gate.ts). Without the opt-in it stays blocking.
      if (self.allowDeterministicFallback) self.featureFallbackIds.add(String((request.input as { featureId: unknown }).featureId));
      return deterministicFeaturePlan(request.input as Parameters<typeof deterministicFeaturePlan>[0]);
    },
  };
}

/** No model provider is connected for feature planning (no saved key). The stage fails and tells the owner to add the key. */
export class PlanningProviderMissingError extends Error {
  constructor() {
    super("No model provider key is available for planning");
    this.name = "PlanningProviderMissingError";
  }
}

/** A feature the model could not plan within its repairs. Raised for a feature; the stage collects them and fails listing each one. */
export class FeaturePlanUnrecoverableError extends Error {
  readonly featureId: string;
  readonly role: string;
  constructor(featureId: string, role: string, detail: string) {
    super(`Could not plan ${featureId} (${role}): ${detail}`);
    this.name = "FeaturePlanUnrecoverableError";
    this.featureId = featureId;
    this.role = role;
  }
}

/**
 * Reads the provider key, and retries that read once, before deciding whether task authoring may start.
 * A templated feature or a key read that fails both times does not call `author`.
 */
export async function startAuthorTaskDetails(input: {
  readonly templated: boolean;
  readonly readKey: () => Promise<unknown>;
  readonly author: () => Promise<void>;
}): Promise<{ readonly keyAttempts: number; readonly started: boolean }> {
  let keyAttempts = 0;
  let keyOk = false;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    keyAttempts += 1;
    try {
      await input.readKey();
      keyOk = true;
      break;
    } catch {
      keyOk = false;
    }
  }
  if (input.templated || !keyOk) return { keyAttempts, started: false };
  await input.author();
  return { keyAttempts, started: true };
}

/**
 * The stage's sign-in check, then `author`. The model writes only when no feature was templated and there is a model to
 * call; otherwise the built-in texts are written. Either way every task of the plan exists, the last wiring task too.
 */
export async function startAuthorTaskDetailsForStage(
  self: PlanningStage,
  author: (useModel: boolean) => Promise<void>,
): Promise<void> {
  const decision = await startAuthorTaskDetails({
    templated: self.featureFallbackIds.size > 0,
    readKey: async () => {
      await self.modelGateway?.probeSavedProviderKey();
    },
    author: () => author(true),
  });
  if (!decision.started) {
    self.onLog?.("info", "planning.task_author.skipped", {
      templated: self.featureFallbackIds.size,
      keyAttempts: decision.keyAttempts,
    });
    if (self.featureFallbackIds.size === 0) {
      self.onPipelineActivity?.({ stage: "planning", kind: "check", status: "done", text: "No model is connected, so each task has the short built-in text. Connect one and plan again for full texts." });
    }
    await author(false);
  }
}

/**
 * True when a failed feature call must stop the run instead of becoming a stand-in plan: an aborted run, a credential the
 * user has to repair, a feature the stage already could not plan, or a network failure that the retries did not clear.
 */
export function mustRethrow(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (error instanceof FeaturePlanUnrecoverableError) return true;
  if (error instanceof SavedProviderKeyUnavailableError) return true;
  if (error instanceof PlanningProviderMissingError) return true;
  return isTransientNetworkError(error);
}

/** The repair message a model needs: the bad value quoted, the expected form, and the feature's contract routes. */
export function repairHint(error: unknown, raw: unknown, routes: readonly string[]): string {
  const message = formatFeaturePlanError(error);
  const hints: string[] = [];
  if (/export_name/.test(message)) {
    hints.push(`export_name was ${quoteFound(raw, "export_name")}; use a non-empty export name, or null when the check exports nothing`);
  }
  if (/entry_point/.test(message)) {
    hints.push(`entry_point was ${quoteFound(raw, "entry_point")}; use a non-empty file path such as src/<feature>/<file>.ts`);
  }
  if (routes.length > 0 && (hints.length > 0 || /contract/i.test(message))) {
    hints.push(`this feature's contract routes are ${routes.join(", ")}`);
  }
  return hints.length > 0 ? `${message}. ${hints.join(". ")}` : message;
}

/**
 * After the last repair, keep a plan when its only remaining error is a missing visible check
 * and the owning task exports a name we can turn into a module check. Other errors stay failures.
 */
function recoverVisibleChecks(
  raw: Record<string, unknown>,
  error: unknown,
  acceptPlan: (value: Record<string, unknown>) => unknown,
): unknown | undefined {
  let current = raw;
  let pending: unknown = error;
  for (let step = 0; step < 8; step += 1) {
    const covered = attachExportVisibleCheck(current, pending);
    if (covered === null) return undefined;
    try {
      return acceptPlan(covered);
    } catch (next) {
      pending = next;
      current = covered;
    }
  }
  return undefined;
}

/** The first value stored under `key` anywhere in the payload, quoted, or "missing" when there is none. */
function quoteFound(value: unknown, key: string, depth = 0): string {
  if (depth > 8) return "missing";
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = quoteFound(item, key, depth + 1);
      if (found !== "missing") return found;
    }
    return "missing";
  }
  if (!isJsonRecord(value)) return "missing";
  if (key in value) return JSON.stringify(value[key]) ?? "missing";
  for (const child of Object.values(value)) {
    const found = quoteFound(child, key, depth + 1);
    if (found !== "missing") return found;
  }
  return "missing";
}

/**
 * Schema, write-scope, oracle-lint, diversity, and rubric checks run inside the repair loop. A caller repair turn
 * (oracle-author@1's own 1-shot) skips the diversity floor because that payload is a partial case list the sealer merges.
 * When the repairs are used up: with `allowDeterministicFallback` (offline and test runs only) the deterministic plan is
 * returned and the feature is marked as a fallback; otherwise the feature fails with a FeaturePlanUnrecoverableError.
 * Repair-shaped oracle inputs use deterministicOracleRepair because they do not carry the requirement list deterministicOracle expects.
 */
export function guardFeatureModel(
  self: PlanningStage,
  inner: PlannerOracleModel | null,
  projectSnapshot?: unknown,
  signal?: AbortSignal,
): PlannerOracleModel {
  const adapter = inner ? null : (self.modelGateway?.adapterForRole("featurePlanner") ?? null);
  const sessionFactory = inner ? undefined : self.featureSessionFactory(projectSnapshot);
  return {
    complete: async (request) => {
      const featureId = featureIdFromModelInput(request.input);
      const originalInput = request.input;
      const context = request.role === "feature-planner@1" ? planContextFromModelInput(originalInput, featureId) : null;
      // Where the design lets an account be made: a journey that signs in goes there first.
      const accountRoutes = context === null || !self.stateDb.writer ? [] : [...readScreensByFeature(self.stateDb).values()].flat().map((screen) => screen.route).filter((route) => ACCOUNT_ROUTE.test(route));
      // Repair hints from the completeness gate, for this feature only. Set on a repair run.
      const gateNotes = request.role === "feature-planner@1" ? (self.gateRepairNotes[featureId] ?? []) : [];
      const routes = (context?.contracts ?? []).flatMap((contract) =>
        typeof (contract as { route?: unknown }).route === "string" ? [(contract as { route: string }).route] : [],
      );
      // Every model call for this feature: a dropped connection waits and tries the same call again. An aborted run makes no call.
      const modelCall = <T>(call: () => Promise<T>): Promise<T> => {
        if (signal?.aborted) return Promise.reject(new Error("Planning was cancelled."));
        return withNetworkRetry(call, {
          ...(signal ? { signal } : {}),
          delaysMs: self.networkRetryDelaysMs ?? networkRetryDelaysWithin(RUNTIME_LIMITS.gatewayRetryDelaysMs.length),
          onRetry: (attempt, error, delayMs) =>
            self.onLog?.("warn", "planning.feature_model.network_retry", {
              role: request.role,
              featureId,
              attempt,
              delayMs,
              reason: error instanceof Error ? error.message : String(error),
            }),
        });
      };
      const guide =
        request.role === "feature-planner@1"
          ? FEATURE_PLANNER_SCHEMA_GUIDE
          : ORACLE_AUTHOR_SCHEMA_GUIDE;
      const order = self.featureOrder ?? [];
      const position = order.indexOf(featureId);
      const part = position < 0 ? {} : { part: { index: position + 1, total: order.length } };
      const ask = async (retryAttempt: number, extra: string) => {
        if (inner) {
          const nextInput =
            extra.length > 0 && isJsonRecord(originalInput)
              ? { ...originalInput, repairNote: extra }
              : originalInput;
          const raw = await modelCall(() =>
            inner.complete({
              ...request,
              input: nextInput,
              repair: extra.length > 0 ? { attempt: 1, reasons: [extra] } : request.repair,
            }),
          );
          return {
            parsed: isJsonRecord(raw) ? raw : null,
            model: "feature-model",
            finishReason: undefined as string | undefined,
          };
        }
        if (!adapter) {
          // A real run without a provider key must not become a stand-in plan. Offline runs keep the deterministic path.
          if (!self.allowDeterministicFallback) throw new PlanningProviderMissingError();
          return { parsed: null, model: "planner", finishReason: undefined as string | undefined };
        }
        return modelCall(() =>
          adapter.completeTurn({
            // The system prompt is byte-identical on every call of this role (cache prefix):
            // repair notes go after the input as a second user message, never into the prompt.
            systemPrompt: [
              `You are executing ${request.role}. Return strictly one JSON object matching the schema.`,
              guide,
            ].join("\n"),
            zone2: "Return strictly one valid JSON object. No markdown prose.",
            messages: [
              { role: "user", text: serializeForPrompt(plannerPromptInput(originalInput)) },
              ...(extra.length > 0 ? [{ role: "user" as const, text: extra }] : []),
              ...(gateNotes.length > 0
                ? [{ role: "user" as const, text: `The last plan failed these checks. Fix each one: ${gateNotes.join(" ")}` }]
                : []),
            ],
            expectJson: true,
            feature: featureId,
            stage: "planning",
            activityLabel: `${featureId} · ${request.role}`,
            ...part,
            attempt: retryAttempt + 1,
            taskProfile: { kind: "planning", criticality: "critical", retryAttempt },
            ...(signal ? { signal } : {}),
          }),
        );
      };
      const askedAgain = (raw: Record<string, unknown>, accepted: unknown, again: (note: string) => Promise<Record<string, unknown> | null>): Promise<unknown> =>
        request.role !== "feature-planner@1"
          ? Promise.resolve(accepted)
          : askAgainForUnrunnable({
              raw,
              accepted,
              ask: again,
              validate: accept,
              contracts: context?.contracts ?? [],
              accountRoutes,
              rethrow: (error) => {
                if (mustRethrow(error, signal)) throw error;
              },
            });
      // Also only said along with another fault: a task left without "delivers" is not worth a call of its own.
      const groundwork = (raw: Record<string, unknown>): string => {
        const items = context?.architectureContext?.product?.items ?? [];
        const tasks = (Array.isArray(raw.tasks) ? raw.tasks : []) as readonly { id?: unknown; delivers?: unknown }[];
        const silent = tasks.filter((task) => !Array.isArray(task.delivers) || task.delivers.length === 0).map((task) => String(task.id));
        if (items.length === 0 || silent.length === 0) return "";
        return `These tasks have no "delivers": ${silent.join(", ")}. A groundwork task names the capability it is groundwork for.`;
      };
      // An unproven journey is mentioned only in a repair call that is being made anyway: it never causes one.
      const unproven = (raw: Record<string, unknown>): string => {
        if (context === null) return "";
        const requirements = context.requirements.map((requirement) => ({ id: requirement.id, title: requirement.title, text: requirement.ears }));
        const gaps = journeyGaps(requirements, parseJourneySteps(raw.journey));
        const prose = unrunnableChecks(raw);
        const never = impossibleSteps(parseJourneySteps(raw.journey), context.contracts, accountRoutes);
        const capabilities = context.architectureContext?.product?.capabilities ?? [];
        const proves = Array.isArray(raw.proves) ? raw.proves.filter((ref): ref is string => typeof ref === "string") : [];
        const unshown = acceptanceProof(capabilities, proves, parseJourneySteps(raw.journey)).open;
        return [
          gaps.length === 0 ? "" : `Also make the journey prove these, which it does not yet: ${gaps.map((gap) => gap.phrase).join("; ")}.`,
          prose.length === 0 ? "" : unrunnableNote(prose),
          never.length === 0 ? "" : `These journey steps can never pass. ${never.join(" ")}`,
          unshown.length === 0 ? "" : `The journey does not yet show these acceptance cases: ${unshown.join(", ")}. Show them and name them in "proves".`,
          groundwork(raw),
        ].filter(Boolean).join(" ");
      };
      // Set for the last try after the repairs: what no task delivers is then an open point, not a failed plan.
      let deliversOpen = false;
      const openDelivers = (accepted: unknown): unknown => {
        const items = planContextFromModelInput(originalInput, featureId)?.architectureContext?.product?.items ?? [];
        const doc = accepted as { tasks?: readonly { delivers?: unknown }[]; wiring_tasks?: readonly { delivers?: unknown }[]; feature_integration?: { delivers?: unknown } };
        const delivered = new Set([...(doc.tasks ?? []), ...(doc.wiring_tasks ?? []), doc.feature_integration ?? {}].flatMap((task) => (Array.isArray(task.delivers) ? task.delivers : [])));
        const missing = items.filter((item) => item.required && !delivered.has(item.id)).map((item) => item.title);
        if (missing.length > 0) {
          self.onLog?.("warn", "planning.feature.delivers_open", { role: request.role, featureId, missing });
          self.onPipelineActivity?.({ stage: "planning", kind: "check", status: "done", text: `Open point: no task says it delivers ${missing.join(", ")}.` });
        }
        return accepted;
      };
      const note = (problems: readonly string[]): void =>
        self.modelGateway?.noteAnswerChecked?.({ projectId: self.stateDb.projectId, stage: "planning", label: featureId, problems });
      const accept = (raw: Record<string, unknown>): unknown => {
        const accepted = validate(raw);
        note([]);
        return accepted;
      };
      const validate = (raw: Record<string, unknown>): unknown => {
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
          assertPlannerCandidate(normalized, context?.featureId ?? featureId, context, {
            requireLeafRequirements: self.requireLeafRequirements,
            checkDelivers: !deliversOpen,
          });
          // A plan is built and tried later: its near dates are kept as days from the day of the run.
          const plan = normalized as Record<string, unknown>;
          return plan.journey === undefined ? plan : { ...plan, journey: relativeDates(plan.journey, localDay(self.now?.() ?? Date.now())) };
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
        // Without the offline/test flag a feature the model cannot plan fails visibly; no stand-in plan is written or checkpointed.
        if (!self.allowDeterministicFallback) {
          throw new FeaturePlanUnrecoverableError(featureId, request.role, message);
        }
        self.featureFallbackIds.add(featureId);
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
          ...part,
          ...(signal ? { signal } : {}),
        } as const;
        const first = await modelCall(() =>
          session.ask({
            instruction: serializeForPrompt(plannerPromptInput(originalInput)),
            taskProfile: { kind: "planning", criticality: "critical", retryAttempt: 0 },
            expectJson: true,
            ...common,
          }),
        );
        let base = isJsonRecord(first.parsed) ? first.parsed : null;
        if (base === null) return recordFallback("unparsed");
        let message = "";
        let lastValidationError: unknown;
        try {
          const accepted = accept(base);
          const whole = base;
          return await askedAgain(whole, accepted, async (note) => {
            const repaired = await modelCall(() => session.repair({ violations: [note, groundwork(whole)].filter(Boolean), schemaId: request.role, ...common }));
            const next = applyPatchedOutput(repaired.parsed, whole);
            return typeof next === "string" ? null : next;
          });
        } catch (error) {
          lastValidationError = error;
          message = repairHint(error, base, routes);
          self.onLog?.("warn", "planning.feature_model.validation_failed", {
            role: request.role,
            featureId,
            error: message,
            retry: 1,
          });
        }
        // Repairs continue the same conversation and ask for a patch of the first output.
        for (let attempt = 1; attempt <= MAX_FEATURE_REPAIRS; attempt += 1) {
          const extra = unproven(base);
          const repaired = await modelCall(() =>
            session.repair({
              violations: extra === "" ? [message] : [message, extra],
              schemaId: request.role,
              ...common,
            }),
          );
          const next = applyPatchedOutput(repaired.parsed, base);
          if (typeof next === "string") {
            message = `the patch was rejected: ${next}`;
            lastValidationError = undefined;
            continue;
          }
          base = next;
          try {
            // This was the repair call that already named the unrunnable examples.
            return accept(base);
          } catch (error) {
            lastValidationError = error;
            message = repairHint(error, base, routes);
          }
        }
        if (lastValidationError !== undefined) {
          deliversOpen = true;
          try {
            return openDelivers(accept(base));
          } catch (error) {
            lastValidationError = error;
          }
          const recovered = recoverVisibleChecks(base, lastValidationError, accept);
          if (recovered !== undefined) return openDelivers(recovered);
        }
        note([message]);
        return recordFallback(message);
      };
      try {
        if (sessionFactory !== undefined) return await runWithSession(sessionFactory);
        const first = await ask(0, "");
        const firstParsed = isJsonRecord(first.parsed) ? first.parsed : null;
        if (firstParsed) {
          try {
            const accepted = accept(firstParsed);
            return await askedAgain(firstParsed, accepted, async (note) => {
              const again = await ask(1, `The previous JSON passed, but one thing is missing. ${note} ${groundwork(firstParsed)} Return the whole JSON again.`);
              return isJsonRecord(again.parsed) ? again.parsed : null;
            });
          } catch (error) {
            const message = repairHint(error, firstParsed, routes);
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
              `The previous JSON failed validation: ${message}. Fix ONLY those issues. ${unproven(firstParsed)} Return strictly conforming JSON.`,
            );
            const repairedParsed = isJsonRecord(repaired.parsed) ? repaired.parsed : null;
            if (repairedParsed) {
              try {
                return accept(repairedParsed);
              } catch {
                deliversOpen = true;
                try {
                  return openDelivers(accept(repairedParsed));
                } catch (error) {
                  const recovered = recoverVisibleChecks(repairedParsed, error, accept);
                  if (recovered !== undefined) return openDelivers(recovered);
                  throw error;
                }
              }
            }
          }
        }
      } catch (error) {
        if (mustRethrow(error, signal)) throw error;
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

/** The gateway's own words when a spending limit stopped a call; undefined for any other failure. */
export function spendingLimitWords(reason: string): string | undefined {
  return /(?:Spending cap reached|Today's spending limit).*$/s.exec(reason)?.[0];
}

/**
 * Writes the author's `task-detail@1` into `task.fields.detail` (with `detail_basis` and `detail_hash`) for
 * every task of the plan, so exports and worker briefs read the same text. With a model gateway the
 * `taskAuthor` role writes it through a session tree and a task whose packet hash is unchanged makes no
 * call; otherwise, or when the model cannot produce a valid detail, the deterministic author's text is stored.
 * Returns the gateway's words when a spending limit stopped the writing.
 */
export async function authorTaskDetails(
  self: PlanningStage,
  featurePlans: readonly FeaturePlanDocument[],
  masterPlan: MasterPlan,
  options: { readonly useModel: boolean; readonly parallelism: number; readonly signal?: AbortSignal },
): Promise<string | undefined> {
  // A failed or cancelled stage must not start another task-author call.
  if (options.signal?.aborted) return undefined;
  /** What the gateway said when the money ran out. */
  let spent: string | undefined;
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
    const product = readProductPlan(self.stateDb);
    const planned = planAuthorWorld({
      nodes,
      draft: readCheckpointDraft(path.dirname(self.stateDb.databasePath), (event, error) =>
        self.warn(event, error),
      ),
      featurePlans,
      tasks: [],
      masterPlan,
      ...ownTestCommand(self.stateDb, self.workspaceDir),
      // Without it FI-APP's text does not know that others use the app, and keeps its start to one computer.
      ...(product ? { product } : {}),
    });
    // FI-APP is written from the plan, so no patch reaches it: what the walk left for it is something its text must do.
    const fixes = readWalkFixes(self.stateDb)["FI-APP"];
    const world = fixes === undefined ? planned : { ...planned, tasks: planned.tasks.map((task) => (task.id === "FI-APP" ? { ...task, alsoMust: fixes } : task)) };
    // The first model call for a task is that task's start: "Writing task 12 of 70: <title>". Derived details make no call, so they print no line.
    const taskTotal = world.tasks.length;
    const taskNumber = new Map(world.tasks.map((task, index) => [task.id, index + 1] as const));
    const taskTitle = new Map(world.tasks.map((task) => [task.id, task.title] as const));
    const siblings = new Map<string, number>();
    for (const task of world.tasks) {
      if (task.type === "phase0") continue;
      siblings.set(task.featureId, (siblings.get(task.featureId) ?? 0) + 1);
    }
    const modelPort = options.useModel ? self.taskAuthorPort(options.signal, { siblings }) : undefined;
    const observedPort = modelPort === undefined
      ? null
      : observeTaskStarts(modelPort, (taskId) => {
          const position = taskNumber.get(taskId) ?? 0;
          self.onPipelineActivity?.({ stage: "planning", kind: "task", status: "started", index: position, total: taskTotal, text: `Writing task ${String(position)} of ${String(taskTotal)}: ${taskTitle.get(taskId) ?? "a task"}` });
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
    // Every text the model wrote is kept by its hash too: a plan that goes back to an earlier one costs no call.
    const remember = (result: { readonly detail: unknown; readonly basis: string; readonly hash: string }): void => {
      if (result.basis === "model") self.stateDb.setMeta(`task_detail:${result.hash}`, JSON.stringify(result.detail));
    };
    const earlier = (hash: string): StoredTaskDetail | undefined => {
      const saved = self.stateDb.getMeta(`task_detail:${hash}`);
      return saved === null ? undefined : { detail: parseJsonRecord(saved), hash, basis: "model" };
    };
    // Projects planned before this have their texts on the tasks only.
    for (const item of stored.values()) if (item.hash !== undefined && item.basis === "model") remember({ detail: item.detail, basis: item.basis, hash: item.hash });
    const kg = bindKnowledgeGraph(self.stateDb);
    const nodeById = new Map(nodes.map((node) => [node.id, node] as const));
    const worldTaskById = new Map(world.tasks.map((task) => [task.id, task] as const));
    // Each task is stored the moment it is authored, so a retry after a stall or a stop never pays for it again.
    const persisted = new Set<string>();
    const authorInput: Parameters<typeof authorTasks>[0] & {
      onAuthored?: (task: { readonly taskId: string; readonly detail: unknown; readonly basis: string; readonly hash: string }) => void;
    } = {
      world,
      port: observedPort,
      stored,
      earlier,
      parallelism: options.parallelism,
      onFallback: (taskId, reason) => {
        self.onLog?.("warn", "planning.task_author.fallback", { taskId, reason });
        spent ??= spendingLimitWords(reason);
      },
      // The built-in text is no stand-in for money: without it a plan would go on with most of its steps unwritten.
      stopped: () => spent !== undefined,
      onAuthored: (task) => {
        // A cancelled run writes nothing: its late results are dropped, not stored.
        if (options.signal?.aborted || (spent !== undefined && task.basis === "derived")) return;
        remember(task);
        const node = nodeById.get(task.taskId);
        if (node !== undefined) {
          if (node.kind === "contract" || node.kind === "entity") return;
          kg.commitChangeSet({
            origin: "planner",
            author: "task-author@1",
            summary: `task detail for ${task.taskId}`,
            nodes: [
              {
                op: "update",
                id: node.id,
                class: "compatible",
                fields: { ...node.fields, detail: task.detail, detail_basis: task.basis, detail_hash: task.hash },
              },
            ],
          });
          persisted.add(task.taskId);
          draftFiles(self.workspaceDir).task({ id: task.taskId, title: node.title, featureId: typeof node.fields.feature === "string" ? node.fields.feature : "project" }, task.detail as DraftTaskDetail);
          return;
        }
        const worldTask = worldTaskById.get(task.taskId);
        if (worldTask === undefined) return;
        kg.commitChangeSet({
          origin: "planner",
          author: "task-author@1",
          summary: `task detail for ${task.taskId}`,
          nodes: [
            {
              op: "create",
              id: worldTask.id,
              kind: "task",
              title: worldTask.title,
              text: worldTask.goal,
              status: "active",
              fields: {
                feature: worldTask.featureId,
                write_scope: [...worldTask.writeScope],
                detail: task.detail,
                detail_basis: task.basis,
                detail_hash: task.hash,
              },
            },
          ],
        });
        persisted.add(task.taskId);
        draftFiles(self.workspaceDir).task({ id: worldTask.id, title: worldTask.title, featureId: worldTask.featureId || "project" }, task.detail as DraftTaskDetail);
      },
    };
    const authored = await authorTasks(options.signal !== undefined ? { ...authorInput, signal: options.signal } : authorInput);
    if (spent !== undefined) return spent;
    // Set-up steps are fixed texts on purpose. Any other fixed text in a run with a model means the model failed.
    if (modelPort !== undefined) {
      const fixed = world.tasks.filter((task) => task.type !== "phase0" && authored.get(task.id)?.basis === "derived");
      saveWeakParts(self.stateDb, { fixedTaskTexts: fixed.length });
    }
    // One export, one signature: the tasks that hand a function on get what its writer gave.
    const settled = settleSignatures(world, new Map([...authored].map(([id, result]) => [id, result.detail] as const)));
    for (const [id, detail] of settled) authored.set(id, { ...authored.get(id)!, detail });
    for (const result of authored.values()) remember(result);
    const mutations: Array<
      | {
          op: "update";
          id: string;
          class: "compatible";
          fields: Record<string, unknown>;
        }
      | {
          op: "create";
          id: string;
          kind: "task";
          title: string;
          text: string;
          status: "active";
          fields: Record<string, unknown>;
        }
    > = [];
    for (const [taskId, result] of authored) {
      const node = nodeById.get(taskId);
      if (node !== undefined) {
        if (node.kind === "contract" || node.kind === "entity") continue;
        // Tasks reused from a stored detail never reach onAuthored, so every page is written here too (unchanged ones are skipped).
        draftFiles(self.workspaceDir).task({ id: node.id, title: node.title, featureId: typeof node.fields.feature === "string" ? node.fields.feature : "project" }, result.detail as DraftTaskDetail);
        if (!settled.has(node.id) && ((result.cached && node.fields.detail_hash === result.hash) || persisted.has(node.id))) continue;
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
        continue;
      }
      const worldTask = worldTaskById.get(taskId);
      if (worldTask === undefined) continue;
      draftFiles(self.workspaceDir).task({ id: worldTask.id, title: worldTask.title, featureId: worldTask.featureId || "project" }, result.detail as DraftTaskDetail);
      if (persisted.has(taskId)) {
        // Stored a moment ago with the signature it first had.
        if (settled.has(taskId)) mutations.push({ op: "update", id: taskId, class: "compatible", fields: { feature: worldTask.featureId, write_scope: [...worldTask.writeScope], detail: result.detail, detail_basis: result.basis, detail_hash: result.hash } });
        continue;
      }
      mutations.push({
        op: "create",
        id: worldTask.id,
        kind: "task",
        title: worldTask.title,
        text: worldTask.goal,
        status: "active",
        fields: {
          feature: worldTask.featureId,
          write_scope: [...worldTask.writeScope],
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
    if (options.signal?.aborted) return undefined;
    saveCheckNotes(self.stateDb, fitPlanChecks(self.stateDb, featurePlans, world, authored));
    if (mutations.length === 0) return undefined;
    kg.commitChangeSet({
      origin: "planner",
      author: "task-author@1",
      summary: `task detail for ${String(mutations.length)} tasks`,
      nodes: mutations,
    });
  } catch (error) {
    // The writer stopped altogether, so no step got a text of its own.
    if (options.useModel && !options.signal?.aborted) {
      saveWeakParts(self.stateDb, { fixedTaskTexts: featurePlans.reduce((sum, plan) => sum + plan.tasks.length + 1, 0) });
    }
    // The renderer derives the same detail offline, so a failed store only costs the cache.
    self.onLog?.("warn", "planning.task_author.failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return undefined;
}

/**
 * Session tree for the task author: a parent holding the plan-wide part as its snapshot, a fork per
 * feature carrying the feature part, a fork per task carrying the task part. Undefined when the
 * gateway or the state database cannot hold sessions.
 */
/**
 * Wraps a task-author port so `onFirstCall` runs once per task, at its first model call (ask or repair). The wrapped calls
 * are passed through unchanged.
 */
export function observeTaskStarts(
  port: TaskAuthorPort,
  onFirstCall: (taskId: string, featureId: string) => void,
): TaskAuthorPort {
  const started = new Set<string>();
  const mark = (meta: TaskAuthorCallMeta): void => {
    if (started.has(meta.taskId)) return;
    started.add(meta.taskId);
    onFirstCall(meta.taskId, meta.featureId);
  };
  const wrap = (node: TaskAuthorNode): TaskAuthorNode => ({
    fork: (key) => wrap(node.fork(key)),
    prime: (text) => node.prime(text),
    ask: (instruction, meta) => {
      mark(meta);
      return node.ask(instruction, meta);
    },
    repair: (violations, meta) => {
      mark(meta);
      return node.repair(violations, meta);
    },
  });
  return { open: (shared) => wrap(port.open(shared)) };
}

/** What the task-author port needs to know about the calls it will make. */
export interface TaskAuthorPortOptions {
  /** Tasks with a model call per feature. A feature with enough of them gets a primer before its first call. */
  readonly siblings?: ReadonlyMap<string, number>;
}

export function taskAuthorPort(self: PlanningStage, signal?: AbortSignal, options: TaskAuthorPortOptions = {}): TaskAuthorPort | undefined {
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
  // A dropped connection waits and tries the same call again; only a call that keeps failing reaches the template author.
  const retryOptions = (meta: TaskAuthorCallMeta) => ({
    ...(signal ? { signal } : {}),
    onRetry: (attempt: number, error: unknown, delayMs: number) =>
      self.onLog?.("warn", "planning.task_author.network_retry", {
        taskId: meta.taskId,
        attempt,
        delayMs,
        reason: error instanceof Error ? error.message : String(error),
      }),
  });
  // `gate` holds this node's calls until its feature's primer, if it has one, has finished.
  const wrap = (session: ModelSession, open: (key: string) => ModelSession, gate?: () => Promise<void>): TaskAuthorNode => {
    const common = (meta: TaskAuthorCallMeta) =>
      ({
        taskId: meta.taskId,
        feature: meta.featureId,
        stage: "planning",
        activityLabel: `${meta.taskId} · task-author`,
        ...(signal ? { signal } : {}),
      }) as const;
    return {
      fork: (key) => {
        // A new run starts a fresh conversation; the previous one stays for audit.
        let opened = open(key);
        if (opened.history().length > 0) {
          opened.close();
          opened = open(key);
        }
        const node = opened;
        // A feature's tasks are its siblings: the first of them to ask stores the feature's shared prefix, and the rest
        // wait for that. Only per-token API routes are primed (ModelSession.primeCache decides).
        const featureId = key.startsWith("feature:") ? key.slice("feature:".length) : undefined;
        const siblings = featureId === undefined ? 0 : (options.siblings?.get(featureId) ?? 0);
        const featureGate =
          featureId === undefined
            ? gate
            : primedGate(() =>
                node.primeCache({
                  siblings,
                  onFailure: (error) =>
                    self.onLog?.("warn", "planning.cache_primer.failed", {
                      featureId,
                      reason: error instanceof Error ? error.message : String(error),
                    }),
                }),
              );
        return wrap(node, (inner) => node.fork(inner), featureGate);
      },
      prime: (text) => session.prime(text),
      ask: async (instruction, meta) => {
        await gate?.();
        const result = await withNetworkRetry(
          () =>
            session.ask({
              instruction,
              taskProfile: { kind: "planning", criticality: "critical", retryAttempt: 0 },
              expectJson: true,
              ...common(meta),
            }),
          retryOptions(meta),
        );
        return isJsonRecord(result.parsed) ? result.parsed : null;
      },
      repair: async (violations, meta) => {
        const result = await withNetworkRetry(
          () =>
            session.repair({
              violations: [...violations],
              schemaId: TASK_DETAIL_SCHEMA,
              ...common(meta),
            }),
          retryOptions(meta),
        );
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
