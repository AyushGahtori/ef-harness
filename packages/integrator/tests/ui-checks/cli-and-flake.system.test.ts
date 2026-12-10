// covers: AREA-VERIFY — keeps identical layouts stable across ten masked screenshot comparisons
import { describe, expect, it } from "vitest";
import { compareRasterFrames } from "../../src/ui-checks/visual-diff-artifacts.js";
import { SCREENSHOT_TOLERANCE } from "../../src/ui-checks/constants.js";
import { compliantScreenshot, dynamicMaskedScreenshot } from "./fixtures.js";

describe("cli skip and screenshot flake tolerance", () => {
  it("keeps identical layouts stable across ten masked screenshot comparisons", () => {
    const baseline = compliantScreenshot();
    const clocked = compliantScreenshot();
    const maskedFrame = {
      ...dynamicMaskedScreenshot(),
      pixels: dynamicMaskedScreenshot().pixels.slice(),
    };
    const maskedFrameVariant = {
      ...maskedFrame,
      pixels: maskedFrame.pixels.slice(),
    };
    maskedFrameVariant.pixels[0] = 255;
    for (let run = 0; run < 10; run += 1) {
      const same = compareRasterFrames(baseline, clocked, {
        maxDiffPixelRatio: SCREENSHOT_TOLERANCE.maxDiffPixelRatio,
        threshold: SCREENSHOT_TOLERANCE.threshold,
      });
      expect(same.diffRatio).toBe(0);
      const masked = compareRasterFrames(maskedFrame, maskedFrameVariant, {
        maxDiffPixelRatio: SCREENSHOT_TOLERANCE.maxDiffPixelRatio,
        threshold: SCREENSHOT_TOLERANCE.threshold,
        masked: new Set(["0,0", "1,0", "2,0"]),
      });
      expect(masked.diffRatio).toBe(0);
    }
  });
});
