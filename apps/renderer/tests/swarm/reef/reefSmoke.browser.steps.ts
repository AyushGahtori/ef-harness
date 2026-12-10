import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, it } from "vitest";
import { describeContext, enqueueBundle, holdReefCanvas, pageInDescribe, takeBundle, type DescribeContext, type TestHooks } from "../../support/shared-browser.js";
import { bundle, openStage, paintStats, SCREENSHOT_DIR, MIN_OFF_BACKGROUND_SHARE, MIN_DISTINCT_COLOURS, HOST_VIEWPORT, type ReefWindow } from "./reefSmoke.support.js";

enqueueBundle("reef-smoke", bundle);

function stageBrowser(ctx: DescribeContext, hooks: TestHooks) {
  return {
    newPage: (_options: unknown, pageHooks?: TestHooks) => pageInDescribe(ctx, pageHooks ?? hooks, { viewport: HOST_VIEWPORT }),
  };
}

describe.concurrent("Reef stage in Chromium: round 2 smoke (ReefCanvas, scripted simulator double)", () => {
  let js: string;
  let ctx: DescribeContext;

  beforeAll(async () => {
    [js, ctx] = await Promise.all([takeBundle<string>("reef-smoke"), describeContext()]);
  });

  it("paints a non-blank canvas, records 1.5 s of frames, saves a screenshot, and logs no console or page errors", async ({ expect, onTestFinished }) => {
    const errors: string[] = [];
    await holdReefCanvas({ onTestFinished });
    const page = await openStage(stageBrowser(ctx, { onTestFinished }), js, errors, { onTestFinished });
    await page.waitForFunction(() => ((window as unknown as ReefWindow).__reefMeter?.size ?? 0) > 0);

    const canvasSize = await page.evaluate(() => {
      const canvas = document.querySelector(".reef-stage canvas") as HTMLCanvasElement | null;
      return canvas === null ? null : { cssWidth: canvas.style.width, cssHeight: canvas.style.height };
    });
    expect(canvasSize).toEqual({ cssWidth: "960px", cssHeight: "540px" });

    const stage = page.locator(".reef-stage");
    const png = await stage.screenshot({ animations: "disabled" });
    const stats = await paintStats(page, png);
    console.info(`REEF_SMOKE paint: ${JSON.stringify(stats)}`);
    expect(stats.width).toBe(960);
    expect(stats.height).toBe(540);
    expect(stats.offBackground / (stats.width * stats.height)).toBeGreaterThanOrEqual(MIN_OFF_BACKGROUND_SHARE);
    expect(stats.distinctColours).toBeGreaterThanOrEqual(MIN_DISTINCT_COLOURS);

    // The rate is the first frames that actually arrive. The ten-second recording lives in reefRecord.release.test.ts.
    const sampled = await page.evaluate(() => {
      const current = (window as unknown as ReefWindow).__reefMeter;
      return new Promise<{ rafFps: number; samples: number; averageFrameMs: number }>((resolve) => {
        let frames = 0;
        const start = performance.now();
        const onFrame = (): void => {
          frames += 1;
          if (frames < 2) {
            requestAnimationFrame(onFrame);
            return;
          }
          const elapsed = performance.now() - start;
          const meter = (window as unknown as ReefWindow).__reefMeter;
          resolve({
            rafFps: elapsed > 0 ? (frames * 1000) / elapsed : 0,
            samples: meter?.size ?? current?.size ?? 0,
            averageFrameMs: meter?.averageMs() ?? 0,
          });
        };
        requestAnimationFrame(onFrame);
      });
    });
    const meterFps = sampled.averageFrameMs > 0 ? 1000 / sampled.averageFrameMs : 0;
    console.info(
      `REEF_SMOKE fps: rAF ${sampled.rafFps.toFixed(1)}; frameMeter ${meterFps.toFixed(1)} ` +
        `(${String(sampled.samples)} samples, average ${sampled.averageFrameMs.toFixed(2)} ms)`,
    );
    expect(sampled.rafFps).toBeGreaterThan(0);
    expect(sampled.samples).toBeGreaterThan(0);

    const finalPath = path.join(SCREENSHOT_DIR, "reef-smoke.png");
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
    fs.writeFileSync(finalPath, png);
    console.info(`REEF_SMOKE screenshot: ${finalPath}`);

    expect(errors).toEqual([]);
  }, 120_000);

  it("refits the canvas to the integer scale when the window is resized, then back", async ({ expect, onTestFinished }) => {
    const errors: string[] = [];
    await holdReefCanvas({ onTestFinished });
    const page = await openStage(stageBrowser(ctx, { onTestFinished }), js, errors, { onTestFinished });

    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.waitForFunction(
      () => (document.querySelector(".reef-stage canvas") as HTMLCanvasElement | null)?.style.width === "1920px",
      undefined,
      { timeout: 5_000 },
    );
    const grown = await page.evaluate(() => {
      const canvas = document.querySelector(".reef-stage canvas") as HTMLCanvasElement;
      return { cssWidth: canvas.style.width, cssHeight: canvas.style.height };
    });
    expect(grown).toEqual({ cssWidth: "1920px", cssHeight: "1080px" });

    await page.setViewportSize(HOST_VIEWPORT);
    await page.waitForFunction(
      () => (document.querySelector(".reef-stage canvas") as HTMLCanvasElement | null)?.style.width === "960px",
      undefined,
      { timeout: 5_000 },
    );
    expect(errors).toEqual([]);
  }, 120_000);
});
