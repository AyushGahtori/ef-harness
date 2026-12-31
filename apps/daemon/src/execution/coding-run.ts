/** One run of EF's own coding worker on the resolved connection, with what its model errors mean. */
import { createHash } from "node:crypto";
import { promptTokensOf } from "../models/token-ledger.js";
import { listProviderModels, substituteModel } from "../models/model-catalog.js";
import type { opencode } from "@ef-harness/runtime-adapters";
import type { ReasoningEffort } from "@ef-harness/worker-loop";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";
import type { BuildCoordinator } from "./build-coordinator.js";
import { HOST_CONNECTION_ID } from "./build-coordinator-runtime.js";
import { toProviderId } from "./build-coordinator-support.js";
import { APP_CURRENT_MODEL, connectionName, localModels, textModelFetch, type CodingConnection, type TextAsk } from "./coding-connection.js";
import { registerDependencyHost } from "./dependency-grant.js";
import { codingStop, type CodingStop } from "./coding-failures.js";
import { runNativeWorkerLoopAttempt, type NativeWorkerDriverInput } from "./native-worker-driver.js";
import { parseOpenCodeHostModel } from "../models/task-model-policy.js";
import { insertUsageReceipts } from "../connections/usage-and-keys.js";
import { GATEWAY_PRICE_TABLE_VERSION } from "../models/model-gateway.js";
import type { ReportedSpend } from "./foreign-runtime-registry.js";

/** A port nothing listens on: the call is answered by `fetchImpl`, never sent. */
const NO_ENDPOINT = "http://127.0.0.1:9/v1";

export interface CodingDriver {
  readonly name: string;
  readonly provider: string;
  readonly model: string;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly fetchImpl?: typeof fetch;
  /** Set for a model that only answers in text, reached through `fetchImpl`. */
  readonly textModel?: boolean;
  /** What a local server keeps of a prompt: the worker trims its context to fit. */
  readonly contextWindow?: number;
  /** False where the spend is recorded elsewhere or cannot be known. */
  readonly recordSpend: boolean;
  /** The error a text-only model answered with, which the stream itself cannot carry. */
  readonly failure: { error: unknown };
  readonly replaceModel?: (refused: string) => Promise<string | null>;
}

interface Attempt {
  readonly token: string;
  readonly taskId: string;
  readonly model?: string;
  readonly effort?: ReasoningEffort;
}

/**
 * What a resolved connection means for one attempt: `connection` is what an outside coding agent is handed, `driver`
 * what EF's own worker uses.
 */
export async function codingEndpoint(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  target: CodingConnection,
  attempt: Attempt,
): Promise<{ readonly baseConnection: opencode.ProviderConnection; readonly connection: opencode.ProviderConnection; readonly driver: CodingDriver }> {
  const name = connectionName(target);
  const failure: { error: unknown } = { error: null };
  const placeholder = (connectionId: string, provider: string, model: string, baseUrl: string): opencode.ProviderConnection => ({
    connectionId,
    provider: toProviderId(provider),
    model,
    baseUrl,
    paid: false,
  });

  if (target.kind === "key") {
    const base = await self.providerConnection(runtime, { provider: target.provider, apiKey: target.apiKey }, target.upstream);
    const model = attempt.model ?? base.model;
    return {
      baseConnection: base,
      connection: { ...base, model, apiKey: attempt.token },
      driver: {
        name,
        provider: base.provider === "openai" && target.provider === "custom" ? "custom" : base.provider,
        model,
        baseUrl: base.baseUrl,
        apiKey: attempt.token,
        recordSpend: true,
        failure,
        replaceModel: async (refused) => {
          const listed = await listProviderModels(target.provider, target.apiKey, self.opts.providerFetch ?? fetch);
          return swap(self, attempt, target.provider, refused, substituteModel(target.provider, refused, listed));
        },
      },
    };
  }

  if (target.kind === "local") {
    const base = placeholder(`conn-${target.server}`, target.server, target.model, target.baseUrl);
    return {
      baseConnection: base,
      connection: base,
      driver: {
        name,
        provider: target.server,
        model: target.model,
        baseUrl: target.baseUrl,
        // A local server asks for none; the worker's adapter wants some text there.
        apiKey: "no-key-needed-by-a-local-server",
        ...(target.contextTokens === undefined ? {} : { contextWindow: target.contextTokens }),
        recordSpend: true,
        failure,
        replaceModel: async (refused) => {
          const listed = await localModels(self, target.server);
          return swap(self, attempt, target.server, refused, listed?.find((id) => id !== refused && !/embed/i.test(id)) ?? null);
        },
      },
    };
  }

  if (target.kind === "none") {
    const base = placeholder("conn-none", "openai", attempt.model ?? "none", NO_ENDPOINT);
    return { baseConnection: base, connection: base, driver: { name, provider: "openai", model: base.model, baseUrl: NO_ENDPOINT, apiKey: "", recordSpend: false, failure } };
  }

  const onError = (error: unknown): void => {
    failure.error = error;
  };
  if (target.kind === "app") {
    // Only an outside coding agent needs a real address for the app's model.
    let base = placeholder(HOST_CONNECTION_ID, "openai", target.model, NO_ENDPOINT);
    if (self.lastProbe && self.lastProbe.activeRuntime !== "worker-loop") {
      const relay = await self.ensureProviderRelay("openai", "app-subscription");
      base = { ...base, baseUrl: relay.baseUrl, apiKey: "app-subscription" };
    }
    const ref = parseOpenCodeHostModel(target.model);
    return {
      baseConnection: base,
      connection: { ...base, apiKey: attempt.token },
      driver: {
        name,
        provider: "openai",
        model: target.model,
        baseUrl: NO_ENDPOINT,
        apiKey: attempt.token,
        recordSpend: target.model !== APP_CURRENT_MODEL,
        failure,
        fetchImpl: textModelFetch(target.model, (ask) => askApp(self, ref!, attempt, ask), onError),
        textModel: true,
      },
    };
  }

  const model = `${target.id}/${target.model}`;
  const base = placeholder(`conn-${target.id}`, "openai", model, NO_ENDPOINT);
  return {
    baseConnection: base,
    connection: base,
    driver: {
      name,
      provider: "openai",
      model,
      baseUrl: NO_ENDPOINT,
      apiKey: attempt.token,
      // The gateway records the call itself.
      recordSpend: false,
      failure,
      fetchImpl: textModelFetch(model, (ask) => askGateway(self, attempt, ask), onError),
      textModel: true,
    },
  };
}

function swap(self: BuildCoordinator, attempt: Attempt, provider: string, refused: string, substitute: string | null): string | null {
  if (substitute === null) return null;
  self.modelSubstitutes.set(`${provider}:${refused}`, substitute);
  self.attemptPolicies.set(attempt.token, { model: substitute, ...(attempt.effort !== undefined ? { reasoningEffort: attempt.effort } : {}) });
  self.emit([{ type: "build.task_debug", payload: { taskId: attempt.taskId, reason: "model_not_available_replaced", model: refused, substitute } }]);
  return substitute;
}

async function askApp(self: BuildCoordinator, ref: { readonly providerID: string; readonly modelID: string }, attempt: Attempt, ask: TextAsk) {
  const bridge = self.opts.hostBridge;
  if (!bridge) throw new Error("The app is not connected.");
  const response = await bridge.requestModel(
    {
      role: "worker",
      providerID: ref.providerID,
      modelID: ref.modelID,
      layout: { role: "worker", stageGuide: ask.stageGuide, history: ask.history, volatile: [ask.last] },
      expectJson: true,
      ...(attempt.effort !== undefined ? { reasoningEffort: attempt.effort } : {}),
    },
    { ...(ask.signal ? { signal: ask.signal } : {}), timeoutMs: 300_000 },
  );
  const usage = {
    inputTokens: response.tokens?.input ?? 0,
    cacheReadInputTokens: response.tokens?.cacheRead ?? 0,
    cacheCreationInputTokens: response.tokens?.cacheWrite ?? 0,
  };
  return {
    text: response.text,
    inputTokens: promptTokensOf(ref.providerID, usage),
    outputTokens: response.tokens?.output ?? 0,
    cachedInputTokens: usage.cacheReadInputTokens,
  };
}

/** A signed-in tool or plan is reached the way planning reaches it. */
async function askGateway(self: BuildCoordinator, attempt: Attempt, ask: TextAsk) {
  // One conversation and cache key per attempt, so a retry never continues the one before. The token itself stays here.
  const lineageKey = `${attempt.taskId}:${createHash("sha256").update(attempt.token).digest("hex").slice(0, 12)}`;
  const result = await self.opts.modelGateway.completeRoleTurn("worker", {
    systemPrompt: ask.stageGuide,
    messages: [...ask.history, ask.last],
    expectJson: true,
    allowUnparsedJson: true,
    taskId: attempt.taskId,
    lineageKey,
    ...(ask.signal ? { signal: ask.signal } : {}),
  });
  return {
    text: result.text,
    inputTokens: promptTokensOf(result.provider, result.usage),
    outputTokens: result.usage.outputTokens,
    cachedInputTokens: result.usage.cacheReadInputTokens,
  };
}

/** Records what a command-line worker reports it cost, so it counts against the spending caps like any other call. */
export function recordReportedSpend(
  runtime: ActiveProjectRuntime,
  call: { readonly featureId: string; readonly taskId: string; readonly tool: string; readonly model: string; readonly at: number },
  spend: ReportedSpend,
): void {
  if (!runtime.telemetryDb) return;
  try {
    insertUsageReceipts(runtime.telemetryDb, [
      {
        timestamp: call.at,
        project: runtime.projectId,
        feature: call.featureId,
        taskId: call.taskId,
        role: "worker",
        connection: call.tool,
        model: call.model,
        phase: "coding",
        currency: "micro_usd",
        inputTokens: spend.inputTokens,
        cachedTokens: spend.cachedTokens,
        outputTokens: spend.outputTokens,
        reasoningTokens: 0,
        costMicroUsd: Math.round(spend.costUsd * 1_000_000),
        windowDeltaPpm: 0,
        premiumRequests: 0,
        tokPerSec: 0,
        gpuMs: 0,
        pricingSource: "provider_reported",
        priceTableVersion: GATEWAY_PRICE_TABLE_VERSION,
        provider: call.tool,
        kModel: call.model,
        windowKind: "5h",
        allowanceUsedPpm: 0,
        resetAt: 0,
        stage: "worker",
      },
    ]);
  } catch {
    // Non-fatal: a telemetry write must not fail a task that was coded.
  }
}

/** Per-task wall-clock ceilings so one hung worker/tool cannot stall a build wave indefinitely. */
export const DEFAULT_TASK_WALL_TIMEOUT_MS = 8 * 60_000;
export const WIRING_TASK_WALL_TIMEOUT_MS = 10 * 60_000;

type WorkerInput = Omit<NativeWorkerDriverInput, "stateDb" | "telemetryDb" | "provider" | "model" | "baseUrl" | "apiKey" | "fetchImpl"> & {
  readonly wallTimeoutMs?: number;
};

export async function runCodingWorker(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  driver: CodingDriver,
  taskTitle: string,
  input: WorkerInput,
): Promise<{ readonly result: Awaited<ReturnType<typeof runNativeWorkerLoopAttempt>> | null; readonly stop: CodingStop | null; readonly timedOut?: boolean }> {
  let failed: unknown = null;
  let result: Awaited<ReturnType<typeof runNativeWorkerLoopAttempt>> | null = null;
  const { wallTimeoutMs: explicitTimeoutMs, ...workerInput } = input;
  const wallTimeoutMs =
    explicitTimeoutMs ??
    (input.taskId === "FI-APP" ? WIRING_TASK_WALL_TIMEOUT_MS : DEFAULT_TASK_WALL_TIMEOUT_MS);
  const taskAbort = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    taskAbort.abort(new Error(`Task ${input.taskId} exceeded ${String(Math.round(wallTimeoutMs / 1000))}s wall-clock limit`));
  }, wallTimeoutMs);
  timer.unref?.();
  const combinedSignal = AbortSignal.any([self.stopSignal(), taskAbort.signal]);
  registerDependencyHost(self, runtime);
  try {
    result = await runNativeWorkerLoopAttempt({
      ...workerInput,
      stateDb: runtime.stateDb,
      ...(driver.recordSpend ? { telemetryDb: runtime.telemetryDb } : {}),
      provider: driver.provider,
      model: driver.model,
      baseUrl: driver.baseUrl,
      apiKey: driver.apiKey,
      ...(driver.fetchImpl ? { fetchImpl: driver.fetchImpl } : {}),
      ...(driver.textModel ? { textModel: true } : {}),
      ...(driver.contextWindow === undefined ? {} : { contextWindow: driver.contextWindow }),
      now: self.now,
      spendAllowed: () => self.checkProjectSpendCap(runtime).allowed && self.checkGlobalDailySpendCap(self.now()).allowed,
      ...(driver.replaceModel ? { replaceModel: driver.replaceModel } : {}),
      onModelError: (error) => {
        failed = error;
      },
      onRateLimitWait: (waitMs) => {
        const retryAt = self.now() + waitMs;
        self.retryAt = retryAt;
        self.emit([
          { type: "build.task_debug", payload: { taskId: input.taskId, reason: "model_rate_limit_wait", waitMs, retryAt } },
          { type: "build.rate_limit_wait", payload: { taskId: input.taskId, waitMs, retryAt } },
        ]);
      },
      shouldStop: () => self.paused || self.stopped || taskAbort.signal.aborted,
      abortSignal: combinedSignal,
      ...(self.opts.onToolCall ? { onToolCall: self.opts.onToolCall } : {}),
      ...(self.opts.onKnowledgeCall ? { onKnowledgeCall: self.opts.onKnowledgeCall } : {}),
      onAssumptionRecorded: (evt) => {
        self.emit([
          {
            type: "assumption.recorded",
            payload: {
              taskId: evt.taskId,
              featureId: evt.featureId,
              topic: evt.topic,
              assumption: evt.assumption,
              impact: evt.impact,
              code: evt.result.code,
            },
          },
        ]);
      },
    });
  } catch (error) {
    if (timedOut && !self.stopped && !self.paused) {
      self.emit([
        {
          type: "build.task_debug",
          payload: { taskId: input.taskId, reason: "task_wall_timeout", wallTimeoutMs },
        },
      ]);
      return { result: null, stop: null, timedOut: true };
    }
    // Only a model call's own failure is a reason to wait; anything else stays a crash.
    const fromModel = error instanceof Error && ("kind" in error || error.name === "UnknownOutcomeReconciliationError");
    if (!fromModel) throw error;
    failed = error;
  } finally {
    clearTimeout(timer);
  }
  if (timedOut && !self.stopped && !self.paused) {
    self.emit([
      {
        type: "build.task_debug",
        payload: { taskId: input.taskId, reason: "task_wall_timeout", wallTimeoutMs },
      },
    ]);
    return { result: null, stop: null, timedOut: true };
  }
  // A call the person cut off by stopping is not a fault of the connection.
  const stop = self.stopped ? null : codingStop(result, driver.failure.error ?? failed, { connection: driver.name, model: driver.model, taskTitle });
  return { result, stop };
}
