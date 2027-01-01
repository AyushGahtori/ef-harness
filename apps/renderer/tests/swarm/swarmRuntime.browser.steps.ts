import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { beforeAll, describe, it } from "vitest";
import type { Page } from "playwright";
import { describeContext, enqueueBundle, pageInDescribe, swarmContractAlias, takeBundle, type DescribeContext, type TestHooks } from "../support/shared-browser.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const rendererRoot = path.resolve(here, "../..");

/**
 * The real swarm runtime, bundled and run in Chromium against a shell page that has the placeholder the shell paints.
 * The port and the shell are named doubles with no project, so no stream starts: this test is about the mount.
 */
const ENTRY = `
import { createSwarmRuntime } from "./src/swarm/swarmRuntime.ts";
import { ReefViewStore } from "./src/swarm/reefViews.ts";
// NoProjectPortDouble: a LivePreloadPort with no project, so the runtime never posts a request.
const live = { projectId: null, postMessage() {}, onMessage() { return () => undefined; }, rpcTaps: new Set() };
// NoProjectShellDouble: a shell daemon surface with no project snapshot.
const shell = { daemon: { subscribe() { return () => undefined; }, store: { view() { return { projectInfo: null }; } } } };
const views = new ReefViewStore(null);
views.select("swarm");
const runtime = createSwarmRuntime({ live, shell, views });
window.__runtime = runtime;
window.__release = runtime.attachDocument(document);
`;

interface RuntimeWindow {
  readonly __runtime: { readonly store: { getState(): { ui: { connection: string } } } };
  readonly __release: () => void;
}

async function bundleRuntime(): Promise<{ script: string; css: string }> {
  const result = await build({
    stdin: { contents: ENTRY, resolveDir: rendererRoot, sourcefile: "swarm-runtime-entry.ts", loader: "ts" },
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    // Only the front door of a shared package names these; what the page uses does not.
    external: ["node:*"],
    outfile: path.join(rendererRoot, "swarm-runtime-entry.js"),
    loader: { ".css": "css" },
    alias: swarmContractAlias(rendererRoot),
    define: { "process.env.NODE_ENV": '"production"' },
    minify: true,
    logLevel: "silent",
  });
  return {
    script: result.outputFiles.find((file) => file.path.endsWith(".js"))?.text ?? "",
    css: result.outputFiles.find((file) => file.path.endsWith(".css"))?.text ?? "",
  };
}

enqueueBundle("swarm-runtime", bundleRuntime);

describe.concurrent("swarmRuntime: the mount in Chromium", () => {
  let script: string;
  let css: string;
  let ctx: DescribeContext;

  beforeAll(async () => {
    const built = await takeBundle<{ script: string; css: string }>("swarm-runtime");
    script = built.script;
    css = built.css;
    ctx = await describeContext();
  });

  async function openShell(hooks: TestHooks): Promise<Page> {
    const page = await pageInDescribe(ctx, hooks);
    // The shell paints the placeholder before any React code runs, exactly as surfaces.ts declares it.
    await page.setContent(
      '<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body>' +
        '<div data-preserve-slot="swarm-panel" data-swarm-mount="placeholder" role="status">The Reef panel is loading.</div>' +
        "</body></html>",
    );
    await page.addStyleTag({ content: css });
    await page.addScriptTag({ content: script });
    await page.waitForSelector('[data-preserve-keep="swarm-panel"] .swarm-root');
    return page;
  }

  it("the placeholder is replaced by the kept React container, and the panel renders inside it", async ({ expect, onTestFinished }) => {
    const page = await openShell({ onTestFinished });
    const state = await page.evaluate(() => ({
      placeholders: document.querySelectorAll('[data-preserve-slot="swarm-panel"]').length,
      containers: document.querySelectorAll('[data-preserve-keep="swarm-panel"]').length,
      panels: document.querySelectorAll(".swarm-root").length,
    }));
    expect(state).toEqual({ placeholders: 0, containers: 1, panels: 1 });
  }, 60_000);

  it("when the shell repaints the placeholder, the same container is adopted again and nothing is duplicated", async ({ expect, onTestFinished }) => {
    const page = await openShell({ onTestFinished });
    await page.evaluate(() => {
      const repaint = document.createElement("div");
      repaint.setAttribute("data-preserve-slot", "swarm-panel");
      repaint.textContent = "The Reef panel is loading.";
      document.body.appendChild(repaint);
    });
    await page.waitForFunction(() => document.querySelectorAll('[data-preserve-slot="swarm-panel"]').length === 0);
    const state = await page.evaluate(() => ({
      containers: document.querySelectorAll('[data-preserve-keep="swarm-panel"]').length,
      panels: document.querySelectorAll(".swarm-root").length,
    }));
    expect(state).toEqual({ containers: 1, panels: 1 });
  }, 60_000);

  it("detaching removes the panel and the container, and the placeholder is not restored", async ({ expect, onTestFinished }) => {
    const page = await openShell({ onTestFinished });
    await page.evaluate(() => (window as unknown as RuntimeWindow).__release());
    const state = await page.evaluate(() => ({
      containers: document.querySelectorAll('[data-preserve-keep="swarm-panel"]').length,
      panels: document.querySelectorAll(".swarm-root").length,
    }));
    expect(state).toEqual({ containers: 0, panels: 0 });
  }, 60_000);
});
