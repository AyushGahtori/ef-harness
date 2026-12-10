// covers: AREA-DAEMON-FEAT — live preview runner extended scenarios (release)
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LiveKeyRefusedError } from "../../src/preview/errors.js";
import { webFixtureFiles } from "../../src/preview/fixture-files.js";
import { pidAlive, PreviewJobSupervisor } from "../../src/preview/preview-job-supervisor.js";
import { LocalPortLeaseRepo } from "../../src/preview/local-port-lease.js";
import { lastGoodBanner } from "../../src/preview/preview-partition.js";
import { ManualPreviewScheduler } from "../../src/preview/scheduler.js";
import {
  CRASH_DETECT_MS,
  HIDDEN_SUSPEND_MS,
  PREVIEW_PORT_MAX,
  PREVIEW_PORT_MIN,
  RESET_DEMO_BUDGET_MS,
} from "../../src/preview/timings.js";
import {
  buildPreviewHarness,
  cateringMigration,
  liveStripeKey,
  removeDir,
  secrets,
  testStripeKey,
} from "./preview-harness.js";

const cleanups: Array<() => Promise<void>> = [];

function trackHarness(input?: Parameters<typeof buildPreviewHarness>[0]): ReturnType<typeof buildPreviewHarness> {
  const built = buildPreviewHarness(input);
  cleanups.push(async () => {
    await built.runner.quitHarness();
    await removeDir(built.dir);
  });
  return built;
}

beforeAll(() => {
  process.env.EF_PREVIEW_PORT_BASE = "41000";
});

afterAll(async () => {
  const pending = cleanups.splice(0);
  for (const cleanup of pending) await cleanup();
});

async function postOrder(origin: string, id: string, note: string): Promise<void> {
  const response = await fetch(`${origin}/orders`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id, note }),
  });
  expect(response.status).toBe(201);
}

describe("LivePreviewDaemonRunner (release)", () => {
  it("preserves three demo orders across an additive merge and resets only on Reset Demo Data", async () => {
    const { runner } = trackHarness();
    const opened = await runner.openPreview({ path: "/orders" });
    const origin = opened.origin ?? "";
    await postOrder(origin, "o1", "soup");
    await postOrder(origin, "o2", "salad");
    await postOrder(origin, "o3", "tea");
    const previous = opened.pid;
    const refresh = await runner.onPreviewReload({
      kind: "preview-reload",
      featureIds: ["F-CateringEmail"],
      integrationSha: "wave2",
      restartPreview: true,
      schemaChanged: true,
      migrations: [cateringMigration()],
    });
    expect(refresh.mode).toBe("restart");
    expect(refresh.pill).toBe("Updated to include Feature F-CateringEmail");
    expect(refresh.path).toBe("/orders");
    expect(refresh.pid).not.toBe(previous);
    const snap = runner.snapshot();
    const rows = (await (await fetch(`${snap.origin}/orders`)).json()) as Array<{
      id: string;
      note: string;
      catering_email: string | null;
    }>;
    expect(rows).toHaveLength(3);
    expect(rows.map((row) => row.note)).toEqual(["soup", "salad", "tea"]);
    expect(rows.every((row) => row.catering_email === null)).toBe(true);
    const reset = await runner.resetDemoData();
    expect(reset.reloaded).toBe(true);
    expect(reset.elapsedMs).toBeLessThan(RESET_DEMO_BUDGET_MS);
    const after = runner.snapshot();
    expect(await (await fetch(`${after.origin}/orders`)).json()).toEqual([]);
    const meta = (await (await fetch(`${after.origin}/meta`)).json()) as Array<{ key: string; value: string }>;
    expect(meta).toContainEqual({ key: "seed", value: "functional" });
  });

  it("falls back to the last good commit when the new boot crashes", async () => {
    const { runner } = trackHarness({ timings: { crashDetectMs: 1 } });
    const opened = await runner.openPreview();
    await postOrder(opened.origin ?? "", "o1", "soup");
    await postOrder(opened.origin ?? "", "o2", "salad");
    await postOrder(opened.origin ?? "", "o3", "tea");
    const started = Date.now();
    const refresh = await runner.onPreviewReload({
      kind: "preview-reload",
      featureIds: ["F-BrokenEnv"],
      integrationSha: "bad999",
      restartPreview: true,
      configChanged: true,
    });
    expect(Date.now() - started).toBeLessThan(CRASH_DETECT_MS);
    expect(refresh.mode).toBe("fallback");
    expect(refresh.banner).toBe(lastGoodBanner("abc123"));
    expect(refresh.state).toBe("running");
    const snap = runner.snapshot();
    expect(snap.stderrRedacted).toContain("[REDACTED_SECRET:STRIPE_TEST_KEY]");
    expect(snap.stderrRedacted).not.toContain(testStripeKey());
    expect(runner.sendErrorToFix()).toMatchObject({
      task: 161,
      type: "send-error-to-fix",
      commitSha: "bad999",
      stderrRedacted: snap.stderrRedacted,
    });
    const rows = (await (await fetch(`${snap.origin}/orders`)).json()) as unknown[];
    expect(rows).toHaveLength(3);
    expect((await fetch(`${snap.origin}/`)).status).toBe(200);
  });

  it("hot-reloads when schema and config are unchanged", async () => {
    const { runner } = trackHarness();
    const opened = await runner.openPreview();
    await postOrder(opened.origin ?? "", "o1", "soup");
    const refresh = await runner.onPreviewReload({
      kind: "preview-reload",
      featureIds: ["F-CateringEmail"],
      integrationSha: "wave2",
      restartPreview: true,
      schemaChanged: false,
      configChanged: false,
    });
    expect(refresh.mode).toBe("hmr");
    expect(refresh.pid).toBe(opened.pid);
    expect(refresh.pill).toBe("Updated to include Feature F-CateringEmail");
    const rows = (await (await fetch(`${opened.origin}/orders`)).json()) as unknown[];
    expect(rows).toHaveLength(1);
  });

  it("falls back when a hung boot misses the health probe", async () => {
    const { runner } = trackHarness({ timings: { healthProbeFailMs: 400 } });
    await runner.openPreview();
    const started = Date.now();
    const refresh = await runner.onPreviewReload({
      kind: "preview-reload",
      featureIds: ["F-Hang"],
      integrationSha: "hang111",
      restartPreview: true,
      configChanged: true,
    });
    const elapsed = Date.now() - started;
    expect(elapsed).toBeGreaterThanOrEqual(400);
    expect(elapsed).toBeLessThan(CRASH_DETECT_MS);
    expect({
      mode: refresh.mode,
      state: refresh.state,
      banner: refresh.banner,
      sha: refresh.commitSha,
      pid: refresh.pid,
      snap: runner.snapshot().state,
    }).toEqual({
      mode: "fallback",
      state: "running",
      banner: lastGoodBanner("abc123"),
      sha: "abc123",
      pid: expect.any(Number),
      snap: "running",
    });
  });

  it("kills a server that ignores PORT and does not leave a leaked pid", async () => {
    const { runner } = trackHarness({
      timings: { healthProbeFailMs: 350 },
      headSha: "port222",
      commits: { port222: webFixtureFiles("ignore-port") },
    });
    const opened = await runner.openPreview();
    expect(opened.state).toBe("failed");
    expect(opened.banner).toContain("No last working build");
    expect(opened.pid).toBeNull();
    expect(opened.leakedPids).toEqual([]);
    expect(runner.snapshot().serverProcesses).toBe(0);
  });

  it("refuses a live key before any preview process starts", async () => {
    const jobs = new PreviewJobSupervisor(path.join(os.tmpdir(), `ef-preview-jobs-${process.pid}-live.sqlite`));
    const { runner } = trackHarness({ jobs, secrets: secrets(liveStripeKey(), "test") });
    await expect(runner.openPreview()).rejects.toBeInstanceOf(LiveKeyRefusedError);
    expect(runner.snapshot().everStarted).toBe(false);
    expect(jobs.activePids()).toEqual([]);
    expect(jobs.leakedPids()).toEqual([]);
    const remote = trackHarness({
      secrets: [{ name: "SMTP_URL", value: "smtp://mail.example.com:25", scope: "dev", kind: "smtp" }],
    });
    await expect(remote.runner.openPreview()).rejects.toBeInstanceOf(LiveKeyRefusedError);
  });

  it("suspends after 15 hidden minutes or immediately on governor RED, then wakes", async () => {
    const scheduler = new ManualPreviewScheduler();
    const { runner } = trackHarness({ scheduler });
    const opened = await runner.openPreview();
    const pid = opened.pid;
    runner.markHidden();
    await scheduler.advance(HIDDEN_SUSPEND_MS - 1);
    expect(runner.snapshot().state).toBe("running");
    expect(pid !== null && pidAlive(pid)).toBe(true);
    await scheduler.advance(1);
    expect(runner.snapshot().state).toBe("suspended");
    expect(pid !== null && pidAlive(pid)).toBe(false);
    expect(runner.snapshot().ramBytes).toBe(0);
    const woken = await runner.wake();
    expect(woken.state).toBe("running");
    expect(woken.pid).not.toBeNull();
    await runner.applyPressure("RED");
    expect(runner.snapshot().state).toBe("suspended");
    expect(scheduler.nowMs).toBe(HIDDEN_SUSPEND_MS);
    const shownScheduler = new ManualPreviewScheduler();
    const shown = trackHarness({ scheduler: shownScheduler });
    await shown.runner.openPreview();
    shown.runner.markHidden();
    shown.runner.markShown();
    await shownScheduler.advance(HIDDEN_SUSPEND_MS);
    expect(shown.runner.snapshot().state).toBe("running");
  });

  it("runs an interactive CLI preview against the persistent demo workspace", async () => {
    const { runner } = trackHarness({ kind: "cli" });
    const opened = await runner.openPreview({ reason: "pop-out" });
    expect(opened.mode).toBe("cli");
    expect(opened.openedBy).toBe("pop-out");
    expect(opened.port).toBeNull();
    expect(opened.serverProcesses).toBe(0);
    expect((await runner.runCli(["add", "o1", "noodles"])).stdout.trim()).toBe("added");
    expect(await runner.runCli(["add", "o2", "rice"])).toMatchObject({ exitCode: 0 });
    const listed = await runner.runCli(["list"]);
    expect(JSON.parse(listed.stdout)).toEqual([
      { id: "o1", note: "noodles" },
      { id: "o2", note: "rice" },
    ]);
    const cwd = (await runner.runCli(["cwd"])).stdout.trim();
    expect(cwd.endsWith(`${path.sep}integration`)).toBe(true);
    expect((await runner.runCli(["env-has", "STRIPE_TEST_KEY"])).stdout.trim()).toBe("yes");
    expect((await runner.runCli(["env-has", "PARENT_CANARY"])).stdout.trim()).toBe("no");
    await runner.resetDemoData();
    expect(JSON.parse((await runner.runCli(["list"])).stdout)).toEqual([]);
    const report = await runner.quitHarness();
    expect(report.reason).toBe("quit");
    expect(report.leakedPids).toEqual([]);
    expect(report.leasedPorts).toBe(0);
  });

  it("leases distinct preview ports for two projects and releases both on quit", async () => {
    const ports = new LocalPortLeaseRepo();
    const first = trackHarness({ projectId: "cafe", ports });
    const second = trackHarness({ projectId: "diner", ports });
    const a = await first.runner.openPreview();
    const b = await second.runner.openPreview();
    expect(a.port).not.toBe(b.port);
    expect(a.port).toBeGreaterThanOrEqual(PREVIEW_PORT_MIN);
    expect(b.port).toBeLessThanOrEqual(PREVIEW_PORT_MAX);
    expect((await fetch(`${a.origin}/`)).status).toBe(200);
    expect((await fetch(`${b.origin}/`)).status).toBe(200);
    expect((await first.runner.quitHarness()).leasedPorts).toBe(0);
    expect((await second.runner.quitHarness()).leakedPids).toEqual([]);
    expect(ports.list()).toEqual([]);
  });

  it("rejects a destructive migration without stopping the healthy preview", async () => {
    const { runner } = trackHarness();
    const opened = await runner.openPreview();
    await postOrder(opened.origin ?? "", "o1", "soup");
    await expect(
      runner.onPreviewReload({
        kind: "preview-reload",
        featureIds: ["F-Wipe"],
        integrationSha: "wave2",
        restartPreview: true,
        schemaChanged: true,
        migrations: [{ id: "m-drop", featureId: "F-Wipe", sql: "DELETE FROM orders" }],
      }),
    ).rejects.toThrow(/additive/);
    expect(runner.snapshot().state).toBe("running");
    expect(runner.snapshot().pid).toBe(opened.pid);
    const rows = (await (await fetch(`${opened.origin}/orders`)).json()) as unknown[];
    expect(rows).toHaveLength(1);
  });
});