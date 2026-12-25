/** A build parked at the spending limit says where the limit is changed, in the words that are on the screen. */
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { capReachedMessage } from "../../src/execution/build-outcome.js";

const source = (file: string): string => fs.readFileSync(fileURLToPath(new URL(`../../../${file}`, import.meta.url)), "utf8");

describe("the spending-limit message", () => {
  it("names the place and what to press there, and every name is on the screen", () => {
    const message = capReachedMessage(2_000_000, 2_000_000);
    expect(message).toContain("($2.00 of $2.00 used)");
    for (const [words, screen] of [
      ["EF Center", "opencode-plugin/src/gui/view-model.ts"],
      ["System", "renderer/src/dashboard/groups.ts"],
      ["Models & Budget", "renderer/src/dashboard/groups.ts"],
      ["Project limit", "renderer/src/dashboard/ModelsPanel.tsx"],
      ["Save", "renderer/src/dashboard/ModelsPanel.tsx"],
    ] as const) {
      expect(message).toContain(words);
      expect(source(screen)).toContain(words);
    }
    expect(message).toContain("/resume");
  });
});
