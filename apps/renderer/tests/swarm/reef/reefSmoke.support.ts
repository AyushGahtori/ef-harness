// Shared helpers for the Reef smoke: the bundled stage, the paint check, and the frame meter. Used by reefSmoke.browser.steps.ts (system) and reefRecord.release.test.ts (release).
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import type { Page } from "playwright";
import { swarmContractAlias, type PageOptions, type TestHooks } from "../../support/shared-browser.js";

export const here = path.dirname(fileURLToPath(import.meta.url));
export const rendererRoot = path.resolve(here, "../../..");

/** Where the smoke screenshot lands. Set REEF_SMOKE_DIR to keep it somewhere durable; the default is the OS temp dir. */
export const SCREENSHOT_DIR = process.env.REEF_SMOKE_DIR ?? os.tmpdir();
export const RECORD_MS = 10_000;
export const SHORT_RECORD_MS = 1_500;
export const HOST_VIEWPORT = { width: 960, height: 540 };
/** The stage background (ReefCanvas STAGE_BACKGROUND 0x0a1424), as RGB. */
export const STAGE_BG = { r: 0x0a, g: 0x14, b: 0x24 };
/** Non-blank means a visible share of pixels differs from the background and the scene uses several colours. */
export const MIN_OFF_BACKGROUND_SHARE = 0.02;
export const MIN_DISTINCT_COLOURS = 8;

/**
 * ReefCanvas mounted alone, with the scripted run as the simulator double. SwarmView does not pass onFrameMeter, so the
 * frame meter is reachable only through this entry. SwarmView itself is covered by swarmView.browser.test.ts.
 */
export const ENTRY = `
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { createSwarmStore } from "./src/swarm/store/swarmStore.ts";
import { ReefCanvas } from "./src/swarm/reef/ReefCanvas.ts";
import { PROJECT, scriptedRun, T0 } from "./tests/swarm/fixtures.ts";
export const NOW = T0 + 30000;
export const store = createSwarmStore({ now: () => NOW });
store.dispatch({ type: "reset", projectId: PROJECT, projectTitle: "Reef run", now: NOW });
store.dispatch({ type: "events", origin: "backfill", items: scriptedRun() });
store.dispatch({ type: "sync", connection: "live", hydrating: false });
createRoot(document.getElementById("root")).render(
  createElement(ReefCanvas, {
    store,
    onOpenContext: () => store.dispatch({ type: "tab", tab: "context" }),
    onOpenCoordinator: () => store.dispatch({ type: "tab", tab: "overview" }),
    onFrameMeter: (meter) => { window.__reefMeter = meter; },
  }),
);
`;

export interface MeterLike {
  readonly size: number;
  averageMs(): number;
}

export interface ReefWindow {
  __reefMeter?: MeterLike;
}

export interface PaintStats {
  readonly width: number;
  readonly height: number;
  readonly offBackground: number;
  readonly distinctColours: number;
}

export async function bundle(): Promise<string> {
  const result = await build({
    stdin: { contents: ENTRY, resolveDir: rendererRoot, sourcefile: "reef-smoke-entry.ts", loader: "ts" },
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    // Only the front door of a shared package names these; what the page uses does not.
    external: ["node:*"],
    outfile: path.join(rendererRoot, "reef-smoke-entry.js"),
    // Same as swarmView.browser.test.ts: the swarm contract file, not the package index (which pulls in Node modules).
    alias: swarmContractAlias(rendererRoot),
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "silent",
  });
  return result.outputFiles.find((file) => file.path.endsWith(".js"))?.text ?? "";
}

/** Opens the page and waits for ReefCanvas to report ready. Console and page errors are collected from the first byte. */
export async function openStage(
  browser: { newPage(options?: PageOptions, hooks?: TestHooks): Promise<Page> },
  js: string,
  errors: string[],
  hooks?: TestHooks,
): Promise<Page> {
  const page = await browser.newPage(undefined, hooks);
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  await page.setViewportSize(HOST_VIEWPORT);
  await page.setContent(
    '<!doctype html><html lang="en"><head><meta charset="utf-8"></head>' +
      `<body style="margin:0;background:#0a1424"><div id="root" style="width:100vw;height:100vh"></div></body></html>`,
  );
  await page.addScriptTag({ content: js });
  await page.waitForFunction(() => {
    const status = document.querySelector(".reef-root")?.getAttribute("data-reef-status");
    return status === "ready" || status === "failed";
  }, undefined, { timeout: 30_000 });
  const status = await page.locator(".reef-root").getAttribute("data-reef-status");
  if (status !== "ready") throw new Error(`ReefCanvas did not mount: status ${String(status)}`);
  return page;
}

/** Decodes the screenshot in the page and counts pixels that differ from the stage background. */
export async function paintStats(page: Page, png: Buffer): Promise<PaintStats> {
  const src = `data:image/png;base64,${png.toString("base64")}`;
  return page.evaluate(
    async ({ dataUrl, bg }: { dataUrl: string; bg: { r: number; g: number; b: number } }) => {
      const image = new Image();
      image.src = dataUrl;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) throw new Error("2d context unavailable");
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, image.width, image.height).data;
      const colours = new Set<number>();
      let offBackground = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        const r = pixels[i] ?? 0;
        const g = pixels[i + 1] ?? 0;
        const b = pixels[i + 2] ?? 0;
        colours.add((r << 16) | (g << 8) | b);
        if (r !== bg.r || g !== bg.g || b !== bg.b) offBackground += 1;
      }
      return { width: image.width, height: image.height, offBackground, distinctColours: colours.size };
    },
    { dataUrl: src, bg: STAGE_BG },
  );
}

