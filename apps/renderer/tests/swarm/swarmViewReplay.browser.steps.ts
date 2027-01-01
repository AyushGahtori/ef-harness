import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { beforeAll, describe, it } from "vitest";
import type { Page } from "playwright";
import { describeContext, enqueueBundle, holdReefCanvas, pageInDescribe, swarmContractAlias, takeBundle, type DescribeContext, type TestHooks } from "../support/shared-browser.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const rendererRoot = path.resolve(here, "../..");

/**
 * The real SwarmView, bundled with esbuild and wired to a store seeded with a short run: one spawn, then 40 status
 * events 250 ms apart in event time, so the newest event is 10 event-seconds in. The page exposes the store, the number
 * of running playback clocks, and a way to unmount the view.
 */
const ENTRY = `
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { createSwarmStore } from "./src/swarm/store/swarmStore.ts";
import { runningPlaybackClocks } from "./src/swarm/store/playbackClock.ts";
import { SwarmView } from "./src/swarm/SwarmView.ts";
import { ReefViewStore } from "./src/swarm/reefViews.ts";
import { envelope, PROJECT, T0 } from "./tests/swarm/fixtures.ts";
const NOW = T0 + 30000;
const store = createSwarmStore({ now: () => NOW });
store.dispatch({ type: "reset", projectId: PROJECT, projectTitle: "Reef run", now: NOW });
const events = [{ t: "worker.spawned", at: T0, worker: { id: "w1", handle: "alpha", hueSlot: 0, role: "builder", model: "model-z", threadId: null } }];
for (let index = 1; index <= 40; index += 1) {
  events.push({ t: "worker.status", at: T0 + index * 250, id: "w1", status: index % 2 === 0 ? "working" : "idle" });
}
store.dispatch({ type: "events", origin: "backfill", items: events.map((event, index) => envelope(index + 1, event)) });
store.dispatch({ type: "sync", connection: "live", hydrating: false });
const views = new ReefViewStore(null);
if (window.__reefStartView === "swarm") views.select("swarm");
const root = createRoot(document.getElementById("root"));
root.render(createElement(SwarmView, { store, views }));
window.__swarm = store;
window.__clocks = () => runningPlaybackClocks();
window.__unmount = () => root.unmount();
`;

interface SwarmWindow {
  readonly __swarm: {
    getState(): { ui: { liveSeq: number; replay: { seq: number; playing: boolean } | null } };
  };
  __clocks(): number;
  __unmount(): void;
}

async function bundle(): Promise<{ js: string; css: string }> {
  const result = await build({
    stdin: { contents: ENTRY, resolveDir: rendererRoot, sourcefile: "swarm-replay-entry.ts", loader: "ts" },
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    // Only the front door of a shared package names these; what the page uses does not.
    external: ["node:*"],
    outfile: path.join(rendererRoot, "swarm-replay-entry.js"),
    loader: { ".css": "css" },
    alias: swarmContractAlias(rendererRoot),
    define: { "process.env.NODE_ENV": '"production"' },
    minify: true,
    logLevel: "silent",
  });
  const js = result.outputFiles.find((file) => file.path.endsWith(".js"))?.text ?? "";
  const css = result.outputFiles.find((file) => file.path.endsWith(".css"))?.text ?? "";
  return { js, css };
}

enqueueBundle("swarm-replay", bundle);

async function openView(
  ctx: DescribeContext,
  bundled: { js: string; css: string },
  errors: string[],
  hooks: TestHooks,
  startOnSwarm: boolean,
): Promise<Page> {
  // Playback does not need the Pixi stage. Only the view-switch test starts on Reef, which mounts a canvas.
  if (!startOnSwarm) await holdReefCanvas(hooks);
  const page = await pageInDescribe(ctx, hooks, { viewport: { width: 1280, height: 800 } });
  page.on("pageerror", (error) => errors.push(error.message));
  // setContent does not run addInitScript. The flag has to be in the document so the bundle starts on Swarm and
  // does not mount a canvas outside the WebGL cap.
  const boot = startOnSwarm ? '<script>window.__reefStartView="swarm"</script>' : "";
  await page.setContent(
    '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
      boot +
      "</head>" +
      '<body style="margin:0;height:100%;background:#0b0b0c;color:#ececef;font-family:Inter,sans-serif">' +
      '<div id="root" style="height:100vh"></div></body></html>',
  );
  await page.addStyleTag({ content: bundled.css });
  await page.addScriptTag({ content: bundled.js });
  await page.waitForSelector(".swarm-panel-inner");
  return page;
}

async function clocks(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as SwarmWindow).__clocks());
}

async function replayOf(page: Page): Promise<{ seq: number; playing: boolean } | null> {
  return page.evaluate(() => (window as unknown as SwarmWindow).__swarm.getState().ui.replay);
}

describe.concurrent("SwarmView replay in Chromium", () => {
  let bundled: { js: string; css: string };
  let ctx: DescribeContext;

  beforeAll(async () => {
    [bundled, ctx] = await Promise.all([takeBundle<{ js: string; css: string }>("swarm-replay"), describeContext()]);
  });

  it("plays at 4x through the real SwarmView, reaches the newest event, and leaves no clock running", async ({ expect, onTestFinished }) => {
    const errors: string[] = [];
    const page = await openView(ctx, bundled, errors, { onTestFinished }, true);
    await page.locator('[aria-label="Playback speed"] button', { hasText: "4×" }).click();
    const started = Date.now();
    await page.locator('[aria-label="Play replay"]').click();
    expect(await clocks(page)).toBe(1);

    await page.waitForFunction(
      () => {
        const state = (window as unknown as SwarmWindow).__swarm.getState();
        return state.ui.replay !== null && !state.ui.replay.playing && state.ui.replay.seq === state.ui.liveSeq;
      },
      null,
      { timeout: 20_000 },
    );
    const elapsed = Date.now() - started;
    // The run spans 10 event-seconds. At 4x that is 2.5 s of wall time, and at 1x it would be 10 s.
    expect(elapsed).toBeGreaterThanOrEqual(2_400);
    expect(elapsed).toBeLessThan(9_000);

    await page.waitForFunction(() => (window as unknown as SwarmWindow).__clocks() === 0, null, { timeout: 5_000 });
    // The end of the run is still a replay, so the view stays paused until Go live.
    expect(await page.innerText("body")).toContain("Paused");
    expect(errors).toEqual([]);
  }, 60_000);

  it("switching the Reef view away and back during replay keeps one playback clock, and playback carries on", async ({ expect, onTestFinished }) => {
    const errors: string[] = [];
    const page = await openView(ctx, bundled, errors, { onTestFinished }, false);
    await page.locator('[aria-label="Play replay"]').click();
    await page.waitForFunction(() => ((window as unknown as SwarmWindow).__swarm.getState().ui.replay?.seq ?? 0) >= 2, null, {
      timeout: 10_000,
    });
    expect(await clocks(page)).toBe(1);

    await page.locator('[data-reef-view-tab="swarm"]').click();
    expect(await clocks(page)).toBe(1);
    await page.locator('[data-reef-view-tab="reef"]').click();
    expect(await clocks(page)).toBe(1);

    const before = (await replayOf(page))?.seq ?? 0;
    await page.waitForFunction((from: number) => ((window as unknown as SwarmWindow).__swarm.getState().ui.replay?.seq ?? 0) > from, before, {
      timeout: 10_000,
    });

    await page.locator('[aria-label="Pause replay"]').click();
    await page.waitForFunction(() => (window as unknown as SwarmWindow).__clocks() === 0, null, { timeout: 5_000 });
    const paused = (await replayOf(page))?.seq ?? 0;
    await page.waitForFunction(
      (seq: number) => {
        const host = window as unknown as { __quietSince?: number; __swarm: SwarmWindow["__swarm"] };
        host.__quietSince ??= performance.now();
        return host.__swarm.getState().ui.replay?.seq === seq && performance.now() - host.__quietSince >= 500;
      },
      paused,
      { timeout: 2_000 },
    );
    expect((await replayOf(page))?.seq).toBe(paused);
    expect(await clocks(page)).toBe(0);
    expect(errors).toEqual([]);
  }, 60_000);

  it("Go live and unmounting the view each stop the playback clock", async ({ expect, onTestFinished }) => {
    const errors: string[] = [];
    const page = await openView(ctx, bundled, errors, { onTestFinished }, true);
    await page.locator('[aria-label="Play replay"]').click();
    expect(await clocks(page)).toBe(1);
    await page.locator("button", { hasText: "Go live" }).click();
    await page.waitForFunction(() => (window as unknown as SwarmWindow).__clocks() === 0, null, { timeout: 5_000 });
    expect(await replayOf(page)).toBeNull();

    await page.locator('[aria-label="Play replay"]').click();
    expect(await clocks(page)).toBe(1);
    await page.evaluate(() => (window as unknown as SwarmWindow).__unmount());
    await page.waitForFunction(() => (window as unknown as SwarmWindow).__clocks() === 0, null, { timeout: 5_000 });
    expect(await clocks(page)).toBe(0);
    expect(errors).toEqual([]);
  }, 60_000);
});
