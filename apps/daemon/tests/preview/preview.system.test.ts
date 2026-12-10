// covers: AREA-DAEMON-FEAT — preview starts, serves, and detects a crash
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pidAlive } from "../../src/preview/preview-job-supervisor.js";
import { webFixtureFiles } from "../../src/preview/fixture-files.js";
import { lastGoodBanner, noLastGoodBanner } from "../../src/preview/preview-partition.js";
import {
  CRASH_DETECT_MS,
  DEFAULT_PREVIEW_TIMINGS,
  HEALTH_PROBE_FAIL_MS,
  HEALTHY_BOOT_WINDOW_MS,
  HIDDEN_SUSPEND_MS,
  PREVIEW_PORT_MAX,
  PREVIEW_PORT_MIN,
  RESET_DEMO_BUDGET_MS,
} from "../../src/preview/timings.js";
import { setFirstBootProbeFloorMsForTests, firstBootProbeFloorMs } from "../../src/preview/live-preview-daemon-runner.js";
import { buildPreviewHarness, removeDir, testStripeKey, type HarnessResult } from "./preview-harness.js";

/** Fast probe budgets for system tests; production floor stays 20s via default seam. */
const SYSTEM_TEST_HEALTH_PROBE_MS = 1_000;

let primary: HarnessResult | null = null;

beforeAll(() => {
  process.env.EF_PREVIEW_PORT_BASE = "41000";
  setFirstBootProbeFloorMsForTests(SYSTEM_TEST_HEALTH_PROBE_MS);
  primary = buildPreviewHarness({
    timings: { healthProbeFailMs: SYSTEM_TEST_HEALTH_PROBE_MS },
    headSha: "abc123",
    commits: {
      abc123: webFixtureFiles("serve"),
      bad999: webFixtureFiles("crash"),
    },
  });
});

afterAll(async () => {
  setFirstBootProbeFloorMsForTests(undefined);
  if (primary !== null) {
    const alive = primary;
    primary = null;
    await alive.runner.quitHarness();
    await removeDir(alive.dir);
  }
});

async function postOrder(origin: string, id: string, note: string): Promise<void> {
  const response = await fetch(`${origin}/orders`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id, note }),
  });
  expect(response.status).toBe(201);
}

describe("LivePreviewDaemonRunner (system)", () => {
  it("preview starts", async () => {
    expect(PREVIEW_PORT_MIN).toBe(41_000);
    expect(PREVIEW_PORT_MAX).toBe(48_999);
    expect(DEFAULT_PREVIEW_TIMINGS).toEqual({
      healthyBootWindowMs: HEALTHY_BOOT_WINDOW_MS,
      healthProbeFailMs: HEALTH_PROBE_FAIL_MS,
      crashDetectMs: CRASH_DETECT_MS,
      hiddenSuspendMs: HIDDEN_SUSPEND_MS,
      resetDemoBudgetMs: RESET_DEMO_BUDGET_MS,
    });
    expect(HEALTHY_BOOT_WINDOW_MS).toBe(5_000);
    expect(HEALTH_PROBE_FAIL_MS).toBe(20_000);
    expect(firstBootProbeFloorMs()).toBe(SYSTEM_TEST_HEALTH_PROBE_MS);
    setFirstBootProbeFloorMsForTests(undefined);
    expect(firstBootProbeFloorMs()).toBe(20_000);
    setFirstBootProbeFloorMsForTests(SYSTEM_TEST_HEALTH_PROBE_MS);
    expect(CRASH_DETECT_MS).toBe(10_000);
    expect(HIDDEN_SUSPEND_MS).toBe(15 * 60 * 1000);

    const shell = primary;
    if (shell === null) throw new Error("preview harness was not initialized");
    expect(shell.runner.noteHeadlessElapsed(20 * 60 * 1000)).toEqual({
      ramBytes: 0,
      cpuPercent: 0,
      serverProcesses: 0,
      elapsedMs: 20 * 60 * 1000,
    });
    expect(shell.runner.snapshot().everStarted).toBe(false);
    expect(shell.jobs.activePids()).toEqual([]);
    expect(shell.jobs.leakedPids()).toEqual([]);

    process.env.PARENT_CANARY = "parent-canary";
    try {
      const opened = await shell.runner.openPreview({ reason: "tab", path: "/orders" });
      expect(opened.state).toBe("running");
      expect(opened.openedBy).toBe("tab");
      expect(opened.port).toBeGreaterThanOrEqual(PREVIEW_PORT_MIN);
      expect(opened.port).toBeLessThanOrEqual(PREVIEW_PORT_MAX);
      expect(opened.path).toBe("/orders");
      expect(opened.worktreePath?.endsWith(`${path.sep}integration`)).toBe(true);
      expect(opened.worktreePath?.includes(`${path.sep}wt${path.sep}`)).toBe(true);
      expect(opened.worktreePath).not.toContain("developer-checkout");
      expect(opened.worktreePath).not.toContain("slot-1");
      expect(opened.pid).not.toBeNull();
      expect(shell.jobs.spawnContainedSecret(testStripeKey())).toBe(false);
      expect(shell.jobs.lastCwd()?.endsWith(`${path.sep}integration`)).toBe(true);
      expect(shell.jobs.lastArgs().join(" ")).not.toContain(testStripeKey());
    } finally {
      delete process.env.PARENT_CANARY;
    }
  });

  it("preview serves", async () => {
    process.env.PARENT_CANARY = "parent-canary";
    try {
      const shell = primary;
      if (shell === null) throw new Error("preview harness was not initialized");
      const opened = shell.runner.snapshot();
      expect(opened.state).toBe("running");
      const origin = opened.origin ?? "";
      const marker = (await (await fetch(`${origin}/cwd-marker`)).json()) as { marker: string; cwd: string };
      expect(marker.marker).toBe("integration-head");
      expect(marker.cwd.endsWith(`${path.sep}integration`)).toBe(true);
      expect(marker.cwd).not.toContain("developer-checkout");
      expect(marker.cwd).not.toContain("slot-1");
      const flags = (await (await fetch(`${origin}/env-flags`)).json()) as {
        stripeTest: boolean;
        parentCanary: boolean;
        smtp: boolean;
        s3: boolean;
        oauth: boolean;
      };
      expect(flags).toEqual({ stripeTest: true, parentCanary: false, smtp: true, s3: true, oauth: true });
      expect((await fetch(`${origin}/@vite/client`)).status).toBe(200);
      await postOrder(origin, "o1", "soup");
      const rows = (await (await fetch(`${origin}/orders`)).json()) as unknown[];
      expect(rows).toHaveLength(1);
      if (opened.pid !== null) expect(pidAlive(opened.pid)).toBe(true);
    } finally {
      delete process.env.PARENT_CANARY;
    }
  });

  it("preview detects a crash", async () => {
    const shell = primary;
    if (shell === null) throw new Error("preview harness was not initialized");
    const runner = shell.runner;
    const opened = runner.snapshot();
    const origin = opened.origin ?? "";
    await postOrder(origin, "o2", "salad");
    await postOrder(origin, "o3", "tea");
    const started = Date.now();
    const refresh = await runner.onPreviewReload({
      kind: "preview-reload",
      featureIds: ["F-BrokenEnv"],
      integrationSha: "bad999",
      restartPreview: true,
      configChanged: true,
    });
    const crashDetectElapsedMs = Date.now() - started;
    console.info(`preview crash detection elapsedMs=${crashDetectElapsedMs}`);
    expect(crashDetectElapsedMs).toBeLessThan(CRASH_DETECT_MS);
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

    // No last-good commit, so the probe budget is max(timings, first-boot floor).
    // Timings alone are 500ms; the 2.5s floor is what the hang must wait. Production
    // default stays 20s, which would miss the 10s detection bound.
    const firstBootFloorMs = 2_500;
    setFirstBootProbeFloorMsForTests(firstBootFloorMs);
    const hung = buildPreviewHarness({
      projectId: "cafe-floor",
      headSha: "hang111",
      timings: { healthProbeFailMs: 500 },
      commits: { hang111: webFixtureFiles("hang") },
    });
    try {
      const floorStarted = Date.now();
      const failed = await hung.runner.openPreview();
      const firstBootProbeElapsedMs = Date.now() - floorStarted;
      console.info(`preview first-boot probe elapsedMs=${firstBootProbeElapsedMs}`);
      expect(firstBootProbeFloorMs()).toBe(firstBootFloorMs);
      expect(firstBootProbeElapsedMs).toBeGreaterThanOrEqual(firstBootFloorMs);
      expect(firstBootProbeElapsedMs).toBeLessThan(CRASH_DETECT_MS);
      expect(failed.state).toBe("failed");
      expect(failed.banner).toBe(noLastGoodBanner());
    } finally {
      setFirstBootProbeFloorMsForTests(SYSTEM_TEST_HEALTH_PROBE_MS);
      await hung.runner.quitHarness();
      await removeDir(hung.dir);
    }
  });
});