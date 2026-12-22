// covers: EF Center plan, Preview — the previewed app never gets EF Center command access
import { describe, expect, it } from "vitest";
import { isOwnPortMessage } from "../../src/app/embed.js";

describe("the backend connection", () => {
  const self = {};

  it("is taken from this window's preload only", () => {
    expect(isOwnPortMessage({ data: "ef-port", source: self }, self)).toBe(true);
    expect(isOwnPortMessage({ data: "ef-port", source: {} }, self)).toBe(false);
    expect(isOwnPortMessage({ data: "ef-port", source: null }, self)).toBe(false);
    expect(isOwnPortMessage({ data: "other", source: self }, self)).toBe(false);
  });
});
