// covers: AREA-SWARM — the Reef stage keeps painting for ten seconds of real frames in Chromium, and the frame meter counts them (release: timing run, not a fast test)
import { beforeAll, describe, expect, it } from "vitest";
import { browser } from "../../support/shared-browser.js";
import { bundle, openStage, RECORD_MS, type ReefWindow } from "./reefSmoke.support.js";

describe("Reef stage frame recording (Chromium, ten seconds)", () => {
  let js: string;

  beforeAll(async () => {
    js = await bundle();
  });

  it("records ten seconds of frames: rAF presentations in the page, plus the Pixi frame meter at the end", async () => {
    const errors: string[] = [];
    const page = await openStage(browser, js, errors);
    // Let the first frames and the hand-off beats settle before the recording starts.
    await page.waitForTimeout(1_000);

    const rafFps = await page.evaluate(
      (durationMs: number) =>
        new Promise<number>((resolve) => {
          let frames = 0;
          const start = performance.now();
          const onFrame = (): void => {
            frames += 1;
            const elapsed = performance.now() - start;
            if (elapsed < durationMs) requestAnimationFrame(onFrame);
            else resolve((frames * 1000) / elapsed);
          };
          requestAnimationFrame(onFrame);
        }),
      RECORD_MS,
    );
    const meter = await page.evaluate(() => {
      const current = (window as unknown as ReefWindow).__reefMeter;
      return { samples: current?.size ?? 0, averageFrameMs: current?.averageMs() ?? 0 };
    });
    const meterFps = meter.averageFrameMs > 0 ? 1000 / meter.averageFrameMs : 0;
    console.info(
      `REEF_RECORD fps over ${String(RECORD_MS / 1000)} s: rAF ${rafFps.toFixed(1)}; frameMeter ${meterFps.toFixed(1)} ` +
        `(${String(meter.samples)} samples, average ${meter.averageFrameMs.toFixed(2)} ms)`,
    );
    expect(rafFps).toBeGreaterThan(0);
    expect(meter.samples).toBeGreaterThan(0);
    expect(errors).toEqual([]);
    await page.close();
  }, 60_000);
});
