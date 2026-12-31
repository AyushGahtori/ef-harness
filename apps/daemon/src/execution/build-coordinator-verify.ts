/** BuildCoordinator: clean-checkout verification of a task candidate. */

import { createBuildAuditRunner } from "./audit-blocking.js";
import { redactChatText } from "../chat/send-chat.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  type ChangedFile,
  type WorkspaceFile,
} from "@ef-harness/completeness-gate";
import { ThreePoolCapacityScheduler } from "@ef-harness/governor";
import { GitWorkspace } from "@ef-harness/planner";
import { brownfieldGateInput, brownfieldLeafAuditFields } from "../brownfield/brownfield-gate-input.js";
import {
  CROSS_CUTTING_RULE_IDS,
  CleanVerifierRunner,
  bindCompletenessGate,
  canonicalJson,
  sealExpectationDocument,
  sha256Hex,
  verifierLeafAudit,
  type AttemptLeaseView,
  type CasBlobStorePort,
  type CheckResultInsert,
  type CheckResultsPort,
  type DispatchFingerprint,
  type ExpectationDocument,
  type HarnessRunEnginePort,
  type RequiredCheckRef,
  type SurfaceVerifierAdapter,
  type TestEnvOrchestratorPort,
  type VerificationOutcome,
  type WorktreeSlotManagerPort,
} from "@ef-harness/verifier";
import { openEnforcingSelector } from "./host-sandbox.js";
import {
  createCheckSandbox,
  type AcceptanceCheckSpec,
  type AcceptancePlan,
  type CheckSandbox,
} from "./acceptance-checks.js";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";
import { browserProblems } from "./browser-split.js";
import { grantedManifests } from "./dependency-grant.js";
import { typeErrors, withTaskPackages } from "./project-setup.js";
import type { BuildCoordinator } from "./build-coordinator.js";
import {
  type PlannedTaskRow,
  projectDataDirOf,
  randomHex,
  sqlRun,
} from "./build-coordinator-support.js";

/**
 * Sandboxed runner for red-before-green and candidate verification.
 * A, B, and D are enforcing. Tier C cannot run in a checkout that already has files.
 * With no A/B/D tier, unsandboxed execution happens only when the project opted in.
 */
export async function createCheckSandboxImpl(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  /** A build the person started: that is their yes to running the project's code with their rights. */
  unguardedFallback = true,
): Promise<CheckSandbox> {
  const choice = self.sandboxChoice ?? (await openEnforcingSelector());
  self.sandboxChoice = choice;
  const open = (dataDir: string): CheckSandbox =>
    createCheckSandbox({
      dataDir,
      projectId: runtime.projectId,
      isolation: choice.selector,
      tierProvider: choice.provider,
      unguardedFallback,
    });
  try {
    const sandbox = open(projectDataDirOf(runtime));
    self.checkSandboxes.push(sandbox.engine);
    return sandbox;
  } catch {
    const fallback = open(fs.mkdtempSync(path.join(os.tmpdir(), "ef-check-sandbox-")));
    self.checkSandboxes.push(fallback.engine);
    return fallback;
  }
}

/** Closes one check sandbox with the job that opened it: its telemetry database is a file in the project's folder. */
export function closeCheckSandbox(self: BuildCoordinator, { engine }: CheckSandbox): void {
  const index = self.checkSandboxes.indexOf(engine);
  // A build that ended meanwhile may have closed it already.
  if (index < 0) return;
  self.checkSandboxes.splice(index, 1);
  engine.close();
}

/** Runs a command in the sandbox and reads its whole output back. */
export function commandIn(sandbox: CheckSandbox, worktreePath: string, attemptId: string) {
  return async (command: readonly string[]): Promise<{ readonly exitCode: number; readonly output: string; readonly blocked?: string }> => {
    const raw = await sandbox.engine.executeSandboxedCommand({
      attemptId: attemptId.replace(/[^A-Za-z0-9._-]+/g, "-"),
      worktreePath,
      command: [...command],
      timeoutMs: 120_000,
      priority: "verifier",
    });
    let output = raw.stdoutSummary;
    if (raw.artifactId.length > 0) {
      output = await sandbox.artifacts.readRaw(raw.artifactId).then((bytes) => bytes.toString("utf8"), () => raw.stdoutSummary);
    }
    return { exitCode: raw.exitCode, output, ...(raw.guardBlock === undefined ? {} : { blocked: raw.guardBlock }) };
  };
}

/** What the worker is told about a visible check that failed: the real error or value, short and without secrets. */
export function failureForWorker(run: { readonly failure: string | null; readonly detail?: string | null; readonly stderr?: string; readonly observed: unknown }, typeErrorText: string): string {
  if (typeErrorText !== "") return `Type errors: ${redactChatText(typeErrorText.slice(0, 600))}`;
  const detail = (run.detail ?? run.stderr ?? "").trim().slice(-600);
  const seen = run.observed === null || run.observed === undefined ? "" : ` It returned ${JSON.stringify(run.observed).slice(0, 400)}.`;
  return redactChatText(`What happened (${run.failure ?? "failed"}): ${detail === "" ? "no message" : detail}.${seen}`);
}

const CRASHED = "it threw: ";

/** What a failed call gave back. A crash gave nothing back, but how it crashed is what the next try has to know. */
export function whatHappened(run: { readonly failure: string | null; readonly detail?: string | null; readonly observed: unknown }): unknown {
  return run.failure === "threw" && (run.observed ?? null) === null ? `${CRASHED}${redactChatText((run.detail ?? "").trim().slice(0, 300))}` : run.observed;
}

/** The first hint names no expected value; that the code crashed gives none away. */
export const crashOf = (observed: unknown): string | null => (typeof observed === "string" && observed.startsWith(CRASHED) ? observed : null);

export async function verifyInCleanCheckout(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  git: GitWorkspace,
  governor: ThreePoolCapacityScheduler,
  task: PlannedTaskRow,
  attemptId: string,
  workerWorktreePath: string,
  candidateSha: string,
  plan: AcceptancePlan,
  checkId: string,
  requirementId: string,
  pinnedCommand: readonly string[],
  workspaceFiles: readonly WorkspaceFile[],
  changedFiles: readonly ChangedFile[],
  vaultSecrets: readonly string[],
  sandbox: CheckSandbox,
  passCondition?: (
    worktreePath: string,
  ) => Promise<{ readonly pass: boolean; readonly observed: unknown }>,
): Promise<VerificationOutcome> {
  const blobs = new Map<string, Uint8Array>();
  const cas: CasBlobStorePort = {
    async get(digest: string): Promise<Uint8Array | null> {
      return blobs.get(digest) ?? null;
    },
    async put(bytes: Uint8Array): Promise<string> {
      const digest = sha256Hex(bytes);
      blobs.set(digest, bytes);
      return digest;
    },
  };

  const runnerBytes = Buffer.from("clean-verifier-runner@1", "utf8");
  const runnerDigest = await cas.put(runnerBytes, { retention: "evidence", label: "runner" });
  const configBytes = Buffer.from(canonicalJson({ checkId, taskId: task.taskId }), "utf8");
  const configDigest = await cas.put(configBytes, { retention: "evidence", label: "config" });

  // A smoke/phase0 task keeps the file-existence acceptance script; every other task is verified
  // by the executable checks that were read out of `state.db`.
  const verificationChecks: readonly AcceptanceCheckSpec[] =
    plan.checks.length > 0
      ? plan.checks
      : [
          {
            checkId,
            checkVersion: 1,
            requirementId,
            visibility: "visible",
            kind: "smoke",
            surface: "unit",
            entryPoint: "",
            input: "",
            expected: { ok: true },
            assertion: "write-scope acceptance script",
            command: pinnedCommand,
            legacy: true,
          },
        ];

  const expectationDoc: ExpectationDocument = {
    checks: verificationChecks.map((spec) => ({
      checkId: spec.checkId,
      checkVersion: spec.checkVersion,
      input: { taskId: task.taskId },
      // The kernel is the judge: the sealed document carries the check's real expectation and the
      // surface verifier reports the raw observed value. Comparing inside the sandbox would move
      // a held-back expectation into the untrusted execution environment.
      expected: spec.legacy === true ? { ok: true } : spec.expected,
    })),
    binders: [],
  };
  const sealedBytes = sealExpectationDocument(expectationDoc);
  const sealedSha = sha256Hex(sealedBytes);
  const expectationDigest = await cas.put(sealedBytes, {
    retention: "evidence",
    label: `expectation:${checkId}`,
  });

  const dispatch: DispatchFingerprint = {
    runnerSha256: sha256Hex(runnerBytes),
    commandSha256: sha256Hex(canonicalJson(pinnedCommand)),
    configSha256: sha256Hex(configBytes),
    expectationsSha256: sealedSha,
    pinnedCommand,
    runnerDigest,
    configDigest,
    expectationDigest,
  };

  const requiredChecks: RequiredCheckRef[] = verificationChecks.map((spec) => ({
    checkId: spec.checkId,
    checkVersion: spec.checkVersion,
    requirementId: spec.requirementId,
    visibility: spec.visibility === "sealed" ? "held_back" : "visible",
    ruleId: null,
    surface: "unit",
    flaky: false,
  }));

  const statePort: CheckResultsPort = {
    async readAttemptLease(id: string): Promise<AttemptLeaseView> {
      return {
        attemptId: id,
        ttlMs: 30 * 60 * 1000,
        submissionPending: true,
        epoch: 1,
        state: "CLEAN_VERIFY",
      };
    },
    async listRequiredChecks(): Promise<readonly RequiredCheckRef[]> {
      return requiredChecks;
    },
    async insertCheckResult(row: CheckResultInsert): Promise<void> {
      const payloadJson = JSON.stringify({
        feature: task.featureId,
        checkId: row.checkId,
        requirementId,
        status: row.status,
      });
      const csId = `cs-chk-${attemptId}`;
      sqlRun(
        runtime.stateDb,
        `INSERT OR IGNORE INTO change_sets(id, rev, origin, author, created_at, summary)
         VALUES (?, (SELECT COALESCE(MAX(rev), 0) + 1 FROM change_sets), 'kernel', 'clean-verifier', ?, 'clean verifier check node')`,
        [csId, row.recordedAt],
      );
      sqlRun(
        runtime.stateDb,
        `INSERT OR IGNORE INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
         VALUES (?, 'check', 1, ?, ?, ?, ?, 'active', ?, 1, 1)`,
        [row.checkId, sha256Hex(payloadJson), `Check ${row.checkId}`, "", payloadJson, csId],
      );
      sqlRun(
        runtime.stateDb,
        `INSERT OR REPLACE INTO check_results(check_id, attempt, check_version, artifact_digest, status, receipt, recorded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          row.checkId,
          row.attempt,
          row.checkVersion,
          row.artifactDigest,
          row.status,
          row.receipt,
          row.recordedAt,
        ],
      );
    },
  };

  const slots: WorktreeSlotManagerPort = {
    async checkoutImmutable(req) {
      // A task that added a package is checked with it installed.
      const source = await withTaskPackages(self, runtime, git.repo, req.commitSha, changedFiles.map((file) => file.path));
      const slotPath = await git.checkout(source, `verify-${attemptId}-${randomHex(2)}`);
      return {
        slotId: `verify-${attemptId}`,
        commitSha: req.commitSha,
        worktreePath: slotPath,
        kind: "verifier",
      };
    },
    async attachLockedDependencies(): Promise<void> {
      // Locked node_modules resolution stays isolated per clean checkout.
    },
    async release(slot): Promise<void> {
      git.removeSlot(slot.worktreePath);
    },
  };

  const environments: TestEnvOrchestratorPort = {
    async provision(req) {
      return {
        id: `env-${attemptId}-${req.replay ? "replay" : "primary"}`,
        tier: req.tier,
        isolatedFromAttemptId: req.isolatedFromAttemptId,
        vars: () => ({ EF_EXPECTED_NONEMPTY_SRC: "1" }),
        destroy: async () => undefined,
      };
    },
  };

  const engine: HarnessRunEnginePort = {
    async runPinned(req) {
      return governor.runExecution(
        {
          taskId: task.taskId,
          role: "verifier",
          commandClass: "vitest",
          command: req.command.join(" "),
          timeoutMs: 30_000,
          attemptId: req.attemptId,
        },
        async () => {
          // No bare spawnSync on a check path: the pinned command runs in the same sandbox as the
          // oracle checks, and its full body is read back from the artifact store.
          const raw = await sandbox.engine.executeSandboxedCommand({
            attemptId: `pinned-${req.attemptId}`.replace(/[^A-Za-z0-9._-]+/g, "-"),
            worktreePath: req.cwd,
            command: req.command,
            timeoutMs: 30_000,
            priority: "verifier",
          });
          let stdoutText = raw.stdoutSummary;
          if (raw.artifactId.length > 0) {
            try {
              stdoutText = (await sandbox.artifacts.readRaw(raw.artifactId)).toString("utf8");
            } catch {
              stdoutText = raw.stdoutSummary;
            }
          }
          return {
            exitCode: raw.exitCode,
            reporterBody: stdoutText,
            trace: Buffer.from(stdoutText, "utf8"),
            log: Buffer.from(raw.stderrSummary, "utf8"),
          };
        },
      );
    },
  };

  const granted = await grantedManifests(runtime.stateDb, git.repo, `${candidateSha}^`, candidateSha, [task.taskId]);
  const gate = bindCompletenessGate(createBuildAuditRunner(), (input) =>
    verifierLeafAudit({
      taskId: input.taskId,
      featureId: task.featureId,
      candidateRef: input.commitSha,
      writeScope: [...task.writeScope, ...granted],
      files: changedFiles,
      workspaceFiles,
      vaultSecrets,
      // Code that answers only for the input a visible check uses is found by looking for that input.
      visibleExampleLiterals: exampleInputs(verificationChecks),
      ...brownfieldLeafAuditFields(brownfieldGateInput(runtime)),
    }),
  );

  const runner = new CleanVerifierRunner({
    slots,
    environments,
    engine,
    gate,
    cas,
    state: statePort,
    now: self.now,
  });

  const specsById = new Map(verificationChecks.map((spec) => [spec.checkId, spec]));
  const unitAdapter: SurfaceVerifierAdapter = {
    id: "oracle-surface",
    supports: () => true,
    collect: async (input) => {
      const results = [];
      const compiled = await typeErrors(
        input.checkoutPath,
        changedFiles.map((file) => file.path),
        commandIn(sandbox, input.checkoutPath, `typecheck-${attemptId}`),
      );
      // A page that would pull server code into the browser fails the task like a type error does.
      const leaks = browserProblems(runtime.stateDb, input.checkoutPath, changedFiles.map((file) => file.path));
      const typed = [compiled, leaks].filter(Boolean).join("\n");
      if (typed !== "") {
        self.typeErrors.set(attemptId, typed);
        self.recordInboxFinding(runtime.stateDb, task.taskId, `${compiled === "" ? "Server code in the browser" : "Type errors"} in ${task.title}`, typed);
        self.emit([{ type: "build.typecheck_failed", payload: { taskId: task.taskId, attemptId, errors: typed.slice(0, 2000) } }]);
      }
      for (const chk of input.checks) {
        const spec = specsById.get(chk.checkId);
        if (spec === undefined) {
          results.push({
            checkId: chk.checkId,
            observed: { ok: false },
            hasObserved: true,
            reporterStatus: "error" as const,
            signals: null,
            trace: Buffer.from("", "utf8"),
            log: Buffer.from(`no executable specification for ${chk.checkId}`, "utf8"),
          });
          continue;
        }
        // The pinned command runs in the sandbox against the immutable clean checkout; the verdict
        // comes from the oracle body read back out of the artifact store, never from a bare exit code.
        const executed = await sandbox.runner.run({
          attemptId,
          checkoutPath: input.checkoutPath,
          spec,
        });
        let pass = executed.status === "pass" && typed === "";
        if (passCondition !== undefined) {
          const custom = await passCondition(input.checkoutPath);
          pass = pass && custom.pass;
        }
        self.emit([
          {
            type: "build.check_executed",
            payload: {
              taskId: task.taskId,
              attemptId,
              checkId: executed.checkId,
              requirementId: spec.requirementId,
              visibility: spec.visibility,
              status: executed.status,
              failure: executed.failure,
              // The end of the check's own output, so a failure can be read without opening files.
              ...(executed.status === "pass" ? {} : { detail: redactChatText(String(executed.detail ?? executed.stderr ?? "").slice(-2_000)) }),
              tier: executed.tier,
              provider: executed.provider,
              unsandboxedOptIn: executed.unsandboxedOptIn,
              artifactId: executed.artifactId,
            },
          },
        ]);
        if (!pass) {
          self.recordInboxFinding(
            runtime.stateDb,
            task.taskId,
            `Check ${executed.checkId} failed`,
            `${String(executed.failure)} on ${spec.entryPoint}: ${executed.detail ?? "no detail"}`,
          );
        }
        results.push({
          checkId: chk.checkId,
          // The oracle reports the raw observed value; `judgeEvidence` compares it to the sealed
          // expectation in the kernel. A legacy smoke script keeps its `{ ok }` contract.
          // A failure the oracle cannot see (type errors, an extra pass condition) must not be judged by its value alone.
          observed: spec.legacy === true ? { ok: pass } : pass || executed.status !== "pass" ? whatHappened(executed) : { ok: false },
          hasObserved: true,
          reporterStatus: pass ? ("pass" as const) : ("fail" as const),
          signals: pass || spec.visibility !== "visible" ? null : { plainMessage: failureForWorker(executed, typed) },
          trace: Buffer.from(executed.stdout, "utf8"),
          log: Buffer.from(`${executed.stderr}\n${executed.detail ?? ""}`, "utf8"),
        });
      }
      return results;
    },
  };
  runner.registerSurfaceVerifier(unitAdapter);

  const inScopeRuleIds = CROSS_CUTTING_RULE_IDS.filter(() => false);

  return runner.verifyCandidate({
    taskId: task.taskId,
    attemptId,
    commitSha: candidateSha,
    artifactDigest: `sha256:${sha256Hex(candidateSha)}`,
    workerWorktreePath,
    workerWorktreeId: `worker-${attemptId}`,
    dependencyLockDigest: `lock:${sha256Hex("none")}`,
    elapsedMs: 1_000,
    sandboxTier: 0,
    workerLocalCheckIds: [],
    inScopeRuleIds,
    dispatch,
  });
}

/** The words and numbers the visible checks put in. */
export function exampleInputs(checks: readonly { readonly visibility: string; readonly input?: string; readonly args?: readonly unknown[] }[]): string[] {
  const found = new Set<string>();
  const add = (value: unknown): void => {
    if (typeof value === "string" || typeof value === "number") found.add(String(value));
    else if (value !== null && typeof value === "object") Object.values(value).forEach(add);
  };
  for (const check of checks) {
    if (check.visibility !== "visible") continue;
    add(check.args);
    if (check.input === undefined) continue;
    try {
      add(JSON.parse(check.input));
    } catch {
      add(check.input);
    }
  }
  return [...found];
}
