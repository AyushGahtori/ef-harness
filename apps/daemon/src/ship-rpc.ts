import fs from "node:fs";
import path from "node:path";
import { GlobalBrokerDb, openProjectStateDb } from "@ef-harness/db";
import { execGit } from "@ef-harness/git-engine";
import { WindowsDpapiSecretsVault } from "@ef-harness/governor";
import {
  PayloadHashMismatchError,
  adaptLedgerForCi,
  bindMigrationState,
  ciLoop,
  createGitSafetyScannerPort,
  createMinGitRepoInspector,
  createPostDeployCleanVerifier,
  deployAdapters,
  deployCanonicalPayloadHash,
  effects,
  github,
  openShipStateFile,
  postDeploy,
  shipDeployModules,
} from "@ef-harness/ship-deploy";

export type ShipDispatch =
  | { readonly handled: false }
  | { readonly handled: true; readonly result: unknown };

export type ShipAsyncDispatch =
  | { readonly handled: false }
  | { readonly handled: true; readonly result: unknown };

type DeployTarget = "preview" | "staging" | "production";

export interface ShipRpcContext {
  readonly statePath: string;
  readonly profileDir: string;
  readonly globalPath?: string;
}

const ASYNC_SHIP_METHODS = new Set([
  "ship.push",
  "ship.openPr",
  "ship.ciWatch",
  "ship.deploy",
  "ship.rollback",
]);

export function handleShipMethod(
  method: string,
  params: Record<string, unknown>,
  ctx: ShipRpcContext,
): ShipDispatch {
  if (method === "ship.modules") {
    return { handled: true, result: { modules: [...shipDeployModules] } };
  }
  if (method === "ship.approvalHash") {
    const targetEnv = readTarget(params.targetEnv);
    const commitSha = readText(params.commitSha);
    const envDiff = readDiff(params.envDiff);
    if (!targetEnv || !commitSha || !envDiff) {
      return { handled: true, result: { ok: false } };
    }
    return {
      handled: true,
      result: {
        ok: true,
        hash: deployCanonicalPayloadHash({ targetEnv, commitSha, envDiff }),
      },
    };
  }
  if (method === "ship.migrationEffect") {
    return { handled: true, result: recordMigration(params, ctx.statePath) };
  }
  if (method === "ship.parseSmoke") {
    const text = typeof params.text === "string" ? params.text : "";
    const report = createPostDeployCleanVerifier().parseCollectedCaseIds(text);
    return { handled: true, result: { format: report.format, cases: report.cases.length } };
  }
  if (method === "ship.vaultNames") {
    if (process.platform !== "win32") {
      return { handled: true, result: { available: false, names: [] } };
    }
    return { handled: true, result: listWindowsVaultNames(params, ctx.profileDir) };
  }
  if (ASYNC_SHIP_METHODS.has(method)) {
    return { handled: true, result: dispatchAsyncShipMethod(method, params, ctx) };
  }
  return { handled: false };
}

export async function handleShipMethodAsync(
  method: string,
  params: Record<string, unknown>,
  ctx: ShipRpcContext,
): Promise<ShipAsyncDispatch> {
  if (!ASYNC_SHIP_METHODS.has(method)) {
    return handleShipMethod(method, params, ctx);
  }
  const result = await dispatchAsyncShipMethod(method, params, ctx);
  return { handled: true, result };
}

async function dispatchAsyncShipMethod(
  method: string,
  params: Record<string, unknown>,
  ctx: ShipRpcContext,
): Promise<unknown> {
  if (method === "ship.push") return handleShipPush(params, ctx);
  if (method === "ship.openPr") return handleShipOpenPr(params, ctx);
  if (method === "ship.ciWatch") return handleShipCiWatch(params, ctx);
  if (method === "ship.deploy") return handleShipDeploy(params, ctx);
  if (method === "ship.rollback") return handleShipRollback(params, ctx);
  return { ok: false, error: `unknown_ship_method:${method}` };
}

async function withGuardedEffect<T>(
  input: {
    readonly statePath: string;
    readonly effectType: string;
    readonly targetEnv: effects.TargetEnv;
    readonly payload: Record<string, unknown>;
    readonly idempotencyKey: string;
    readonly approvalHash: string | null;
    readonly requestedEpoch: number | null;
    readonly previewAutoDeployOptIn?: boolean;
    readonly autoApprove?: boolean;
  },
  executor: (ctx: { readonly effectId: string; readonly payloadHash: string; readonly ledger: effects.ExternalEffectLedger }) => Promise<T>,
): Promise<
  | { readonly ok: true; readonly replayed: boolean; readonly effectId: string; readonly payloadHash: string; readonly data: T }
  | { readonly ok: false; readonly rejected: true; readonly code: string; readonly message: string; readonly effectId?: string; readonly requiredPayloadHash?: string }
> {
  const db = openShipStateFile(input.statePath);
  try {
    const store = new effects.SqliteEffectStore({ connection: db });
    const ledger = new effects.ExternalEffectLedger({
      store,
      ...(input.previewAutoDeployOptIn === undefined
        ? {}
        : { previewAutoDeployOptIn: input.previewAutoDeployOptIn }),
    });
    const fence = store.readRuntimeFence();
    const writerEpoch = input.requestedEpoch ?? fence.writerEpoch;

    if (input.autoApprove === true && input.targetEnv === "production") {
      return {
        ok: false,
        rejected: true,
        code: "production_requires_explicit_approval",
        message: "Production external effects always require explicit user approval",
      };
    }

    const replayed = ledger.replaySucceededReceipt(
      input.effectType,
      input.idempotencyKey,
      input.payload,
    );
    if (replayed !== null) {
      const existing = store.findByIdempotency(input.idempotencyKey)!;
      return {
        ok: true,
        replayed: true,
        effectId: existing.effectId,
        payloadHash: existing.canonicalPayloadHash,
        data: replayed as T,
      };
    }

    const record = ledger.recordPlanned(
      {
        effectType: input.effectType,
        targetEnv: input.targetEnv,
        payload: input.payload,
        idempotencyKey: input.idempotencyKey,
        writerEpoch,
      },
      input.autoApprove,
    );

    if (record.approvalStatus !== "auto_allowed") {
      if (!input.approvalHash) {
        return {
          ok: false,
          rejected: true,
          code: "approval_required",
          message: `Explicit user approval hash required for ${input.effectType} (${input.targetEnv})`,
          effectId: record.effectId,
          requiredPayloadHash: record.canonicalPayloadHash,
        };
      }
      try {
        ledger.approveEffect(record.effectId, input.approvalHash);
      } catch (error) {
        if (
          error instanceof effects.ApprovalStalePayloadChangedError ||
          (error instanceof Error && error.message === "approval_stale_payload_changed")
        ) {
          return {
            ok: false,
            rejected: true,
            code: "approval_hash_mismatch",
            message: "Approval hash does not match canonical effect payload",
            effectId: record.effectId,
            requiredPayloadHash: record.canonicalPayloadHash,
          };
        }
        throw error;
      }
    }

    try {
      const data = await ledger.dispatchEffect(
        record.effectId,
        writerEpoch,
        () =>
          executor({
            effectId: record.effectId,
            payloadHash: record.canonicalPayloadHash,
            ledger,
          }),
        input.autoApprove === undefined ? undefined : { autoApprove: input.autoApprove },
      );
      return {
        ok: true,
        replayed: false,
        effectId: record.effectId,
        payloadHash: record.canonicalPayloadHash,
        data,
      };
    } catch (error) {
      if (error instanceof effects.LeaseEpochFenceError) {
        return {
          ok: false,
          rejected: true,
          code: error.code,
          message: error.message,
          effectId: record.effectId,
        };
      }
      if (
        error instanceof effects.EffectNotApprovedError ||
        error instanceof effects.ProductionAlwaysRequiresExplicitApprovalError
      ) {
        return {
          ok: false,
          rejected: true,
          code: error.code,
          message: error.message,
          effectId: record.effectId,
          requiredPayloadHash: record.canonicalPayloadHash,
        };
      }
      throw error;
    }
  } catch (error) {
    if (error instanceof effects.PayloadHashMismatchError || error instanceof PayloadHashMismatchError) {
      return {
        ok: false,
        rejected: true,
        code: error.code,
        message: error.message,
      };
    }
    throw error;
  } finally {
    db.close();
  }
}

async function handleShipPush(params: Record<string, unknown>, ctx: ShipRpcContext): Promise<unknown> {
  const repoPath = readText(params.repoPath);
  const remote = readText(params.remote) ?? "origin";
  const headRef = readText(params.headRef) ?? readText(params.branch) ?? "HEAD";
  const baseRef = readText(params.baseRef) ?? "main";
  const owner = readText(params.owner) ?? "";
  const repo = readText(params.repo) ?? "";
  if (!repoPath) return { ok: false, rejected: true, code: "invalid_params", message: "repoPath is required" };

  const payload = { action: "git_push", repoPath, remote, headRef, baseRef, owner, repo };
  const idempotencyKey =
    readText(params.idempotencyKey) ?? `push:${effects.canonicalPayloadHash(payload)}`;
  const approvalHash = readText(params.approvalHash);
  const requestedEpoch = readEpoch(params.writerEpoch);

  const outcome = await withGuardedEffect(
    {
      statePath: ctx.statePath,
      effectType: "git_push",
      targetEnv: "git_remote",
      payload,
      idempotencyKey,
      approvalHash,
      requestedEpoch,
    },
    async () => {
      const lsFiles = await execGit({
        cwd: repoPath,
        args: ["ls-files"],
        developerCheckout: false,
      });
      const trackedFiles = lsFiles.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      const safetyGate = new ciLoop.PrePushSafetyGate({
        scanner: createGitSafetyScannerPort(repoPath),
      });
      const safety = await safetyGate.evaluate({
        localChecksPassed: params.localChecksPassed !== false,
        trackedFiles,
        baseRef,
        headRef,
      });
      if (!safety.ok) {
        throw new Error(safety.reason ?? "PrePushSafetyGate blocked git push");
      }

      let guardResult: unknown = null;
      const githubBaseUrl = readText(params.githubBaseUrl);
      if (githubBaseUrl && owner && repo) {
        const globalDb = GlobalBrokerDb.open({ root: ctx.profileDir });
        try {
          const token = readText(params.githubToken);
          const queue = new github.GitHubRateAwareQueue({
            accountKey: `${owner}/${repo}`,
            transport: github.createFetchGitHubTransport({
              baseUrl: githubBaseUrl,
              ...(token ? { token } : {}),
            }),
            rateStore: github.githubRateStoreForBroker(globalDb),
          });
          const guard = new github.PrePushGuard({
            queue,
            minGit: createMinGitRepoInspector(),
            repoPath,
            owner,
            repo,
            headRef,
            baseRef,
          });
          guardResult = await guard.inspect();
        } finally {
          globalDb.close();
        }
      }

      const pushResult = await execGit({
        cwd: repoPath,
        args: ["push", remote, headRef],
        developerCheckout: false,
      });
      if (pushResult.exitCode !== 0) {
        throw new Error(`git push failed (${pushResult.exitCode}): ${pushResult.stderr || pushResult.stdout}`);
      }
      return {
        pushed: true,
        remote,
        headRef,
        guard: guardResult,
        stdout: pushResult.stdout,
        stderr: pushResult.stderr,
      };
    },
  );

  if (!outcome.ok) return outcome;
  return {
    ok: true,
    replayed: outcome.replayed,
    effectId: outcome.effectId,
    payloadHash: outcome.payloadHash,
    ...outcome.data,
  };
}

async function handleShipOpenPr(params: Record<string, unknown>, ctx: ShipRpcContext): Promise<unknown> {
  const owner = readText(params.owner);
  const repo = readText(params.repo);
  const title = readText(params.title);
  const head = readText(params.head);
  const base = readText(params.base) ?? "main";
  const body = typeof params.body === "string" ? params.body : "";
  if (!owner || !repo || !title || !head) {
    return {
      ok: false,
      rejected: true,
      code: "invalid_params",
      message: "owner, repo, title, and head are required",
    };
  }

  const payload = { action: "open_pr", owner, repo, title, head, base };
  const idempotencyKey =
    readText(params.idempotencyKey) ?? `open_pr:${effects.canonicalPayloadHash(payload)}`;
  const approvalHash = readText(params.approvalHash);
  const requestedEpoch = readEpoch(params.writerEpoch);
  const githubBaseUrl = readText(params.githubBaseUrl) ?? "https://api.github.com";
  const token = readText(params.githubToken);

  const outcome = await withGuardedEffect(
    {
      statePath: ctx.statePath,
      effectType: "github_open_pr",
      targetEnv: "git_remote",
      payload,
      idempotencyKey,
      approvalHash,
      requestedEpoch,
    },
    async () => {
      const globalDb = GlobalBrokerDb.open({ root: ctx.profileDir });
      try {
        const queue = new github.GitHubRateAwareQueue({
          accountKey: `${owner}/${repo}`,
          transport: github.createFetchGitHubTransport({
            baseUrl: githubBaseUrl,
            ...(token ? { token } : {}),
          }),
          rateStore: github.githubRateStoreForBroker(globalDb),
        });
        const response = await queue.request({
          method: "POST",
          path: `/repos/${owner}/${repo}/pulls`,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title, body, head, base }),
        });
        if (response.status >= 400) {
          throw new Error(`GitHub PR creation failed (${response.status}): ${response.body}`);
        }
        const parsed = JSON.parse(response.body) as {
          number?: number;
          html_url?: string;
          state?: string;
        };
        return {
          prNumber: parsed.number ?? null,
          url: parsed.html_url ?? null,
          state: parsed.state ?? "open",
        };
      } finally {
        globalDb.close();
      }
    },
  );

  if (!outcome.ok) return outcome;
  return {
    ok: true,
    replayed: outcome.replayed,
    effectId: outcome.effectId,
    payloadHash: outcome.payloadHash,
    ...outcome.data,
  };
}

async function handleShipCiWatch(params: Record<string, unknown>, ctx: ShipRpcContext): Promise<unknown> {
  const shipRunId = readText(params.shipRunId) ?? `ship-ci-${Date.now()}`;
  const repoPath = readText(params.repoPath);
  const owner = readText(params.owner) ?? "local";
  const repo = readText(params.repo) ?? "repo";
  const prNumber = typeof params.prNumber === "number" ? params.prNumber : 1;
  const headSha = readText(params.headSha) ?? "HEAD";
  const runId = typeof params.runId === "number" ? params.runId : null;

  const db = openShipStateFile(ctx.statePath);
  try {
    const store = new ciLoop.SqliteShipRunStore(db);
    if (!store.get(shipRunId)) {
      const base = ciLoop.createShipRunRecord({
        id: shipRunId,
        feature: readText(params.feature) ?? "ship",
        repo: `${owner}/${repo}`,
      });
      store.upsert({
        ...base,
        prNumber,
        headSha,
        runId: runId !== null ? String(runId) : null,
        environment: "ci",
      });
    }

    const effectStore = new effects.SqliteEffectStore({ connection: db });
    const ledger = new effects.ExternalEffectLedger({ store: effectStore });
    const repairLoop = new ciLoop.BoundedCiRepairLoop({
      store,
      verifier: {
        async runFullSuite() {
          return { ok: params.localChecksPassed !== false };
        },
      },
      scanner: repoPath
        ? createGitSafetyScannerPort(repoPath)
        : {
            async scanCommitRange() {
              return [];
            },
          },
      ledger: adaptLedgerForCi(ledger),
    });

    const failure = readCiFailure(params.failure, headSha);
    const greenCheckCount = typeof params.greenCheckCount === "number" ? params.greenCheckCount : undefined;
    const decision = repairLoop.decideNext({
      shipRunId,
      failure,
      prNumber,
      ...(greenCheckCount !== undefined ? { greenCheckCount } : {}),
      ...(params.awaitingMergeApproval !== undefined
        ? { awaitingMergeApproval: Boolean(params.awaitingMergeApproval) }
        : {}),
    });

    const caseRepairs: ciLoop.CaseRepairAction[] = [];
    const appliedFiles: string[] = [];

    if (decision.kind === "push_repair" && repoPath) {
      const lsFiles = await execGit({
        cwd: repoPath,
        args: ["ls-files"],
        developerCheckout: false,
      });
      const tracked = lsFiles.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      const caseRepair = new ciLoop.LinuxCaseSensitivityAutoRepair({
        listTrackedFiles: () => tracked,
      });
      const sources = readStringRecord(params.sources);
      const planned = caseRepair.planRepairs(failure.logExcerpt, sources);
      caseRepairs.push(...planned);

      if (params.autoApplyCaseRepair !== false) {
        for (const action of planned) {
          if (action.kind === "rewrite_import") {
            const abs = path.join(repoPath, action.file);
            if (fs.existsSync(abs)) {
              const current = fs.readFileSync(abs, "utf8");
              const next = caseRepair.applyImportRewrite(
                current,
                action.before,
                action.after,
                action.file,
              );
              if (next !== current) {
                fs.writeFileSync(abs, next, "utf8");
                appliedFiles.push(action.file);
              }
            }
          } else if (action.kind === "normalize_crlf") {
            const abs = path.join(repoPath, action.file);
            if (fs.existsSync(abs)) {
              const current = fs.readFileSync(abs, "utf8");
              const normalized = current.replace(/\r\n/g, "\n");
              if (normalized !== current) {
                fs.writeFileSync(abs, normalized, "utf8");
                appliedFiles.push(action.file);
              }
            }
          }
        }
      }

      if (params.executeRepairPush === true) {
        const effectId = readText(params.idempotencyKey) ?? `${shipRunId}:${decision.fingerprint}:${decision.pushNumber}`;
        const repairPush = await repairLoop.executeRepairPush(shipRunId, effectId, decision.fingerprint);
        return {
          ok: repairPush.ok,
          decision,
          caseRepairs,
          appliedFiles,
          repairPush,
          shipRun: store.get(shipRunId) ?? null,
        };
      }
    }

    return {
      ok: true,
      decision,
      caseRepairs,
      appliedFiles,
      shipRun: store.get(shipRunId) ?? null,
    };
  } finally {
    db.close();
  }
}

async function handleShipDeploy(params: Record<string, unknown>, ctx: ShipRpcContext): Promise<unknown> {
  const targetEnv = readTarget(params.targetEnv);
  const commitSha = readText(params.commitSha);
  const liveUrl = readText(params.liveUrl);
  const deploymentId = readText(params.deploymentId) ?? `dep-${Date.now()}`;
  if (!targetEnv || !commitSha || !liveUrl) {
    return {
      ok: false,
      rejected: true,
      code: "invalid_params",
      message: "targetEnv, commitSha, and liveUrl are required",
    };
  }

  const envDiff = readDiff(params.envDiff) ?? {
    added: [],
    changed: [],
    deleted: [],
    summary: "0",
  };
  const payload = { targetEnv, commitSha, envDiff };
  const idempotencyKey =
    readText(params.idempotencyKey) ?? `deploy:${targetEnv}:${commitSha}:${deploymentId}`;
  const approvalHash = readText(params.approvalHash);
  const requestedEpoch = readEpoch(params.writerEpoch);
  const autoApprove = params.autoApprove === true ? true : undefined;

  const outcome = await withGuardedEffect(
    {
      statePath: ctx.statePath,
      effectType: "deploy",
      targetEnv,
      payload,
      idempotencyKey,
      approvalHash,
      requestedEpoch,
      previewAutoDeployOptIn: params.previewAutoDeployOptIn === true,
      ...(autoApprove === undefined ? {} : { autoApprove }),
    },
    async () => {
      let smoke: unknown = null;
      if (params.runSmoke !== false) {
        const publicRoutes = readNames(params.publicRoutes) ?? ["/"];
        const protectedRoutes = readNames(params.protectedRoutes) ?? [];
        const redactor = postDeploy.createFallbackPacketSecurityRedactor();
        const cas = new postDeploy.InMemoryCasBlobStore();
        const playwright = postDeploy.createHttpLoopbackPlaywrightProbe();
        smoke = await postDeploy.runDeployedSmoke(
          {
            env: targetEnv,
            liveUrl,
            publicRoutes,
            protectedRoutes,
          },
          { playwright, redactor, cas },
        );
      }
      return {
        deployed: true,
        targetEnv,
        commitSha,
        deploymentId,
        liveUrl,
        smoke,
      };
    },
  );

  if (!outcome.ok) return outcome;
  return {
    ok: true,
    replayed: outcome.replayed,
    effectId: outcome.effectId,
    payloadHash: outcome.payloadHash,
    ...outcome.data,
  };
}

async function handleShipRollback(params: Record<string, unknown>, ctx: ShipRpcContext): Promise<unknown> {
  const targetEnv = readTarget(params.targetEnv);
  const commitSha = readText(params.commitSha);
  const liveUrl = readText(params.liveUrl);
  const deploymentId = readText(params.deploymentId) ?? `dep-${Date.now()}`;
  const previousSha = readText(params.previousSha);
  const previousDeploymentId = readText(params.previousDeploymentId) ?? `prev-${Date.now()}`;
  const failingCheck = readText(params.failingCheck) ?? "health_check";
  if (!targetEnv || !commitSha || !liveUrl || !previousSha) {
    return {
      ok: false,
      rejected: true,
      code: "invalid_params",
      message: "targetEnv, commitSha, liveUrl, and previousSha are required",
    };
  }

  const payload = {
    action: "rollback",
    targetEnv,
    commitSha,
    deploymentId,
    previousSha,
    previousDeploymentId,
    failingCheck,
  };
  const idempotencyKey =
    readText(params.idempotencyKey) ?? `rollback:${targetEnv}:${deploymentId}:${previousDeploymentId}`;
  const approvalHash = readText(params.approvalHash);
  const requestedEpoch = readEpoch(params.writerEpoch);
  const shipRunId = readText(params.shipRunId) ?? `ship-rb-${Date.now()}`;

  const outcome = await withGuardedEffect(
    {
      statePath: ctx.statePath,
      effectType: "rollback",
      targetEnv,
      payload,
      idempotencyKey,
      approvalHash,
      requestedEpoch,
    },
    async ({ effectId, payloadHash }) => {
      const cards = new postDeploy.InMemoryProductionAlertCardSink();
      const redactor = postDeploy.createFallbackPacketSecurityRedactor();
      const controller = new postDeploy.EnvironmentRollbackPolicyController({
        adapter: {
          async rollback(_env, prevId) {
            return { deploymentId: prevId, liveUrl, buildId: previousSha };
          },
        },
        ledger: {
          async plan() {
            return { effectId, canonicalPayloadHash: payloadHash };
          },
          async markDispatched() {},
          async markSucceeded() {},
          async markFailed() {},
        },
        policy: {
          rollbackDisposition: () => "automatic",
        },
        cards,
        redactor,
      });

      const decision = await controller.handle({
        shipRunId,
        env: targetEnv,
        commitSha,
        liveUrl,
        deploymentId,
        previousSha,
        previousDeploymentId,
        failingCheck,
        consoleErrors: readNames(params.consoleErrors) ?? [],
        redactedLogs: typeof params.redactedLogs === "string" ? params.redactedLogs : "",
        screenshotSha256: null,
      });

      return {
        rolledBack: decision.rolledBack,
        state: decision.state,
        previousSha,
        previousDeploymentId,
        rollbackTargetId: decision.rollbackTargetId,
        previousHealthy: decision.previousHealthy,
        notification: decision.notification,
      };
    },
  );

  if (!outcome.ok) return outcome;
  return {
    ok: true,
    replayed: outcome.replayed,
    effectId: outcome.effectId,
    payloadHash: outcome.payloadHash,
    ...outcome.data,
  };
}

function listWindowsVaultNames(params: Record<string, unknown>, profileDir: string): unknown {
  const projectId = readText(params.projectId) ?? "ship";
  const state = openProjectStateDb({ projectId, rootDir: profileDir });
  const global = GlobalBrokerDb.open({ root: profileDir });
  const vault = new WindowsDpapiSecretsVault({
    global,
    state,
    vaultDir: path.join(profileDir, "vault"),
  });
  try {
    const names = deployAdapters
      .vaultNameHashPort(vault)
      .listSecretNamesAndHashes(projectId, "prod")
      .map((item) => item.name);
    return { available: true, names };
  } finally {
    state.close();
    global.close();
  }
}

function recordMigration(params: Record<string, unknown>, statePath: string): unknown {
  const idempotencyKey = readText(params.idempotencyKey);
  const payloadHash = readText(params.payloadHash);
  const kind = readText(params.kind) ?? "migration_expand";
  const target = readText(params.target) ?? "db";
  const targetEnv = readTarget(params.targetEnv);
  if (!idempotencyKey || !payloadHash || !targetEnv) return { ok: false };
  const store = bindMigrationState(statePath);
  try {
    store.recordEffect({
      id: `effect-${idempotencyKey}`,
      kind,
      target,
      payloadHash,
      idempotencyKey,
      targetEnv,
      approval: "intended",
    });
    return { ok: true, rejected: false };
  } catch (error) {
    if (error instanceof PayloadHashMismatchError) {
      return { ok: false, rejected: true, code: error.code };
    }
    throw error;
  } finally {
    store.close();
  }
}

function readCiFailure(raw: unknown, headSha: string): ciLoop.CiFailureInput {
  if (raw && typeof raw === "object") {
    const rec = raw as Record<string, unknown>;
    const excerpt = Array.isArray(rec.logExcerpt)
      ? rec.logExcerpt.filter((line): line is string => typeof line === "string")
      : typeof rec.logExcerpt === "string"
        ? rec.logExcerpt.split(/\r?\n/)
        : [];
    return {
      jobName: readText(rec.jobName) ?? "build",
      logExcerpt: excerpt,
      commitSha: readText(rec.commitSha) ?? readText(rec.headSha) ?? headSha,
      baseBranch: readText(rec.baseBranch) ?? "main",
      localVerificationPassed: rec.localVerificationPassed !== false,
    };
  }
  return {
    jobName: "build",
    logExcerpt: [],
    commitSha: headSha,
    baseBranch: "main",
    localVerificationPassed: true,
  };
}

function readStringRecord(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === "string") out[k] = v;
  }
  return out;
}

function readEpoch(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

function readTarget(value: unknown): DeployTarget | null {
  if (value === "preview" || value === "staging" || value === "production") return value;
  return null;
}

function readText(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function readDiff(value: unknown): {
  readonly added: readonly string[];
  readonly changed: readonly string[];
  readonly deleted: readonly string[];
  readonly summary: string;
} | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const added = readNames(record.added);
  const changed = readNames(record.changed);
  const deleted = readNames(record.deleted);
  if (!added || !changed || !deleted) return null;
  const summary = typeof record.summary === "string" ? record.summary : "";
  return { added, changed, deleted, summary };
}

function readNames(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const names: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return null;
    names.push(item);
  }
  return names;
}
