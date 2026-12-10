// covers: AREA-SHIP — ship and portability rpc: ship pre-checks and export round trip
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openShipStateFile, effects } from "@ef-harness/ship-deploy";
import { handleIntegratedMethodAsync, type IntegratedDaemonContext } from "../../src/server.js";

const tempDirs: string[] = [];
const closeCallbacks: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const close of closeCallbacks.splice(0)) {
    await close();
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeContext(root: string): IntegratedDaemonContext {
  return {
    profileDir: root,
    appVersion: "0.0.0",
    statePath: path.join(root, "state.db"),
    globalPath: path.join(root, "global.db"),
    telemetry() {
      throw new Error("telemetry is unused");
    },
    replaceTelemetry() {},
    pauseBuild() {},
  };
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function startLocalServer(
  handler: (req: { method?: string; url?: string; body: string }) => {
    status: number;
    headers?: Record<string, string>;
    body: string;
  },
): Promise<{ url: string; requests: Array<{ method?: string; url?: string; body: string }> }> {
  const requests: Array<{ method?: string; url?: string; body: string }> = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      const entry = { method: req.method, url: req.url, body };
      requests.push(entry);
      const reply = handler(entry);
      res.writeHead(reply.status, reply.headers ?? { "Content-Type": "application/json" });
      res.end(reply.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  closeCallbacks.push(
    () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  );
  const addr = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${addr.port}`, requests };
}

describe("M6 Ship/Deploy and Portability RPCs", () => {
  it("enforces approval hash, ExternalEffectLedger, and LeaseEpochFencingGuard on ship.push and ship.openPr", async () => {
    const root = makeTempDir("ef-m6-ship-git-");
    const ctx = makeContext(root);

    const bareRepo = path.join(root, "remote.git");
    const workRepo = path.join(root, "work");
    mkdirSync(bareRepo, { recursive: true });
    mkdirSync(workRepo, { recursive: true });
    git(bareRepo, ["init", "--bare", "--initial-branch=main"]);
    git(workRepo, ["init", "--initial-branch=main"]);
    git(workRepo, ["config", "user.email", "test@ef-harness.local"]);
    git(workRepo, ["config", "user.name", "EF Test"]);
    writeFileSync(path.join(workRepo, "README.md"), "# hello\n", "utf8");
    git(workRepo, ["add", "README.md"]);
    git(workRepo, ["commit", "-m", "init"]);
    git(workRepo, ["remote", "add", "origin", bareRepo]);

    const gh = await startLocalServer((req) => {
      if (req.method === "GET" && req.url === "/repos/acme/app") {
        return { status: 200, body: JSON.stringify({ private: true, visibility: "private" }) };
      }
      if (req.method === "POST" && req.url === "/repos/acme/app/pulls") {
        return {
          status: 201,
          body: JSON.stringify({ number: 42, html_url: "https://github.com/acme/app/pull/42", state: "open" }),
        };
      }
      return { status: 404, body: JSON.stringify({ error: "not found" }) };
    });

    // 1. ship.push without approvalHash must reject and never push to bareRepo
    const unapprovedPush = await handleIntegratedMethodAsync(
      "ship.push",
      {
        repoPath: workRepo,
        remote: "origin",
        headRef: "main",
        baseRef: "main",
        owner: "acme",
        repo: "app",
        githubBaseUrl: gh.url,
        idempotencyKey: "push-1",
      },
      ctx,
    );
    expect(unapprovedPush.handled).toBe(true);
    const unapprovedBody = unapprovedPush.result as {
      ok: boolean;
      rejected: boolean;
      code: string;
      requiredPayloadHash: string;
    };
    expect(unapprovedBody.ok).toBe(false);
    expect(unapprovedBody.rejected).toBe(true);
    expect(unapprovedBody.code).toBe("approval_required");
    expect(unapprovedBody.requiredPayloadHash).toMatch(/^[a-f0-9]{64}$/);
    expect(git(bareRepo, ["branch", "--list"])).toBe("");

    // 2. Mismatched approvalHash must reject
    const badHashPush = await handleIntegratedMethodAsync(
      "ship.push",
      {
        repoPath: workRepo,
        remote: "origin",
        headRef: "main",
        baseRef: "main",
        owner: "acme",
        repo: "app",
        githubBaseUrl: gh.url,
        idempotencyKey: "push-1",
        approvalHash: "0".repeat(64),
      },
      ctx,
    );
    expect((badHashPush.result as { code: string }).code).toBe("approval_hash_mismatch");

    // 3. Stale writerEpoch must be fenced by LeaseEpochFencingGuard
    const stateDb = openShipStateFile(ctx.statePath);
    new effects.ExternalEffectLedger({ store: new effects.SqliteEffectStore({ connection: stateDb }) }).setRuntimeFence(
      5,
      "RUNNING",
    );
    stateDb.close();

    const fencedPush = await handleIntegratedMethodAsync(
      "ship.push",
      {
        repoPath: workRepo,
        remote: "origin",
        headRef: "main",
        baseRef: "main",
        owner: "acme",
        repo: "app",
        githubBaseUrl: gh.url,
        idempotencyKey: "push-1",
        approvalHash: unapprovedBody.requiredPayloadHash,
        writerEpoch: 2,
      },
      ctx,
    );
    expect((fencedPush.result as { code: string }).code).toBe("lease_epoch_fence");

    // 4. Matching approvalHash + active writerEpoch executes real git push
    const approvedPush = await handleIntegratedMethodAsync(
      "ship.push",
      {
        repoPath: workRepo,
        remote: "origin",
        headRef: "main",
        baseRef: "main",
        owner: "acme",
        repo: "app",
        githubBaseUrl: gh.url,
        idempotencyKey: "push-1",
        approvalHash: unapprovedBody.requiredPayloadHash,
        writerEpoch: 5,
      },
      ctx,
    );
    expect(approvedPush.result).toMatchObject({ ok: true, pushed: true, replayed: false });
    expect(git(bareRepo, ["rev-parse", "refs/heads/main"])).toBe(git(workRepo, ["rev-parse", "HEAD"]));

    // 5. ship.openPr enforces approvalHash and calls GitHub API on approval
    const unapprovedPr = await handleIntegratedMethodAsync(
      "ship.openPr",
      {
        owner: "acme",
        repo: "app",
        title: "feat: M6 ship",
        head: "feat/m6",
        base: "main",
        githubBaseUrl: gh.url,
        idempotencyKey: "pr-1",
      },
      ctx,
    );
    const prReq = unapprovedPr.result as { ok: boolean; code: string; requiredPayloadHash: string };
    expect(prReq.ok).toBe(false);
    expect(prReq.code).toBe("approval_required");
    expect(gh.requests.filter((r) => r.method === "POST")).toHaveLength(0);

    const approvedPr = await handleIntegratedMethodAsync(
      "ship.openPr",
      {
        owner: "acme",
        repo: "app",
        title: "feat: M6 ship",
        head: "feat/m6",
        base: "main",
        githubBaseUrl: gh.url,
        idempotencyKey: "pr-1",
        approvalHash: prReq.requiredPayloadHash,
        writerEpoch: 5,
      },
      ctx,
    );
    expect(approvedPr.result).toMatchObject({
      ok: true,
      replayed: false,
      prNumber: 42,
      url: "https://github.com/acme/app/pull/42",
      state: "open",
    });
    expect(gh.requests.filter((r) => r.method === "POST")).toHaveLength(1);
  });

  it("runs ship.ciWatch with Linux case-sensitivity auto-repair on tracked repo files", async () => {
    const root = makeTempDir("ef-m6-ci-case-");
    const ctx = makeContext(root);

    const repoDir = path.join(root, "repo");
    mkdirSync(path.join(repoDir, "src"), { recursive: true });
    git(repoDir, ["init", "--initial-branch=main"]);
    git(repoDir, ["config", "user.email", "test@ef-harness.local"]);
    git(repoDir, ["config", "user.name", "EF Test"]);
    writeFileSync(path.join(repoDir, "src", "FooBar.ts"), "export const x = 1;\n", "utf8");
    const brokenIndex = 'import { x } from "./foobar";\nexport const y = x;\n';
    writeFileSync(path.join(repoDir, "src", "index.ts"), brokenIndex, "utf8");
    git(repoDir, ["add", "."]);
    git(repoDir, ["commit", "-m", "case mismatch"]);

    const ciWatch = await handleIntegratedMethodAsync(
      "ship.ciWatch",
      {
        shipRunId: "run-case-1",
        repoPath: repoDir,
        owner: "acme",
        repo: "app",
        prNumber: 7,
        headSha: "abc1234",
        failure: {
          jobName: "build",
          stepName: "typecheck",
          logExcerpt: "error TS2307: Cannot find module './foobar' or its corresponding type declarations.",
          headSha: "abc1234",
          changedFiles: ["src/index.ts"],
        },
        sources: {
          "src/index.ts": brokenIndex,
        },
        autoApplyCaseRepair: true,
      },
      ctx,
    );

    expect(ciWatch.handled).toBe(true);
    const result = ciWatch.result as {
      ok: boolean;
      decision: { kind: string };
      caseRepairs: Array<{ kind: string; file: string; before: string; after: string }>;
      appliedFiles: string[];
    };
    expect(result.ok).toBe(true);
    expect(result.decision.kind).toBe("push_repair");
    expect(result.caseRepairs).toEqual([
      {
        kind: "rewrite_import",
        file: "src/index.ts",
        before: "./foobar",
        after: "./FooBar",
      },
    ]);
    expect(result.appliedFiles).toEqual(["src/index.ts"]);
    expect(readFileSync(path.join(repoDir, "src", "index.ts"), "utf8")).toContain("./FooBar");
  });

  it("enforces production approval on ship.deploy, runs post-deploy smoke, and executes ship.rollback", async () => {
    const root = makeTempDir("ef-m6-deploy-");
    const ctx = makeContext(root);

    const site = await startLocalServer((req) => {
      if (req.url === "/" || req.url === "/health") {
        return {
          status: 200,
          headers: { "Content-Type": "text/html" },
          body: "<!doctype html><html><head><title>App</title></head><body><div id='root'>ok</div></body></html>",
        };
      }
      return { status: 404, headers: { "Content-Type": "text/plain" }, body: "not found" };
    });

    // Production autoApprove must be rejected
    const autoProd = await handleIntegratedMethodAsync(
      "ship.deploy",
      {
        targetEnv: "production",
        commitSha: "deadbeef1234",
        liveUrl: site.url,
        deploymentId: "dep-1",
        autoApprove: true,
      },
      ctx,
    );
    expect((autoProd.result as { code: string }).code).toBe("production_requires_explicit_approval");

    // Without approvalHash -> approval_required with requiredPayloadHash
    const planDeploy = await handleIntegratedMethodAsync(
      "ship.deploy",
      {
        targetEnv: "production",
        commitSha: "deadbeef1234",
        liveUrl: site.url,
        deploymentId: "dep-1",
        idempotencyKey: "deploy-prod-1",
      },
      ctx,
    );
    const planBody = planDeploy.result as { ok: boolean; code: string; requiredPayloadHash: string };
    expect(planBody.ok).toBe(false);
    expect(planBody.code).toBe("approval_required");

    // Approved deploy runs real HTTP smoke check
    const deployed = await handleIntegratedMethodAsync(
      "ship.deploy",
      {
        targetEnv: "production",
        commitSha: "deadbeef1234",
        liveUrl: site.url,
        deploymentId: "dep-1",
        idempotencyKey: "deploy-prod-1",
        approvalHash: planBody.requiredPayloadHash,
      },
      ctx,
    );
    expect(deployed.result).toMatchObject({
      ok: true,
      deployed: true,
      targetEnv: "production",
      commitSha: "deadbeef1234",
    });

    // Rollback enforces approvalHash and then executes
    const planRollback = await handleIntegratedMethodAsync(
      "ship.rollback",
      {
        targetEnv: "production",
        commitSha: "deadbeef1234",
        liveUrl: site.url,
        deploymentId: "dep-1",
        previousSha: "cafebabe0000",
        previousDeploymentId: "dep-0",
        failingCheck: "smoke",
        idempotencyKey: "rb-1",
      },
      ctx,
    );
    const rbPlan = planRollback.result as { ok: boolean; code: string; requiredPayloadHash: string };
    expect(rbPlan.ok).toBe(false);
    expect(rbPlan.code).toBe("approval_required");

    const rolledBack = await handleIntegratedMethodAsync(
      "ship.rollback",
      {
        targetEnv: "production",
        commitSha: "deadbeef1234",
        liveUrl: site.url,
        deploymentId: "dep-1",
        previousSha: "cafebabe0000",
        previousDeploymentId: "dep-0",
        failingCheck: "smoke",
        idempotencyKey: "rb-1",
        approvalHash: rbPlan.requiredPayloadHash,
      },
      ctx,
    );
    expect(rolledBack.result).toMatchObject({
      ok: true,
      rolledBack: true,
      previousSha: "cafebabe0000",
      rollbackTargetId: "dep-0",
    });
  });

  it("round-trips a real .harness bundle (export -> import -> sync/rehydrate) and strips all vault secrets", async () => {
    const root = makeTempDir("ef-m6-portability-");
    const ctx = makeContext(root);
    const bundlePath = path.join(root, "project.harness");
    const vaultSecret = "ef_vault_canary_secret_9876543210";
    const ghToken = ["ghp", "_1234567890abcdefghijklmnopqrstuvwxyz"].join("");

    const exported = await handleIntegratedMethodAsync(
      "portability.export",
      {
        projectId: "proj-m6",
        deviceId: "device-win",
        writerEpoch: 3,
        bundlePath,
        vaultCanaries: [vaultSecret],
        entities: [
          {
            id: "F-100",
            kind: "feature",
            revision: 1,
            title: "Ship pipeline",
            text: `Deploy with ${vaultSecret} and token ${ghToken}`,
            fields: { owner: "team-ship" },
          },
        ],
        history: [
          {
            changeId: "H-1",
            entityId: "F-100",
            revision: 1,
            at: "2026-12-01T00:00:00.000Z",
            summary: `Checked ${vaultSecret}`,
          },
        ],
      },
      ctx,
    );

    expect(exported.handled).toBe(true);
    const expBody = exported.result as {
      ok: boolean;
      bundlePath: string;
      manifest: { projectId: string; canonicalGraphSha256: string };
      secretRedactionProof: { clean: boolean; scannedEntries: number; redactedCount: number };
    };
    expect(expBody.ok).toBe(true);
    expect(expBody.secretRedactionProof.clean).toBe(true);
    expect(expBody.secretRedactionProof.redactedCount).toBeGreaterThan(0);

    // Raw zip bytes must not contain either secret
    const rawZipText = readFileSync(bundlePath).toString("latin1");
    expect(rawZipText).not.toContain(vaultSecret);
    expect(rawZipText).not.toContain(ghToken);

    const imported = await handleIntegratedMethodAsync("portability.import", { bundlePath }, ctx);
    expect(imported.result).toMatchObject({
      ok: true,
      projectId: "proj-m6",
      canonicalGraphSha256: expBody.manifest.canonicalGraphSha256,
      writerEpoch: 3,
      historyCount: 1,
    });

    const synced = await handleIntegratedMethodAsync(
      "portability.sync",
      {
        bundlePath,
        searchQuery: "Ship",
      },
      ctx,
    );
    expect(synced.result).toMatchObject({
      ok: true,
      projectId: "proj-m6",
      canonicalGraphSha256: expBody.manifest.canonicalGraphSha256,
      writerEpoch: 3,
      entityCount: 1,
      historyCount: 1,
      onDisk: true,
      searchHits: ["F-100"],
    });
  });
});
