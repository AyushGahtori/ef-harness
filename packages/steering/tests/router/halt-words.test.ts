// covers: AREA-STEERING — only an order to EF halts the build; a sentence that mentions pause or stop is work
import { describe, expect, it } from "vitest";
import { planMessage } from "../../src/router/decompose.js";

const kinds = (text: string): string[] =>
  planMessage({ text, cards: [], focus: null, previousTargets: [] }).map((clause) => clause.intentType);
const halts = (text: string): boolean => kinds(text).includes("stop_control");

describe("pause and stop", () => {
  it("halt the build when EF is told to", () => {
    for (const text of ["pause", "Stop.", "stop the build", "please pause for now", "can you stop building?", "stop working on the login", "pause, I want to check"]) {
      expect(halts(text), text).toBe(true);
    }
  });

  it("do not halt it when they describe the app", () => {
    for (const text of ["Add a pause button", "add a stop watch to the header", "Make the video pause when I scroll", "stop the banner flashing", "the stop button should be red"]) {
      expect(halts(text), text).toBe(false);
    }
  });
});
