import { describe, expect, it } from "vitest";
import { TOKEN_WINDOW_MS, TOKENS_PER_LOAD_STEP, TokenWindow, tokenLoad } from "../../../src/swarm/reef/director/tokenWindow.js";
import { ARC_CALL_CAP, arcIntervalMs } from "../../../src/swarm/reef/render/motion.js";

describe("token window: arc load from budget.updated token deltas (spec §3.4)", () => {
  it("maps tokens to load: none is 0, each step lights or shortens the arc, the cap holds", () => {
    expect(tokenLoad(0)).toBe(0);
    expect(tokenLoad(-50)).toBe(0);
    expect(tokenLoad(Number.NaN)).toBe(0);
    expect(tokenLoad(1)).toBe(1);
    expect(tokenLoad(TOKENS_PER_LOAD_STEP)).toBe(1);
    expect(tokenLoad(TOKENS_PER_LOAD_STEP + 1)).toBe(2);
    expect(tokenLoad(10_000_000)).toBe(ARC_CALL_CAP);
  });

  it("sums the tokens used inside the window, and reads 0 once the window is idle", () => {
    const window = new TokenWindow();
    window.record(0, 0);
    window.record(1_000, 1_500);
    expect(window.deltaTokens(1_000)).toBe(1_500);
    expect(window.deltaTokens(5_000)).toBe(1_500);
    // Last change was at 1 000 ms. Ten seconds later nothing changed inside the window: idle.
    expect(window.deltaTokens(1_000 + TOKEN_WINDOW_MS)).toBe(0);
  });

  it("drops usage that has slid out of the window, so a past burst stops driving the arc", () => {
    const window = new TokenWindow();
    window.record(0, 0);
    window.record(1_000, 4_000);
    window.record(3_000, 4_000);
    expect(window.deltaTokens(3_000)).toBe(4_000);
    // At 12 s the window starts at 2 s; the burst at 1 s is outside it.
    window.record(12_000, 4_000);
    expect(window.deltaTokens(12_000)).toBe(0);
  });

  it("counts new usage within the window as it arrives, so the load rises with the rate", () => {
    const window = new TokenWindow();
    window.record(0, 0);
    window.record(1_000, 1_000);
    expect(tokenLoad(window.deltaTokens(1_000))).toBe(1);
    window.record(2_000, 6_000);
    expect(tokenLoad(window.deltaTokens(2_000))).toBe(3);
    expect(arcIntervalMs(tokenLoad(window.deltaTokens(2_000)))).toBeCloseTo(3_200 / 3, 6);
  });

  it("restarts the window when the cumulative count drops (a new session), instead of reading negative use", () => {
    const window = new TokenWindow();
    window.record(0, 9_000);
    window.record(1_000, 12_000);
    window.record(2_000, 500);
    expect(window.deltaTokens(2_000)).toBe(0);
    window.record(3_000, 2_500);
    expect(window.deltaTokens(3_000)).toBe(2_000);
  });

  it("ignores a repeated count, so an unchanged total never counts as use", () => {
    const window = new TokenWindow();
    window.record(0, 300);
    for (let t = 1_000; t <= 9_000; t += 1_000) window.record(t, 300);
    expect(window.deltaTokens(9_000)).toBe(0);
  });
});
