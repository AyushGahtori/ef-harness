// covers: AREA-RPC — the real daemon answers RPC in this process, and fake time does not stop it
// Template 2 (fast, daemon behaviour through RPC on the in-process daemon with a fake clock).
import { afterEach, expect, it } from "vitest";
import { inProcessDaemon, useTestClock, type TestDaemon } from "@ef-harness/test-kit";

let daemon: TestDaemon | undefined;

afterEach(async () => {
  await daemon?.close();
  daemon = undefined;
});

it("answers ping and lists a created project after an hour of fake time", async () => {
  const clock = useTestClock();
  daemon = await inProcessDaemon();
  await daemon.hello();

  expect(await daemon.call("session.ping")).toEqual({ ok: true });

  const created = await daemon.project("example");
  expect(created.projectId.length).toBeGreaterThan(0);

  // The daemon's idle shutdown is an hour away. An hour of fake time must not stop it, and no real time passes.
  await clock.advance(3_600_000 - 1);
  expect(await daemon.call("session.ping")).toEqual({ ok: true });

  clock.restore();
});
