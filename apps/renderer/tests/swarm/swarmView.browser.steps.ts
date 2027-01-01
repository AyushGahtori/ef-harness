import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { beforeAll, describe, it } from "vitest";
import type { Page } from "playwright";
import { BLOCK_WEBGL_SOURCE, describeContext, enqueueBundle, pageInDescribe, swarmContractAlias, takeBundle, type DescribeContext, type TestHooks } from "../support/shared-browser.js";

const require = createRequire(import.meta.url);
const axeSource = fs.readFileSync(require.resolve("axe-core"), "utf8");
const here = path.dirname(fileURLToPath(import.meta.url));
const rendererRoot = path.resolve(here, "../..");

/** The real SwarmView, bundled with esbuild and driven in Chromium. The store is seeded with the scripted run. */
const ENTRY = `
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { createSwarmStore } from "./src/swarm/store/swarmStore.ts";
import { SwarmView } from "./src/swarm/SwarmView.ts";
import { PROJECT, scriptedRun, T0 } from "./tests/swarm/fixtures.ts";
const NOW = T0 + 30000;
const store = createSwarmStore({ now: () => NOW });
store.dispatch({ type: "reset", projectId: PROJECT, projectTitle: "Reef run", now: NOW });
store.dispatch({ type: "events", origin: "backfill", items: scriptedRun() });
store.dispatch({ type: "sync", connection: "live", hydrating: false });
window.__swarm = store;
createRoot(document.getElementById("root")).render(createElement(SwarmView, { store }));
`;

async function bundle(): Promise<{ js: string; css: string }> {
  const result = await build({
    stdin: { contents: ENTRY, resolveDir: rendererRoot, sourcefile: "swarm-view-entry.ts", loader: "ts" },
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    // Only the front door of a shared package names these; what the page uses does not.
    external: ["node:*"],
    outfile: path.join(rendererRoot, "swarm-view-entry.js"),
    loader: { ".css": "css" },
    // The swarm UI needs only the swarm contract. Its source imports nothing but zod, so the browser bundle takes
    // that file directly instead of the package index, which pulls in Node-only modules.
    alias: swarmContractAlias(rendererRoot),
    define: { "process.env.NODE_ENV": '"production"' },
    minify: true,
    logLevel: "silent",
  });
  const js = result.outputFiles.find((file) => file.path.endsWith(".js"))?.text ?? "";
  const css = result.outputFiles.find((file) => file.path.endsWith(".css"))?.text ?? "";
  return { js, css };
}

enqueueBundle("swarm-view", bundle);

async function openView(
  ctx: DescribeContext,
  bundled: { js: string; css: string },
  width: number,
  height: number,
  hooks: TestHooks,
): Promise<Page> {
  const page = await pageInDescribe(ctx, hooks, { viewport: { width, height } });
  // The panel assertions do not read pixels. Blocking WebGL keeps these pages off the four-context GPU cap.
  await page.setContent(
    '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
      `<script>${BLOCK_WEBGL_SOURCE}</script></head>` +
      '<body style="margin:0;height:100%;background:#0b0b0c;color:#ececef;font-family:Inter,sans-serif">' +
      '<div id="root" style="height:100vh"></div></body></html>',
  );
  await page.addStyleTag({ content: bundled.css });
  await page.addScriptTag({ content: bundled.js });
  await page.waitForSelector(".swarm-panel-wrap");
  return page;
}

async function panelValueNow(page: Page): Promise<number> {
  return page.evaluate(() => Number(document.querySelector(".swarm-resizer")?.getAttribute("aria-valuenow")));
}

describe.concurrent("SwarmView in Chromium", () => {
  let bundled: { js: string; css: string };
  let ctx: DescribeContext;

  beforeAll(async () => {
    [bundled, ctx] = await Promise.all([takeBundle<{ js: string; css: string }>("swarm-view"), describeContext()]);
  });

  it("the stage is a placeholder hidden from assistive tech, and the panel is 380 px by default", async ({ expect, onTestFinished }) => {
    const page = await openView(ctx, bundled, 1200, 800, { onTestFinished });
    const result = await page.evaluate(() => ({
      stageHidden: document.getElementById("swarm-stage")?.getAttribute("aria-hidden"),
      wrapWidth: (document.getElementById("swarm-panel-wrap") as HTMLElement).style.width,
      valueNow: document.querySelector(".swarm-resizer")?.getAttribute("aria-valuenow"),
    }));
    expect(result).toEqual({ stageHidden: "true", wrapWidth: "380px", valueNow: "380" });
  }, 60_000);

  it("the resizer steps 16 px with the arrow keys and stops at 320 and 560 px", async ({ expect, onTestFinished }) => {
    const page = await openView(ctx, bundled, 1200, 800, { onTestFinished });
    const values = await page.evaluate(async () => {
      const el = document.querySelector(".swarm-resizer") as HTMLElement;
      el.focus();
      const read = (): number => Number(el.getAttribute("aria-valuenow"));
      const press = async (key: string): Promise<void> => {
        el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
        await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
      };
      const out: number[] = [];
      for (const key of ["ArrowLeft", "Home", "ArrowRight", "End", "ArrowLeft"]) {
        await press(key);
        out.push(read());
      }
      return out;
    });
    expect(values).toEqual([396, 320, 320, 560, 560]);
  }, 60_000);

  it("dragging the resizer left widens the panel, and is clamped at 560 px", async ({ expect, onTestFinished }) => {
    const page = await openView(ctx, bundled, 1200, 800, { onTestFinished });
    const box = await page.locator(".swarm-resizer").boundingBox();
    if (box === null) throw new Error("resizer has no box");
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 60, y, { steps: 4 });
    await page.mouse.up();
    expect(await panelValueNow(page)).toBe(440);

    const again = await page.locator(".swarm-resizer").boundingBox();
    if (again === null) throw new Error("resizer has no box");
    await page.mouse.move(again.x + again.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(again.x - 600, y, { steps: 6 });
    await page.mouse.up();
    expect(await panelValueNow(page)).toBe(560);
  }, 60_000);

  it("collapse folds the panel into a mini pill, and the pill brings it back", async ({ expect, onTestFinished }) => {
    const page = await openView(ctx, bundled, 1200, 800, { onTestFinished });
    const folded = await page.evaluate(async () => {
      const shown = (selector: string): boolean => {
        const node = document.querySelector(selector) as HTMLElement | null;
        if (node === null) return false;
        const style = getComputedStyle(node);
        return style.display !== "none" && style.visibility !== "hidden" && !node.hidden;
      };
      const click = (selector: string): void => {
        (document.querySelector(selector) as HTMLElement).click();
      };
      const waitFor = async (pred: () => boolean): Promise<void> => {
        const start = performance.now();
        while (!pred()) {
          if (performance.now() - start > 5_000) throw new Error("collapse did not settle");
          await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
        }
      };
      click(".swarm-collapse");
      await waitFor(() => document.querySelectorAll(".swarm-mini-pill").length === 1 && !shown("#swarm-panel-wrap"));
      const collapsed = { pills: document.querySelectorAll(".swarm-mini-pill").length, panelHidden: !shown("#swarm-panel-wrap") };
      click(".swarm-mini-pill");
      await waitFor(() => shown("#swarm-panel-wrap") && document.querySelectorAll(".swarm-mini-pill").length === 0);
      return {
        collapsed,
        restored: { panelVisible: shown("#swarm-panel-wrap"), pills: document.querySelectorAll(".swarm-mini-pill").length },
      };
    });
    expect(folded.collapsed).toEqual({ pills: 1, panelHidden: true });
    expect(folded.restored).toEqual({ panelVisible: true, pills: 0 });
  }, 60_000);

  it("below 900 px the panel is a bottom drawer with no resizer, and above it the panel sits beside the stage", async ({ expect, onTestFinished }) => {
    const page = await openView(ctx, bundled, 800, 700, { onTestFinished });
    const narrow = await page.evaluate(() => {
      const wrap = document.getElementById("swarm-panel-wrap") as HTMLElement;
      const body = document.querySelector(".swarm-body") as HTMLElement;
      const resizer = document.querySelector(".swarm-resizer") as HTMLElement;
      return {
        flexDirection: getComputedStyle(body).flexDirection,
        wrapWidth: Math.round(wrap.getBoundingClientRect().width),
        resizerDisplay: getComputedStyle(resizer).display,
      };
    });
    expect(narrow).toEqual({ flexDirection: "column", wrapWidth: 800, resizerDisplay: "none" });

    await page.setViewportSize({ width: 1200, height: 800 });
    const wide = await page.evaluate(() => ({
      flexDirection: getComputedStyle(document.querySelector(".swarm-body") as HTMLElement).flexDirection,
      resizerDisplay: getComputedStyle(document.querySelector(".swarm-resizer") as HTMLElement).display,
    }));
    expect(wide).toEqual({ flexDirection: "row", resizerDisplay: "block" });
  }, 60_000);

  it("a reconnecting connection shows the banner, and the banner clears when live again", async ({ expect, onTestFinished }) => {
    const page = await openView(ctx, bundled, 1200, 800, { onTestFinished });
    const banner = await page.evaluate(async () => {
      const host = window as unknown as { __swarm: { dispatch(action: unknown): void } };
      const count = (): number => document.querySelectorAll(".swarm-banner").length;
      const text = (): string => document.querySelector(".swarm-banner")?.textContent ?? "";
      const waitFor = async (pred: () => boolean): Promise<void> => {
        const start = performance.now();
        while (!pred()) {
          if (performance.now() - start > 5_000) throw new Error("banner did not settle");
          await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
        }
      };
      const before = count();
      host.__swarm.dispatch({ type: "sync", connection: "reconnecting" });
      await waitFor(() => text().includes("Reconnecting to the daemon"));
      const during = text();
      host.__swarm.dispatch({ type: "sync", connection: "live" });
      await waitFor(() => count() === 0);
      return { before, during, after: count() };
    });
    expect(banner.before).toBe(0);
    expect(banner.during).toContain("Reconnecting to the daemon");
    expect(banner.after).toBe(0);
  }, 60_000);

  it("a live phase completion is spoken by the polite live region", async ({ expect, onTestFinished }) => {
    const page = await openView(ctx, bundled, 1200, 800, { onTestFinished });
    const spoken = await page.evaluate(async () => {
      const host = window as unknown as { __swarm: { dispatch(action: unknown): void } };
      host.__swarm.dispatch({
        type: "events",
        origin: "live",
        items: [{ seq: 20, projectId: "proj-reef", event: { t: "phase.completed", at: 1_750_000_070_000, phase: "spec" } }],
      });
      const start = performance.now();
      while (performance.now() - start < 5_000) {
        // The Reef stage has its own status region under an aria-hidden parent, so scope to the panel's LiveRegion.
        const text = document.querySelector('[data-announcement][aria-live="polite"]')?.textContent ?? "";
        if (text === "Phase Spec complete") return text;
        await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
      }
      return document.querySelector('[data-announcement][aria-live="polite"]')?.textContent ?? "";
    });
    expect(spoken).toBe("Phase Spec complete");
  }, 60_000);

  it("the whole view passes axe-core with zero serious or critical violations", async ({ expect, onTestFinished }) => {
    const page = await openView(ctx, bundled, 1200, 800, { onTestFinished });
    await page.addScriptTag({ content: axeSource });
    const violations = await page.evaluate(async () => {
      const runtime = globalThis as unknown as {
            axe: {
              run: (
                node: Element,
                options?: { resultTypes?: string[] },
              ) => Promise<{ violations: { id: string; impact: string | null }[] }>;
            };
      };
      const root = document.querySelector(".swarm-root");
      if (!root) throw new Error("swarm root missing");
        const result = await runtime.axe.run(root, { resultTypes: ["violations"] });
      return result.violations
        .filter((item) => item.impact === "serious" || item.impact === "critical")
        .map((item) => `${item.id}:${item.impact ?? "unknown"}`);
    });
    expect(violations).toEqual([]);
  }, 60_000);
});
