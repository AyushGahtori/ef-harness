// covers: AREA-DAEMON-FEAT — only canvas methods open the canvas session; a non-canvas RPC answers fast on a fresh daemon
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { CANVAS_METHODS, handleIntegratedMethod, type IntegratedDaemonContext } from "../../../apps/daemon/src/server.js";
import type { CanvasDaemonSession } from "../../../apps/daemon/src/canvas/session.js";
import { inProcessDaemon, type TestDaemon } from "../src/index.js";

let daemon: TestDaemon | undefined;

afterEach(async () => {
  await daemon?.close();
  daemon = undefined;
});

// A context whose canvasSession is a spy. Only the canvas gate reads it; the other handlers return before touching it.
function spyContext(session: Partial<CanvasDaemonSession>) {
  const canvasSession = vi.fn(() => session as CanvasDaemonSession);
  const ctx = { canvasSession } as unknown as IntegratedDaemonContext;
  return { ctx, canvasSession };
}

it("a non-canvas method does not open the canvas session", () => {
  const { ctx, canvasSession } = spyContext({});
  const result = handleIntegratedMethod("session.ping", {}, ctx);
  expect(result).toEqual({ handled: false });
  expect(canvasSession).not.toHaveBeenCalled();
});

it("a canvas method opens the canvas session and is dispatched to it", () => {
  const load = vi.fn(() => []);
  const { ctx, canvasSession } = spyContext({ load } as Partial<CanvasDaemonSession>);
  const result = handleIntegratedMethod("canvas.layout.load", { viewLevel: 1 }, ctx);
  expect(result).toEqual({ handled: true, result: { rows: [] } });
  expect(canvasSession).toHaveBeenCalledTimes(1);
  expect(load).toHaveBeenCalledWith(1);
});

it("CANVAS_METHODS is exactly the set of cases in dispatchCanvasDaemon", () => {
  const source = fs.readFileSync(fileURLToPath(new URL("../../../apps/daemon/src/canvas/session.ts", import.meta.url)), "utf8");
  const start = source.indexOf("export function dispatchCanvasDaemon(");
  const end = source.indexOf("\n}\n", start);
  expect(start).toBeGreaterThan(-1);
  const cases = [...source.slice(start, end).matchAll(/method === "([^"]+)"/g)].map((m) => m[1]);
  expect([...new Set(cases)].sort()).toEqual([...CANVAS_METHODS].sort());
});

it("a non-canvas RPC on a fresh in-process daemon answers in under 100 ms", async () => {
  daemon = await inProcessDaemon();
  await daemon.hello();
  const started = performance.now();
  await daemon.call("session.ping");
  const elapsed = performance.now() - started;
  console.log(`[test-kit] first session.ping on a fresh daemon: ${elapsed.toFixed(1)} ms`);
  expect(elapsed).toBeLessThan(100);
});

it("a canvas method still answers on a real daemon with no project open", async () => {
  daemon = await inProcessDaemon();
  await daemon.hello();
  const result = await daemon.call<{ rows: unknown[] }>("canvas.layout.load", { viewLevel: 1 });
  expect(Array.isArray(result.rows)).toBe(true);
});
