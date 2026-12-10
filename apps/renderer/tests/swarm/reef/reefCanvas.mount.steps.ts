import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { beforeAll, describe, it } from "vitest";
import type { Page } from "playwright";
import { describeContext, enqueueBundle, holdReefCanvas, pageInDescribe, swarmContractAlias, takeBundle, type DescribeContext } from "../../support/shared-browser.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const rendererRoot = path.resolve(here, "../../..");

/**
 * ReefCanvas mounted alone in Chromium (it needs WebGL and a DOM host, which the renderer's node vitest environment lacks).
 * The entry exposes `window.__unmount`, which unmounts the React root the way leaving the Reef view does. The ticker is
 * counted through requestAnimationFrame, which is how Pixi's ticker runs. The scripted run is the simulator double.
 */
const ENTRY = `
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { createSwarmStore } from "./src/swarm/store/swarmStore.ts";
import { ReefCanvas } from "./src/swarm/reef/ReefCanvas.ts";
import { PROJECT, scriptedRun, T0 } from "./tests/swarm/fixtures.ts";
const NOW = T0 + 30000;
const store = createSwarmStore({ now: () => NOW });
store.dispatch({ type: "reset", projectId: PROJECT, projectTitle: "Reef run", now: NOW });
store.dispatch({ type: "events", origin: "backfill", items: scriptedRun() });
store.dispatch({ type: "sync", connection: "live", hydrating: false });
const root = createRoot(document.getElementById("root"));
window.__unmount = () => root.unmount();
root.render(createElement(ReefCanvas, { store }));
`;

async function bundle(): Promise<string> {
  const result = await build({
    stdin: { contents: ENTRY, resolveDir: rendererRoot, sourcefile: "reef-canvas-mount-entry.ts", loader: "ts" },
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    outfile: path.join(rendererRoot, "reef-canvas-mount-entry.js"),
    alias: swarmContractAlias(rendererRoot),
    define: { "process.env.NODE_ENV": '"production"' },
    minify: true,
    logLevel: "silent",
  });
  return result.outputFiles.find((file) => file.path.endsWith(".js"))?.text ?? "";
}

enqueueBundle("reef-canvas", bundle);

async function frames(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as { __raf: number }).__raf);
}

describe.concurrent("ReefCanvas mount and unmount (Chromium)", () => {
  let script: string;
  let ctx: DescribeContext;

  beforeAll(async () => {
    [script, ctx] = await Promise.all([takeBundle<string>("reef-canvas"), describeContext()]);
  });

  it("mounts a Pixi canvas that fits its host, and unmount removes the canvas and stops the ticker", async ({ expect, onTestFinished }) => {
    await holdReefCanvas({ onTestFinished });
    const page = await pageInDescribe(ctx, { onTestFinished }, { viewport: { width: 960, height: 540 } });
    const errors: string[] = [];
    page.on("pageerror", (error) => {
      errors.push(`pageerror: ${error.message}`);
    });
    await page.setViewportSize({ width: 960, height: 540 });
    await page.setContent('<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0"><div id="root" style="height:100vh"></div></body></html>');
    // Counts frames before the bundle loads, so Pixi's ticker is counted from its first request. (setContent does not run
    // addInitScript, so this is installed directly.)
    await page.evaluate(() => {
      const counter = window as unknown as { __raf: number };
      counter.__raf = 0;
      const raf = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (callback: FrameRequestCallback) => {
        counter.__raf += 1;
        return raf(callback);
      };
    });
    await page.addScriptTag({ content: script });
    await page.waitForSelector('.reef-root[data-reef-status="ready"] canvas');

    // Mounted: one canvas inside the stage. The stage is 480 x 270 and fits the host at a whole-number scale (scale.ts):
    // a 960 x 540 host gives 2x, which is exactly the host.
    const canvasSize = async (): Promise<{ width: number; height: number }> =>
      page.evaluate(() => {
        const canvas = document.querySelector(".reef-root canvas")?.getBoundingClientRect();
        return { width: Math.round(canvas?.width ?? 0), height: Math.round(canvas?.height ?? 0) };
      });
    expect(await page.locator(".reef-root canvas").count()).toBe(1);
    expect(await canvasSize()).toEqual({ width: 960, height: 540 });

    // The stage resizes with its panel: each host size gives its whole-number scale (smaller at 1x, larger at 3x).
    await page.setViewportSize({ width: 720, height: 480 });
    await page.waitForFunction(
      () => {
        const canvas = document.querySelector(".reef-root canvas")?.getBoundingClientRect();
        return Math.round(canvas?.width ?? 0) === 480;
      },
      undefined,
      { timeout: 5_000 },
    );
    expect(await canvasSize()).toEqual({ width: 480, height: 270 });
    await page.setViewportSize({ width: 1440, height: 810 });
    await page.waitForFunction(
      () => {
        const canvas = document.querySelector(".reef-root canvas")?.getBoundingClientRect();
        return Math.round(canvas?.width ?? 0) === 1440;
      },
      undefined,
      { timeout: 5_000 },
    );
    expect(await canvasSize()).toEqual({ width: 1440, height: 810 });

    // Running: the ticker requests frames.
    const running = await frames(page);
    await page.waitForFunction((from: number) => (window as unknown as { __raf: number }).__raf > from, running, {
      timeout: 5_000,
    });

    // Unmount: the Pixi application is destroyed, its canvas removed, and the ticker stops.
    await page.evaluate(() => (window as unknown as { __unmount: () => void }).__unmount());
    expect(await page.locator("canvas").count()).toBe(0);
    expect(await page.locator(".reef-root").count()).toBe(0);
    // setTimeout, not waitForFunction: Playwright's poll loop uses requestAnimationFrame, which this page counts.
    const stopped = await frames(page);
    const stayed = await page.evaluate(() => {
      const host = window as unknown as { __raf: number };
      const from = host.__raf;
      return new Promise<boolean>((resolve) => {
        setTimeout(() => resolve(host.__raf === from), 300);
      });
    });
    expect(stayed).toBe(true);
    expect(await frames(page)).toBe(stopped);
    expect(errors).toEqual([]);
  }, 90_000);
});
