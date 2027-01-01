import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { beforeAll, describe, it } from "vitest";
import type { Page } from "playwright";
import { BLOCK_WEBGL_SOURCE, describeContext, enqueueBundle, holdReefCanvas, pageInDescribe, swarmContractAlias, takeBundle, type DescribeContext, type TestHooks } from "../support/shared-browser.js";
import { reefViewStorageKey } from "../../src/swarm/reefViews.js";
import { PROJECT } from "./fixtures.js";

const require = createRequire(import.meta.url);
const axeSource = fs.readFileSync(require.resolve("axe-core"), "utf8");
const here = path.dirname(fileURLToPath(import.meta.url));
const rendererRoot = path.resolve(here, "../..");

/** A real origin, so the page has localStorage (about:blank does not). Each test gets its own host. */
const PAGE_HTML =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"></head>' +
  '<body style="margin:0;height:100%;background:#0b0b0c;color:#ececef;font-family:Inter,sans-serif">' +
  '<div id="root" style="height:100vh"></div></body></html>';

/**
 * The real SwarmView with its Reef view store, driven in Chromium by the scripted run. Office and Board are the shell's
 * own surfaces; in this harness they are placeholders (the shell is not bundled), so only the switcher and the view
 * attribute change for them.
 */
const ENTRY = `
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { createSwarmStore } from "./src/swarm/store/swarmStore.ts";
import { SwarmView } from "./src/swarm/SwarmView.ts";
import { ReefViewStore, browserReefViewStorage } from "./src/swarm/reefViews.ts";
import { PROJECT, scriptedRun, T0 } from "./tests/swarm/fixtures.ts";
const NOW = T0 + 30000;
const store = createSwarmStore({ now: () => NOW });
store.dispatch({ type: "reset", projectId: PROJECT, projectTitle: "Reef run", now: NOW });
store.dispatch({ type: "events", origin: "backfill", items: scriptedRun() });
store.dispatch({ type: "sync", connection: "live", hydrating: false });
const views = new ReefViewStore(browserReefViewStorage());
views.setProject(PROJECT);
createRoot(document.getElementById("root")).render(createElement(SwarmView, { store, views }));
`;

const VIEWS = ["reef", "swarm", "office", "board"] as const;
type View = (typeof VIEWS)[number];

async function bundle(): Promise<{ js: string; css: string }> {
  const result = await build({
    stdin: { contents: ENTRY, resolveDir: rendererRoot, sourcefile: "reef-views-entry.ts", loader: "ts" },
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    // Only the front door of a shared package names these; what the page uses does not.
    external: ["node:*"],
    outfile: path.join(rendererRoot, "reef-views-entry.js"),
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

enqueueBundle("reef-views", bundle);

interface OpenedPanel {
  readonly page: Page;
  /** Console errors and uncaught page errors, from the moment the page opened. */
  readonly errors: string[];
}

let originSerial = 0;

function nextOrigin(): string {
  originSerial += 1;
  return `http://reef-views-${String(originSerial)}.test/`;
}

interface OpenOptions {
  /** Seed the remembered view before the bundle runs. Reef is the default and writes nothing. */
  readonly initialView?: View;
  /** Fail WebGL immediately. Use when the test does not read pixels or the ticker. */
  readonly blockWebgl?: boolean;
}

/**
 * Opens the panel on the shared describe context. `initialView` seeds storage so a non-Reef view never mounts a canvas.
 * Each call uses its own origin unless the caller passes one, so tests do not share the remembered view.
 * Counts requestAnimationFrame calls, which is how Pixi's ticker runs.
 */
async function openPanel(
  ctx: DescribeContext,
  bundled: { js: string; css: string },
  width: number,
  height: number,
  hooks: TestHooks,
  origin: string,
  options: OpenOptions = {},
): Promise<OpenedPanel> {
  const page = await pageInDescribe(ctx, hooks, { viewport: { width, height } });
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => {
    errors.push(`pageerror: ${error.message}`);
  });
  const initialView = options.initialView ?? "reef";
  if (initialView !== "reef") {
    const key = reefViewStorageKey(PROJECT);
    await page.addInitScript(
      (seed) => {
        localStorage.setItem(seed.storageKey, seed.view);
      },
      { storageKey: key, view: initialView },
    );
  }
  if (options.blockWebgl) await page.addInitScript(BLOCK_WEBGL_SOURCE);
  await page.addInitScript(() => {
    const counter = window as unknown as { __raf: number };
    counter.__raf = 0;
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback: FrameRequestCallback) => {
      counter.__raf += 1;
      return raf(callback);
    };
  });
  await page.route(`${origin}**`, (route) => route.fulfill({ status: 200, contentType: "text/html", body: PAGE_HTML }));
  await page.goto(origin);
  await page.addStyleTag({ content: bundled.css });
  await page.addScriptTag({ content: bundled.js });
  // The switcher, not any tablist: the panel has its own. Attached, because Office and Board hide the body.
  await page.waitForSelector("[data-reef-switcher='true']", { state: "attached" });
  return { page, errors };
}

async function waitForView(page: Page, view: View): Promise<void> {
  await page.waitForFunction(
    (expected) => document.querySelector(".swarm-root")?.getAttribute("data-reef-view") === expected,
    view,
  );
}

async function rafCount(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as { __raf: number }).__raf);
}

describe.concurrent("Reef views in Chromium", () => {
  let bundled: { js: string; css: string };
  let ctx: DescribeContext;

  beforeAll(async () => {
    [bundled, ctx] = await Promise.all([takeBundle<{ js: string; css: string }>("reef-views"), describeContext()]);
  });

  it("opens on Reef, flips through all four views by click and by keys, and logs no console errors", async ({ expect, onTestFinished }) => {
    const hooks = { onTestFinished };
    await holdReefCanvas(hooks);
    const { page, errors } = await openPanel(ctx, bundled, 1200, 800, hooks, nextOrigin());
    const trace = await page.evaluate(async () => {
      const viewOf = (): string | null => document.querySelector(".swarm-root")?.getAttribute("data-reef-view") ?? null;
      const selected = (): string | null =>
        document.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute("data-reef-view-tab") ?? null;
      const focused = (): string | null => document.activeElement?.getAttribute("data-reef-view-tab") ?? null;
      const roots = (): number => document.querySelectorAll(".reef-root").length;
      const waitUntil = async (pred: () => boolean): Promise<void> => {
        const start = performance.now();
        while (!pred()) {
          if (performance.now() - start > 5_000) throw new Error(`view did not settle: ${viewOf() ?? "none"} / ${focused() ?? "none"}`);
          await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
        }
      };
      const clickTab = (id: string): void => {
        (document.querySelector(`[data-reef-view-tab="${id}"]`) as HTMLElement).click();
      };
      const press = async (key: string, expectedView: string): Promise<void> => {
        const list = document.querySelector("[data-reef-switcher='true']") as HTMLElement;
        list.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
        await waitUntil(() => viewOf() === expectedView);
      };
      const opened = { view: viewOf(), tab: selected(), canvases: roots() };
      clickTab("swarm");
      await waitUntil(() => viewOf() === "swarm" && roots() === 0);
      const afterSwarm = { tab: selected(), canvases: roots() };
      // Keyboard: the focused tab moves the selection and the focus, wrapping at both ends.
      await press("ArrowRight", "office");
      await waitUntil(() => focused() === "office");
      const officeFocus = focused();
      await press("ArrowRight", "board");
      await press("ArrowRight", "reef");
      await press("ArrowLeft", "board");
      await press("Home", "reef");
      await press("End", "board");
      await waitUntil(() => focused() === "board");
      const endFocus = focused();
      clickTab("reef");
      await waitUntil(() => viewOf() === "reef" && roots() === 1);
      return { opened, afterSwarm, officeFocus, endFocus, backCanvases: roots() };
    });
    expect(trace.opened).toEqual({ view: "reef", tab: "reef", canvases: 1 });
    expect(trace.afterSwarm).toEqual({ tab: "swarm", canvases: 0 });
    expect(trace.officeFocus).toBe("office");
    expect(trace.endFocus).toBe("board");
    expect(trace.backCanvases).toBe(1);
    expect(errors).toEqual([]);
  }, 90_000);

  it("the focused tab shows a visible focus ring", async ({ expect, onTestFinished }) => {
    const hooks = { onTestFinished };
    const { page } = await openPanel(ctx, bundled, 1200, 800, hooks, nextOrigin(), { initialView: "swarm" });
    // Swarm is selected, so its tab is the one in the tab order. The Reef tab is tabindex -1 until it is selected.
    await page.locator('[data-reef-view-tab="swarm"]').focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    const ring = await page.evaluate(() => {
      const active = document.activeElement as HTMLElement | null;
      const style = active ? getComputedStyle(active) : null;
      return {
        tab: active?.getAttribute("data-reef-view-tab") ?? null,
        outlineStyle: style?.outlineStyle ?? null,
        outlineWidth: style?.outlineWidth ?? null,
      };
    });
    expect(ring).toEqual({ tab: "swarm", outlineStyle: "solid", outlineWidth: "2px" });
  }, 60_000);

  it("the Reef ticker runs only while the Reef view is showing", async ({ expect, onTestFinished }) => {
    const hooks = { onTestFinished };
    await holdReefCanvas(hooks);
    const { page, errors } = await openPanel(ctx, bundled, 1200, 800, hooks, nextOrigin());
    await page.waitForFunction(() => (window as unknown as { __raf: number }).__raf > 0);

    await page.click('[data-reef-view-tab="swarm"]');
    await waitForView(page, "swarm");
    const away = await rafCount(page);
    await page.waitForFunction(
      (frozen: number) => (window as unknown as { __raf: number }).__raf === frozen,
      away,
      { timeout: 1_500 },
    );

    await page.click('[data-reef-view-tab="reef"]');
    await waitForView(page, "reef");
    const back = await rafCount(page);
    await page.waitForFunction((from: number) => (window as unknown as { __raf: number }).__raf > from, back, {
      timeout: 3_000,
    });
    expect(errors).toEqual([]);
  }, 90_000);

  it("remembers the view per project: a reopened panel comes back to the last view", async ({ expect, onTestFinished }) => {
    const hooks = { onTestFinished };
    const origin = nextOrigin();
    const first = await openPanel(ctx, bundled, 1200, 800, hooks, origin, { blockWebgl: true });
    await first.page.click('[data-reef-view-tab="board"]');
    await waitForView(first.page, "board");
    await first.page.close();

    const second = await openPanel(ctx, bundled, 1200, 800, hooks, origin);
    const remembered = await second.page.evaluate(() => ({
      view: document.querySelector(".swarm-root")?.getAttribute("data-reef-view") ?? null,
      tab: document.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute("data-reef-view-tab") ?? null,
    }));
    expect(remembered).toEqual({ view: "board", tab: "board" });
  }, 90_000);

  it("the switcher fits a very small panel without overflowing, and every tab stays reachable", async ({ expect, onTestFinished }) => {
    const hooks = { onTestFinished };
    const { page } = await openPanel(ctx, bundled, 340, 600, hooks, nextOrigin(), { initialView: "swarm" });
    const fit = await page.evaluate(() => {
      const list = document.querySelector('[role="tablist"]') as HTMLElement;
      const tabs = Array.from(list.querySelectorAll<HTMLElement>('[role="tab"]'));
      return {
        overflows: list.scrollWidth > list.clientWidth + 1,
        visible: tabs.every((tab) => tab.getBoundingClientRect().width > 0),
        count: tabs.length,
      };
    });
    expect(fit).toEqual({ overflows: false, visible: true, count: 4 });
  }, 60_000);

  it("with reduced motion requested, the tab transition is off", async ({ expect, onTestFinished }) => {
    const hooks = { onTestFinished };
    const { page } = await openPanel(ctx, bundled, 1200, 800, hooks, nextOrigin(), { initialView: "swarm" });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const duration = await page.evaluate(() => getComputedStyle(document.querySelector('[role="tab"]') as HTMLElement).transitionDuration);
    expect(duration).toBe("0s");
  }, 60_000);

  it("the whole panel passes axe-core with zero violations on all four views", async ({ expect, onTestFinished }) => {
    const hooks = { onTestFinished };
    const release = await holdReefCanvas(hooks);
    const { page } = await openPanel(ctx, bundled, 1200, 800, hooks, nextOrigin());
    await page.addScriptTag({ content: axeSource });
    const found: string[] = [];
    for (const view of VIEWS) {
      if (view === "reef") await waitForView(page, view);
      else {
        await page.click(`[data-reef-view-tab="${view}"]`);
        await waitForView(page, view);
      }
      // The canvas is gone once Swarm is showing, so the WebGL slot can be reused for the other Reef tests.
      if (view === "swarm") {
        await page.waitForFunction(() => document.querySelectorAll("canvas").length === 0);
        release();
      }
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
        return result.violations.map((item) => `${item.id}:${item.impact ?? "unknown"}`);
      });
      found.push(...violations.map((item) => `${view} ${item}`));
    }
    expect(found).toEqual([]);
  }, 120_000);
});
