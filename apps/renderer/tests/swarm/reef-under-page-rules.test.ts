// The page's content security policy forbids eval. Pixi needs its eval-free module for the Reef to start.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

describe("the Reef under the page rules", () => {
  it("loads Pixi's eval-free module while the page forbids eval", () => {
    expect(read("../../scripts/bundle-app.mjs")).not.toContain("'unsafe-eval'");
    expect(read("../../src/swarm/reef/ReefCanvas.ts")).toContain('import "pixi.js/unsafe-eval";');
  });
});
