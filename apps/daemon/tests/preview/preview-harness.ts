import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createLivePreviewDaemonRunner } from "../../src/preview/create-runner.js";
import { cliFixtureFiles, webFixtureFiles } from "../../src/preview/fixture-files.js";
import { PreviewJobSupervisor } from "../../src/preview/preview-job-supervisor.js";
import { LocalPortLeaseRepo } from "../../src/preview/local-port-lease.js";
import type { LivePreviewDaemonRunner } from "../../src/preview/live-preview-daemon-runner.js";
import type { PreviewSecret, SqlMigration } from "../../src/preview/ports.js";
import { ManualPreviewScheduler } from "../../src/preview/scheduler.js";

export async function removeDir(dir: string): Promise<void> {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
  }
}

export function testStripeKey(): string {
  return ["sk", "_test_", "canaryvalue"].join("");
}

export function liveStripeKey(): string {
  return ["sk", "_live_", "canaryvalue"].join("");
}

export function secrets(stripe: string, scope: PreviewSecret["scope"] = "test"): PreviewSecret[] {
  return [
    { name: "STRIPE_TEST_KEY", value: stripe, scope, kind: "stripe" },
    { name: "SMTP_URL", value: "smtp://127.0.0.1:2525", scope: "dev", kind: "smtp" },
    { name: "S3_ENDPOINT", value: "http://127.0.0.1:9000", scope: "dev", kind: "s3" },
    { name: "OAUTH_ISSUER", value: "http://127.0.0.1:9/oauth", scope: "test", kind: "oauth" },
  ];
}

export function cateringMigration(): SqlMigration {
  return {
    id: "m-catering-email",
    featureId: "F-CateringEmail",
    sql: "ALTER TABLE orders ADD COLUMN catering_email TEXT",
  };
}

export function defaultWebCommits(): Readonly<Record<string, Readonly<Record<string, string>>>> {
  return {
    abc123: webFixtureFiles("serve"),
    wave2: webFixtureFiles("serve"),
    bad999: webFixtureFiles("crash"),
    hang111: webFixtureFiles("hang"),
    port222: webFixtureFiles("ignore-port"),
  };
}

export interface HarnessResult {
  runner: LivePreviewDaemonRunner;
  jobs: PreviewJobSupervisor;
  dir: string;
}

export function buildPreviewHarness(input?: {
  readonly projectId?: string;
  readonly engine?: "sqlite" | "postgres";
  readonly kind?: "web" | "cli";
  readonly secrets?: readonly PreviewSecret[];
  readonly scheduler?: ManualPreviewScheduler;
  readonly timings?: Partial<import("../../src/preview/timings.js").PreviewTimings>;
  readonly ports?: LocalPortLeaseRepo;
  readonly jobs?: PreviewJobSupervisor;
  readonly commits?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly headSha?: string;
}): HarnessResult {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-preview-run-"));
  const projectId = input?.projectId ?? "cafe";
  const developer = path.join(dir, "developer-checkout");
  const worker = path.join(dir, "wt", projectId, "slot-1");
  fs.mkdirSync(developer, { recursive: true });
  fs.mkdirSync(worker, { recursive: true });
  fs.writeFileSync(path.join(developer, "MARKER.txt"), "developer-desk\n");
  fs.writeFileSync(path.join(worker, "MARKER.txt"), "worker-slot\n");
  const kind = input?.kind ?? "web";
  const jobs = input?.jobs ?? new PreviewJobSupervisor(path.join(dir, "data", "harness-jobs.sqlite"));
  const commits =
    input?.commits ??
    (kind === "cli"
      ? { abc123: cliFixtureFiles() }
      : defaultWebCommits());
  const runner = createLivePreviewDaemonRunner({
    projectId,
    dataDir: path.join(dir, "data"),
    wtRoot: path.join(dir, "wt"),
    developerCheckoutPath: developer,
    workerSlotPath: worker,
    commits,
    headSha: input?.headSha ?? "abc123",
    target:
      kind === "cli"
        ? { kind: "cli", command: process.execPath, args: ["expense-cli.mjs"] }
        : { kind: "web", command: process.execPath, args: ["preview-dev-server.mjs"] },
    secrets: input?.secrets ?? secrets(testStripeKey()),
    engine: input?.engine,
    scheduler: input?.scheduler,
    timings: input?.timings,
    ports: input?.ports,
    jobs,
  });
  return { runner, jobs, dir };
}