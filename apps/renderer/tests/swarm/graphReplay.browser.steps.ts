import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { beforeAll, describe, it } from "vitest";
import type { Page } from "playwright";
import { describeContext, enqueueBundle, pageInDescribe, swarmContractAlias, takeBundle, type DescribeContext, type TestHooks } from "../support/shared-browser.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const rendererRoot = path.resolve(here, "../..");
const swarmCss = fs.readFileSync(path.join(rendererRoot, "src/swarm/swarm.css"), "utf8");

/**
 * The real SwarmPanel, bundled with esbuild and wired to the real store, so the Graph and the scrubber are driven
 * through the same actions the app uses. The store is seeded with the scripted run.
 */
const ENTRY = `
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { createSwarmStore } from "./src/swarm/store/swarmStore.ts";
import { SwarmPanel } from "./src/swarm/panel/SwarmPanel.ts";
import { PROJECT, T0 } from "./tests/swarm/fixtures.ts";
import { longRun } from "./tests/swarm/replayRun.ts";
const NOW = T0 + 30000;
const store = createSwarmStore({ now: () => NOW });
store.dispatch({ type: "reset", projectId: PROJECT, projectTitle: "Reef run", now: NOW });
store.dispatch({ type: "events", origin: "backfill", items: longRun(400) });
store.dispatch({ type: "sync", connection: "live", hydrating: false });
const actions = {
  select: (workerId) => store.dispatch({ type: "select", workerId }),
  setTab: (tab) => store.dispatch({ type: "tab", tab }),
  replay: {
    start: () => store.dispatch({ type: "replayStart" }),
    seek: (seq) => store.dispatch({ type: "replaySeek", seq }),
    play: () => store.dispatch({ type: "replayPlay" }),
    pause: () => store.dispatch({ type: "replayPause" }),
    setSpeed: (speed) => store.dispatch({ type: "replaySpeed", speed }),
    goLive: () => store.dispatch({ type: "goLive" }),
  },
};
window.__swarm = store;
const root = createRoot(document.getElementById("root"));
const draw = () => root.render(createElement(SwarmPanel, { model: store.getState().model, ui: store.getState().ui, actions }));
store.subscribe(draw);
draw();
`;

interface SwarmWindow {
  readonly __swarm: {
    dispatch(action: unknown): void;
    getState(): {
      ui: { replay: { seq: number; playing: boolean } | null; replaySpeed: number; selectedWorkerId: string | null };
    };
  };
}

async function bundle(): Promise<string> {
  const result = await build({
    stdin: { contents: ENTRY, resolveDir: rendererRoot, sourcefile: "graph-replay-entry.ts", loader: "ts" },
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    // Only the front door of a shared package names these; what the page uses does not.
    external: ["node:*"],
    outfile: path.join(rendererRoot, "graph-replay-entry.js"),
    // Only the swarm contract is needed, so the bundle takes that file directly, as the other browser suites do.
    alias: swarmContractAlias(rendererRoot),
    define: { "process.env.NODE_ENV": '"production"' },
    minify: true,
    logLevel: "silent",
  });
  return result.outputFiles.find((file) => file.path.endsWith(".js"))?.text ?? "";
}

enqueueBundle("graph-replay", bundle);

async function openPanel(
  ctx: DescribeContext,
  js: string,
  errors: string[],
  hooks: TestHooks,
): Promise<Page> {
  const page = await pageInDescribe(ctx, hooks);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 420, height: 900 });
  await page.setContent(
    '<!doctype html><html lang="en"><head><meta charset="utf-8"></head>' +
      '<body style="margin:0;background:#0b0b0c;color:#ececef;font-family:Inter,sans-serif"><div id="root"></div></body></html>',
  );
  await page.addStyleTag({ content: swarmCss });
  await page.addScriptTag({ content: js });
  await page.waitForSelector(".swarm-panel-inner");
  return page;
}

/** The replay state in the store, or null when the view follows the run. */
async function replayState(page: Page): Promise<{ seq: number; playing: boolean } | null> {
  return page.evaluate(() => (window as unknown as SwarmWindow).__swarm.getState().ui.replay);
}

describe.concurrent("graph and replay in Chromium", () => {
  let js: string;
  let ctx: DescribeContext;

  beforeAll(async () => {
    [js, ctx] = await Promise.all([takeBundle<string>("graph-replay"), describeContext()]);
  });

  it("the arrow keys and End and Home move focus between graph nodes, and only the focused node is in the tab order", async ({ expect, onTestFinished }) => {
    const errors: string[] = [];
    const page = await openPanel(ctx, js, errors, { onTestFinished });
    await page.locator('[role="tab"]', { hasText: "Graph" }).click();
    const nodes = page.locator("[data-graph-node]");
    const total = await nodes.count();
    expect(total).toBeGreaterThan(2);

    await nodes.first().focus();
    await page.keyboard.press("ArrowRight");
    const afterRight = await page.evaluate(() => {
      const listed = [...document.querySelectorAll("[data-graph-node]")];
      return {
        focused: document.activeElement?.getAttribute("data-graph-node") ?? null,
        second: listed[1]?.getAttribute("data-graph-node") ?? null,
        tabSecond: listed[1]?.getAttribute("tabindex") ?? null,
        tabFirst: listed[0]?.getAttribute("tabindex") ?? null,
      };
    });
    expect(afterRight.focused).toBe(afterRight.second);
    expect(afterRight.tabSecond).toBe("0");
    expect(afterRight.tabFirst).toBe("-1");

    await page.keyboard.press("End");
    const afterEnd = await page.evaluate((count: number) => {
      const listed = [...document.querySelectorAll("[data-graph-node]")];
      return {
        focused: document.activeElement?.getAttribute("data-graph-node") ?? null,
        last: listed[count - 1]?.getAttribute("data-graph-node") ?? null,
      };
    }, total);
    expect(afterEnd.focused).toBe(afterEnd.last);

    await page.keyboard.press("Home");
    const afterHome = await page.evaluate(() => ({
      focused: document.activeElement?.getAttribute("data-graph-node") ?? null,
      first: document.querySelector("[data-graph-node]")?.getAttribute("data-graph-node") ?? null,
    }));
    expect(afterHome.focused).toBe(afterHome.first);
    expect(errors).toEqual([]);
  }, 60_000);

  it("clicking a graph node selects that worker, and the node reports it as pressed", async ({ expect, onTestFinished }) => {
    const errors: string[] = [];
    const page = await openPanel(ctx, js, errors, { onTestFinished });
    await page.locator('[role="tab"]', { hasText: "Graph" }).click();
    const target = page.locator("[data-graph-node]").nth(2);
    const id = await target.getAttribute("data-graph-node");
    await target.click();
    expect(await target.getAttribute("aria-pressed")).toBe("true");
    const selected = await page.evaluate(() => (window as unknown as SwarmWindow).__swarm.getState().ui.selectedWorkerId);
    expect(selected).toBe(id);
    expect(errors).toEqual([]);
  }, 60_000);

  it("play, pause, speed, the scrubber's arrow keys and Go live drive the replay, and the header says whether the replay runs or is paused", async ({ expect, onTestFinished }) => {
    const errors: string[] = [];
    const page = await openPanel(ctx, js, errors, { onTestFinished });
    expect(await replayState(page)).toBeNull();

    await page.locator('[aria-label="Play replay"]').click();
    expect(await replayState(page)).toMatchObject({ playing: true });
    expect(await page.innerText("body")).toContain("Replaying");

    await page.locator('[aria-label="Pause replay"]').click();
    expect(await replayState(page)).toMatchObject({ playing: false });
    expect(await page.innerText("body")).toContain("Paused replay");

    await page.locator('[aria-label="Playback speed"] button', { hasText: "4×" }).click();
    expect(await page.evaluate(() => (window as unknown as SwarmWindow).__swarm.getState().ui.replaySpeed)).toBe(4);

    const before = (await replayState(page))?.seq ?? -1;
    await page.locator('[aria-label="Replay position"]').focus();
    await page.keyboard.press("ArrowRight");
    expect(await replayState(page)).toMatchObject({ seq: before + 1, playing: false });

    await page.locator("button", { hasText: "Go live" }).click();
    expect(await replayState(page)).toBeNull();
    expect(await page.innerText("body")).not.toContain("Paused");
    expect(await page.innerText("body")).not.toContain("Replaying");
    expect(errors).toEqual([]);
  }, 60_000);
});
